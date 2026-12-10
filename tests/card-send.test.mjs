// #38 · «Send» in a sleeping hire's card left «Waking up…» and the tell never reached the daemon: send() called
// `this.input.blur()`, which Herdr's InputState doesn't have, so it threw after setting `waking` and before running
// `hire tell`. These run the card's real main.js against a host whose InputState has only the shipped methods.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { host, loadMod, makeCx, methodsOf } from "./fixtures/mod-host.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const MODS = path.join(here, "..", "mods");
const HireCard = await loadMod(path.join(MODS, "hire-card", "main.js"));
host.files["/app/data/hires/cli.json"] = JSON.stringify({ node: "node", cli: "hire.mjs", home: "/state", version: "test" });

const asleep = { name: "pm", state: "asleep", alarms: [], lines: [] };
const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
const until = async (fn, ms = 2000) => { for (const t0 = Date.now(); !fn(); ) { if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 5)); } return true; };

async function card({ tell = async () => ok("pm is waking up; your message goes in when it's ready"), state = () => asleep } = {}) {
  host.calls.length = 0;
  host.exec = (_cmd, args) => (args[1] === "card" ? Promise.resolve(ok(JSON.stringify(state()))) : tell(args.slice(1)));
  const c = new HireCard();
  const cx = makeCx();
  c.init({ name: "pm" }, cx);
  c.wakeMs = 300; c.askMs = 300; // no test waits the real deadlines
  assert.ok(await until(() => c.data), "the card read its hire");
  return { c, cx, asks: () => host.calls.map((x) => x.args.slice(1)).filter((a) => a[0] !== "card") };
}

test("Send with text runs hire tell with that text and keeps «Waking up…»", async () => {
  const { c, cx, asks } = await card();
  c.input.set_value("hola?");
  c.send(cx);
  assert.ok(await until(() => asks().length), "hire tell ran");
  assert.deepEqual(asks()[0], ["tell", "pm", "hola?"]);
  assert.equal(c.waking, true);
  assert.equal(c.failed, null);
  assert.equal(c.input.value(), "", "the box is empty: the message went in");
});

test("a tell that never answers ends in an error, with the text back in the box", async () => {
  const { c, cx } = await card({ tell: () => new Promise(() => {}) });
  c.askMs = 40;
  c.input.set_value("hola?");
  c.send(cx);
  assert.equal(c.waking, true);
  assert.ok(await until(() => !c.waking), "it left «Waking up…»");
  assert.match(c.failed, /hire tell didn't answer/);
  assert.equal(c.input.value(), "hola?");
});

test("a tell that fails shows its last line, with the text back in the box", async () => {
  const { c, cx } = await card({ tell: async () => ({ code: 1, stdout: "", stderr: "hire: something broke\n" }) });
  c.input.set_value("hola?");
  c.send(cx);
  assert.ok(await until(() => !c.waking));
  assert.equal(c.failed, "hire: something broke");
  assert.equal(c.input.value(), "hola?");
});

test("the tell went in but the hire is still asleep later: an error, and the text is not put back (it was saved)", async () => {
  const { c, cx } = await card({ tell: async () => ok("pm gets your message soon (debounce)"), state: () => ({ ...asleep, waiting: 1 }) });
  c.wakeMs = 40;
  c.input.set_value("hola?");
  c.send(cx);
  assert.ok(await until(() => !c.waking), "it left «Waking up…»");
  assert.match(c.failed, /pm is still asleep after 0 s \(hire said: pm gets your message soon \(debounce\)\)/);
  assert.equal(c.input.value(), "");
});

test("the hire is waking or awake later (opened somewhere else): no error", async () => {
  let st = asleep;
  const { c, cx } = await card({ state: () => st });
  c.wakeMs = 40;
  c.input.set_value("hola?");
  c.send(cx);
  st = { ...asleep, state: "waking" };
  assert.ok(await until(() => !c.waking));
  assert.equal(c.failed, null);
});

test("delivered and asleep again by then (it answered fast): no error", async () => {
  const { c, cx } = await card({ state: () => ({ ...asleep, waiting: 0 }) });
  c.wakeMs = 40;
  c.input.set_value("hola?");
  c.send(cx);
  assert.ok(await until(() => !c.waking));
  assert.equal(c.failed, null);
});

test("Just wake it that hangs ends in an error too", async () => {
  const { c, cx, asks } = await card({ tell: () => new Promise(() => {}) });
  c.askMs = 40;
  c.wake(cx);
  assert.ok(await until(() => asks().length));
  assert.deepEqual(asks()[0], ["wake", "pm"]);
  assert.ok(await until(() => !c.waking));
  assert.match(c.failed, /hire wake didn't answer/);
});

test("a store read after the error doesn't erase it", async () => {
  const { c, cx } = await card({ tell: async () => ({ code: 1, stdout: "", stderr: "hire: nope" }) });
  c.input.set_value("x");
  c.send(cx);
  assert.ok(await until(() => !c.waking));
  await c.read(cx);
  assert.equal(c.failed, "hire: nope");
});

// every method the mods call on an InputState exists in Herdr's InputState (the roster's + Hire form had blur too)
test("the mods call only InputState methods Herdr has", () => {
  const has = new Set(methodsOf("InputState"));
  for (const mod of fs.readdirSync(MODS)) {
    const file = path.join(MODS, mod, "main.js");
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, "utf8");
    const states = [...src.matchAll(/this\.(\w+)\s*=\s*InputState\.new\(/g)].map((m) => m[1]);
    for (const st of states) {
      for (const m of src.matchAll(new RegExp(`this\\.${st}\\.(\\w+)\\(`, "g"))) {
        assert.ok(has.has(m[1]), `${mod}/main.js calls this.${st}.${m[1]}(), and Herdr's InputState has no ${m[1]}`);
      }
    }
  }
});
