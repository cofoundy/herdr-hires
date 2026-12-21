// #72 · A machine that has the app, with the app closed: an idle hire never slept («the Herdr app didn't answer»,
// every 10 minutes) and the log said it did. It sleeps as on a core-only box: a text card keeps its tab, and a
// screen draws the real one: another machine's app (screen.mjs), or this one's when it opens again (repair).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { freshHome, herdrPlus } from "./parity/herdr-plus.mjs";

const root = freshHome();
fs.mkdirSync(path.join(process.env.HERDR_APP_HOME, "mods", "spacebar"), { recursive: true });
const A = await import("../cli/actions.mjs");
const store = await import("../cli/store.mjs");
const SC = await import("../cli/screen.mjs");
const { repair } = await import("../cli/repair.mjs");

const get = (n) => store.load().hires[n];
const CLOSED = { code: 2, stdout: "", stderr: "herdr-app: no Herdr window at /x/herdr-app.sock: Connection refused (os error 111)" };
const SLOW = { code: 127, stdout: "", stderr: "herdr-app: timed out after 15 s" };

/** A hire idle past its `idle_sleep`, with the app answering `app` (null: it is open). → {h, f, lines} */
function idleHire(name, app) {
  const h = herdrPlus();
  const inner = h.sys.exec;
  h.app = null;
  h.sys.exec = (cmd, args, o) => (cmd === "herdr-app" && h.app ? h.app : inner(cmd, args, o));
  const f = A.create(h.sys, { name, dir: root });
  store.update((d) => { d.hires[name].idle_sleep = 10; });
  h.idle(f.terminal, 1);
  h.app = app;
  const t0 = Date.now();
  const lines = [...A.tick(h.sys, new Date(t0)), ...A.tick(h.sys, new Date(t0 + 11 * 60e3))];
  return { h, f, lines };
}

test("app closed: an idle hire sleeps, a text card keeps its tab, and it wakes there", () => {
  const { h, f, lines } = idleHire("scout", CLOSED);
  const s = get("scout");
  assert.equal(s.state, "asleep");
  assert.ok(lines.some((l) => /scout: asleep after 10 min idle/.test(l)));
  assert.equal(h.terminals[f.terminal], undefined, "its Claude does not keep running");
  assert.ok(h.terminals[s.card?.terminal], "a text card keeps its place");
  assert.equal(h.labels[s.card.terminal]["herdr.tab"], f.tab);
  assert.equal(SC.boxView(h.sys, { by: "mac" }).hires.find((x) => x.name === "scout").claimed, true, "the machine showing it draws the real card");
  const t = A.wake(h.sys, "scout");
  assert.equal(h.labels[t]["herdr.tab"], f.tab);
  assert.equal(get("scout").card, null);
  A.forget(h.sys, "scout");
});

test("app closed: the card goes to the tab its terminal is in now, not the one on record", () => {
  const h0 = idleHire("mover", null); // open: it slept with its card; wake it, and its person moves it
  const h = h0.h;
  const t = A.wake(h.sys, "mover");
  store.update((d) => { Object.assign(d.hires.mover, { state: "awake", opening: null }); });
  h.labels[t] = { "herdr.space": h0.f.space, "herdr.tab": "tbmoved" };
  h.app = CLOSED;
  A.doSleep(h.sys, "mover");
  const s = get("mover");
  assert.equal(s.state, "asleep");
  assert.deepEqual([s.tab, s.card.tab], ["tbmoved", "tbmoved"]);
  A.forget(h.sys, "mover");
});

test("app closed: a hire whose Claude ended wakes in the tab of the shell it left, and that shell goes (no twin)", () => {
  // 21-dic, pm-beyond-yoga: the shell stayed in its old tab, its Claude was resumed there too, and two ran one session
  const { h, f } = idleHire("ended", null);
  const t0 = A.wake(h.sys, "ended");
  store.update((d) => { Object.assign(d.hires.ended, { state: "stopped", opening: null, card: null }); });
  Object.assign(h.terminals[t0], { agent: "zsh", status: undefined, foreground: { argv: ["-zsh"] } });
  h.labels[t0] = { "hire.session": f.session, "herdr.space": f.space, "herdr.tab": "tbshell" };
  h.app = CLOSED;
  const t = A.wake(h.sys, "ended");
  assert.notEqual(t, t0);
  assert.equal(h.labels[t]["herdr.tab"], "tbshell");
  assert.equal(h.terminals[t0], undefined, "the shell left behind is closed");
  assert.deepEqual([get("ended").tab, get("ended").space], ["tbshell", f.space]);
  assert.equal(h.resumes(f.session).length, 1);
  A.forget(h.sys, "ended");
});

test("app slow: it stays awake as before, and the log doesn't say it slept", () => {
  const { h, f, lines } = idleHire("slow", SLOW);
  assert.equal(get("slow").state, "awake");
  assert.ok(h.terminals[f.terminal]);
  assert.deepEqual(lines.filter((l) => /asleep/.test(l)), []);
  A.forget(h.sys, "slow");
});

test("hire sleep with a slow app: the log doesn't say it slept either", () => {
  const { h, f } = idleHire("nap", SLOW);
  store.update((d) => { Object.assign(d.hires.nap, { state: "falling", sleepNow: true, sleepTurn: 1 }); });
  assert.deepEqual(A.tick(h.sys).filter((l) => /asleep/.test(l)), []);
  assert.equal(get("nap").state, "awake");
  assert.ok(h.terminals[f.terminal]);
  A.forget(h.sys, "nap");
});

test("the app opens again: it draws the card a text one was holding, and a card another machine drew is its own", () => {
  const { h, f } = idleHire("back", CLOSED);
  const text = get("back").card.terminal;
  h.app = null;
  repair(h.sys);
  const s = get("back");
  assert.equal(s.card.terminal, undefined);
  assert.equal(h.panes[s.card.pane]?.mod, "hire-card");
  assert.equal(s.card.tab, f.tab);
  assert.equal(s.card.screen, undefined);
  assert.equal(h.terminals[text], undefined, "its text card ends");
  store.update((d) => { d.hires.back.card.screen = true; });
  repair(h.sys);
  assert.equal(get("back").card.screen, undefined);
  assert.deepEqual(repair(h.sys), [], "in order: nothing more to do");
  A.forget(h.sys, "back");
});

test("the app opens while another machine is drawing that card: it waits its minute", () => {
  const { h } = idleHire("claimed", CLOSED);
  SC.boxView(h.sys, { by: "mac" });
  h.app = null;
  repair(h.sys);
  assert.ok(get("claimed").card.terminal, "still the text card");
  A.forget(h.sys, "claimed");
});
