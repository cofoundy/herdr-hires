// `hire needs-you on`: the copies, the layout and the way back; and the pure rules of the list.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { freshHome } from "./parity/herdr-plus.mjs";
import { reason, stop, order } from "../mods/needs-you/rules.js";

freshHome();
const NY = await import("../cli/needs-you.mjs");
const store = await import("../cli/store.mjs");
const app = (...p) => path.join(process.env.HERDR_APP_HOME, ...p);
const read = (...p) => fs.readFileSync(app(...p), "utf8");

function herdr({ agents = NY.PATCHES.agents.map(([a]) => a).join("\n"), check = 0 } = {}) {
  for (const [m, text] of [["agents", agents], ["workspace-status", NY.PATCHES["workspace-status"].map(([a]) => a).join("\n")]]) {
    fs.mkdirSync(app("mods", m), { recursive: true });
    fs.writeFileSync(app("mods", m, "main.js"), text);
  }
  fs.mkdirSync(app("layouts"), { recursive: true });
  fs.writeFileSync(app("shared.json"), '{"layout":"mine"}');
  fs.writeFileSync(app("layouts", "mine.json"), JSON.stringify({ children: [{ content: { mod: "agents" } }, { content: { mod: "files" } }], floating: [{ content: { mod: "workspace-status" } }] }));
  return { sleep() {}, exec(cmd, args) {
    if (args[0] === "status") return { code: 0, stdout: "{}", stderr: "" };
    if (args[0] === "check") return { code: check, stdout: "", stderr: "boom" };
    const { name, as } = JSON.parse(args[2]);
    fs.cpSync(app("mods", name), app("mods", as), { recursive: true });
    return { code: 0, stdout: "{}", stderr: "" };
  } };
}
const mods = () => { const l = JSON.parse(read("layouts", "mine.json")); return [...l.children, ...l.floating].map((x) => x.content.mod); };

test("on: the layout points at the copies; off: back to Herdr's, nothing else touched", () => {
  const sys = herdr();
  NY.cmd(sys, "on");
  assert.deepEqual(mods(), ["needs-you", "files", "needs-you-status"]);
  assert.match(read("mods", "needs-you", "main.js"), /new NeedsYou\(cx, this\.faces\)/);
  assert.equal(read("mods", "agents", "main.js").includes("NeedsYou"), false, "Herdr's own mod is left as it is");
  assert.equal(NY.status().state, "current");
  assert.equal(store.config().needs_you, true);
  NY.cmd(sys, "off");
  assert.deepEqual(mods(), ["agents", "files", "workspace-status"]);
  assert.equal(store.config().needs_you, undefined);
});

test("Herdr's look since 0.1.21, with the list as a part of another mod: there and back the same", () => {
  const before = { children: [{ content: { mod: "sheet-side", props: { part: "spaces" } } }, { content: { mod: "sheet-side", props: { part: "agents" } } }] };
  const l = structuredClone(before);
  assert.equal(NY.point(l), 1);
  assert.equal(l.children[1].content.mod, "needs-you");
  NY.point(l, true);
  assert.deepEqual(l, before);
});

