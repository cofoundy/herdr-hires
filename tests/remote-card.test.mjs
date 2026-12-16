// #50 · The app shows spaces of several machines. A hire's card in a space of another machine runs in the app here,
// and read the store here: «pm-remote was forgotten» and no way to wake it, while the hire slept fine over there.
// These run the card's real main.js with its pane in a space of another machine.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { host, loadMod, makeCx } from "./fixtures/mod-host.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const HireCard = await loadMod(path.join(here, "..", "mods", "hire-card", "main.js"));
host.files["/app/data/hires/cli.json"] = JSON.stringify({ node: "node", cli: "hire.mjs", home: "/state", version: "test" });

const ok = (o) => ({ code: 0, stdout: typeof o === "string" ? o : JSON.stringify(o), stderr: "" });
const until = async (fn, ms = 2000) => { for (const t0 = Date.now(); !fn(); ) { if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 5)); } return true; };
const asleep = (name, tab) => ({ name, state: "asleep", tab, alarms: [], lines: [], scene: { rel: `data/hires/scenes/on/x/${name}.svg`, ratio: 1, head: [0.5, 0.5] } });

/** Three machines: this one, «x» and «y». `stores[on]` is what each one's store holds (on: null is this one). */
function world({ stores, down = [] }) {
  host.calls.length = 0; host.runs.length = 0;
  host.machines = [{ name: null, layout: "ready" }, { name: "x", layout: "ready" }, { name: "y", layout: "ready" }];
  host.panes = [
    { pane: "p1", mod: "hire-card", tab: "tbLocal" },
    { pane: "x/p7", mod: "hire-card", tab: "x/tbRemote" },
    { pane: "y/p3", terminal: "y/t3", tab: "y/tbOther" },
  ];
  host.exec = async (_cmd, args) => {
    const a = args.slice(1);
    const on = a[0] === "on" ? a[1] : null;
    const rest = a[0] === "on" ? a.slice(2) : a;
    if (down.includes(on)) return { code: 1, stdout: "", stderr: `hc: machine ${on} is unreachable\n` };
    if (rest[0] === "card") return ok(stores[on ?? ""]?.[rest[1]] ?? { missing: true, name: rest[1] });
    return ok(`${rest[1]} is waking up`);
  };
}

async function open(name) {
  const c = new HireCard();
  const cx = makeCx();
  c.init({ name }, cx);
  c.wakeMs = 300; c.askMs = 300;
  return { c, cx };
}

test("a card in a space of another machine shows the hire that sleeps there", async () => {
  world({ stores: { x: { "pm-remote": asleep("pm-remote", "tbRemote") } } });
  const { c } = await open("pm-remote");
  assert.ok(await until(() => c.data && !c.data.missing), `the card found its hire (data: ${JSON.stringify(c.data)}, error: ${c.error})`);
  assert.equal(c.data.name, "pm-remote");
  assert.equal(c.on, "x", "it knows the hire lives on x");
});

test("waking it from that card wakes it on its own machine", async () => {
  world({ stores: { x: { "pm-remote": asleep("pm-remote", "tbRemote") } } });
  const { c, cx } = await open("pm-remote");
  assert.ok(await until(() => c.data && !c.data.missing));
  c.input.set_value("hola?");
  c.send(cx);
  assert.ok(await until(() => host.calls.some((x) => x.args.includes("tell"))), "hire tell ran");
  const tell = host.calls.find((x) => x.args.includes("tell")).args.slice(1);
  assert.deepEqual(tell, ["on", "x", "tell", "pm-remote", "hola?"]);
  assert.equal(c.failed, null);
});

test("the same name on two machines: the card takes the one whose tab holds it", async () => {
  world({ stores: { "": { pm: asleep("pm", "tbSomewhereElse") }, x: { pm: asleep("pm", "tbRemote") } } });
  const { c } = await open("pm");
  assert.ok(await until(() => c.on !== undefined && c.data));
  assert.equal(c.on, "x");
});

test("a hire of this machine stays here and asks no other machine", async () => {
  world({ stores: { "": { pm: asleep("pm", "tbLocal") }, x: { pm: asleep("pm", "tbRemote") } } });
  const { c } = await open("pm");
  assert.ok(await until(() => c.data && !c.data.missing));
  assert.equal(c.on, null);
  assert.ok(host.calls.every((x) => !x.args.includes("on")), "no other machine was asked");
});

test("its machine not answering is said as such, never «forgotten»", async () => {
  world({ stores: {}, down: ["x"] });
  const { c } = await open("pm-remote");
  assert.ok(await until(() => c.data || c.error));
  assert.ok(!c.data?.missing, "not «forgotten»");
  assert.match(c.error, /x isn't answering/);
});

test("a hire no machine has is still «forgotten»", async () => {
  world({ stores: {} });
  const { c } = await open("ghost");
  assert.ok(await until(() => c.data));
  assert.equal(c.data.missing, true);
});