test("a Herdr whose list changed keeps its own list, and says so", () => {
  NY.on(herdr());
  const sys = herdr({ agents: "another list" });
  assert.throws(() => NY.on(sys), /you keep Herdr's own/);
  assert.deepEqual(mods(), ["agents", "files", "workspace-status"]);
  assert.equal(NY.status().state, "off");
});

test("a copy that doesn't load isn't put on screen", () => {
  assert.throws(() => NY.on(herdr({ check: 1 })), /doesn't load/);
  assert.deepEqual(mods(), ["agents", "files", "workspace-status"]);
});

test("the daemon makes it again when Herdr changed, once per version that doesn't fit, and leaves a branch being tried", () => {
  store.saveConfig({ needs_you: true });
  const sys = herdr();
  NY.on(sys);
  let now = Date.now();
  const keep = () => NY.keep(sys, { now: (now += 61_000) });
  assert.deepEqual(keep(), []);
  fs.appendFileSync(app("mods", "agents", "main.js"), "\n// new version");
  assert.match(keep()[0], /made again/);
  assert.equal(NY.status().state, "current");

  const seal = app("mods", "needs-you", "hires.seal"), was = JSON.parse(fs.readFileSync(seal, "utf8"));
  const branch = app("branch");
  fs.mkdirSync(branch, { recursive: true });
  fs.writeFileSync(seal, JSON.stringify({ seal: "other", from: branch, at: now }));
  assert.deepEqual(keep(), [], "installed from a branch a moment ago");
  fs.writeFileSync(seal, JSON.stringify({ ...was, seal: "other" }));
  fs.writeFileSync(app("mods", "agents", "main.js"), "another list");
  assert.match(keep()[0], /you keep Herdr's own/);
  assert.deepEqual(keep(), [], "it doesn't insist");
  store.saveConfig({});
});

test("while the command makes it, the daemon stays out", () => {
  store.saveConfig({ needs_you: true });
  const sys = herdr(), exec = sys.exec;
  let during = null;
  sys.exec = (...a) => { during ??= NY.keep(sys, { now: Date.now() + 9e6 }); return exec(...a); };
  NY.on(sys);
  assert.deepEqual(during, []);
  assert.equal(NY.status().state, "current");
  assert.equal(fs.existsSync(app("data", "hires", "needs-you.lock")), false);
  store.saveConfig({});
});

test("a layer goes in beside the list", () => {
  const dir = app("my-layer");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "main.js"), "export class Layer {}");
  store.saveConfig({ needs_you_layer: dir });
  NY.on(herdr());
  assert.match(read("mods", "needs-you", "layer.js"), /from "\.\/layer\/main\.js"/);
  assert.ok(fs.existsSync(app("mods", "needs-you", "layer", "main.js")));
  store.saveConfig({});
});

test("who waits for you and why", () => {
  const t = (msg, x = {}) => ({ address: "t1", state: "live", status: "blocked", agent: true, report: { msg }, labels: { "hire.name": "pm" }, ...x });
  assert.equal(reason(t("❓ which one?")), "asked");
  assert.equal(reason(t("input needed")), "approve");
  assert.equal(reason(t("", { status: "done" })), null);
  assert.deepEqual([stop(t("❓ which one?")).text, stop(t("❓ which one?")).who], ["which one?", "pm"]);
  assert.equal(stop(t("input needed")).text, "", "says nothing: the row shows who");
  assert.equal(stop(t("x", { agent: false })), null, "a shell isn't an agent");
});

test("what is due today goes first by its hour; the rest keeps its order", () => {
  const now = new Date(2026, 11, 29, 9).getTime(), h = 3600e3;
  const got = order([{ k: "a" }, { k: "b", due: now + 3 * h }, { k: "c", due: now + 48 * h }, { k: "d", due: now + h }], now);
  assert.deepEqual(got.map((x) => x.k), ["d", "b", "a", "c"]);
});

test("Herdr closed: nothing is touched, and the daemon puts the list in when it opens", () => {
  const open = herdr();
  NY.cmd(open, "on");
  fs.appendFileSync(app("mods", "agents", "main.js"), "\n// new version");
  const shut = { sleep() {}, exec: () => ({ code: 1, stdout: "", stderr: "no Herdr window" }) };
  assert.match(NY.cmd(shut, "on"), /when you open it/);
  assert.ok(fs.existsSync(app("mods", "needs-you", "main.js")), "what was there stays");
  assert.equal(store.config().needs_you, true);
  const now = Date.now() + 2e7; // after the passes of the tests above
  assert.deepEqual(NY.keep(shut, { now }), []);
  assert.match(NY.keep(open, { now: now + 61_000 })[0] ?? "", /made again/);
  NY.cmd(open, "off");
});
