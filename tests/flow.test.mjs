// The whole life of a hire against a fake Herdr: born, sleeps after its turn, wakes by name in the same
// tab, gets messages while busy, rings an alarm, comes back after its tab was closed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeHerdr } from "./fake-herdr.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
fs.mkdirSync(path.join(process.env.HERDR_APP_HOME, "mods", "spacebar"), { recursive: true });
const A = await import("../cli/actions.mjs");
const store = await import("../cli/store.mjs");

const get = (n) => store.load().hires[n];
const idle = (h, t, turn) => Object.assign(h.terminals[t], { status: "idle", ...(turn != null ? { turn } : {}) });

test("a hire is born in its own space with its name and identity", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "scout", dir: root, about: "watches CI" });
  assert.equal(get("scout").state, "awake");
  const argv = h.terminals[f.terminal].argv;
  assert.ok(argv.includes("--session-id") && argv.includes(f.session));
  assert.ok(argv.includes("HIRE_NAME=scout"));
  assert.equal(argv[argv.indexOf("--allowed-tools") + 1], "Bash(hire *)");
  assert.equal(argv[argv.indexOf("--allowed-tools") + 2].startsWith("--"), true, "the list ends before the prompt");
  assert.match(argv[argv.indexOf("--append-system-prompt") + 1], /You are scout/);
  assert.equal(h.spaces[f.space].name, "scout");
  assert.throws(() => A.create(h.sys, { name: "scout", dir: root }), /already exists/);
  assert.throws(() => A.create(h.sys, { name: "Bad Name", dir: root }), /lowercase/);
  A.forget(h.sys, "scout");
});

test("sleep waits for the turn to end, leaves a card and kills the terminal; a name wakes it in the same tab", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "scout", dir: root });
  process.env.HIRE_NAME = "scout"; process.env.HC_TERMINAL_ID = f.terminal;
  A.sleepRequest(h.sys, { why: "the review", note: "fix the test first" });
  delete process.env.HIRE_NAME; delete process.env.HC_TERMINAL_ID;
  assert.equal(get("scout").state, "falling");
  A.tick(h.sys); // still working
  assert.equal(get("scout").state, "falling");
  idle(h, f.terminal, 1);
  A.tick(h.sys); A.tick(h.sys); // idle twice → asleep
  const asleep = get("scout");
  assert.equal(asleep.state, "asleep");
  assert.ok(asleep.card?.pane && h.panes[asleep.card.pane].mod === "hire-card");
  assert.equal(h.terminals[f.terminal], undefined, "its terminal is gone");
  assert.equal(fs.readFileSync(path.join(process.env.HIRES_HOME, "screens", "scout.txt"), "utf8"), "the last screen\n");
  const live = JSON.parse(fs.readFileSync(path.join(process.env.HERDR_APP_HOME, "data", "spacebar", "live.json"), "utf8"));
  assert.equal(live[f.space].label, "asleep");

  const r = A.tell(h.sys, "scout", "LGTM with one nit", { from: "ana" });
  assert.equal(r.did, "woke");
  const waking = get("scout");
  assert.equal(waking.state, "waking", "awake once its Claude is ready, not before");
  assert.equal(h.panes[asleep.card.pane], undefined, "the card went away");
  assert.equal(h.panes[Object.keys(h.panes).find((p) => h.panes[p].terminal === waking.terminal)].tab, asleep.card.tab, "same tab");
  const argv = h.terminals[waking.terminal].argv;
  assert.ok(argv.includes("--resume") && argv.includes(f.session));
  assert.ok(!argv.some((a) => a.startsWith("📨")), "no message in the argv: it is typed in when Claude is ready");
  assert.equal(store.waiting("scout").length, 1);
  idle(h, waking.terminal);
  A.tick(h.sys);
  assert.equal(get("scout").state, "awake");
  assert.deepEqual(h.sent.at(-1), [waking.terminal, "📨 ana: LGTM with one nit You went to sleep because: the review. You left off at: fix the test first."]);
  assert.equal(store.waiting("scout").length, 0);
  A.forget(h.sys, "scout");
});

test("a message while it works waits for the end of the turn; when idle it's typed in", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "busy", dir: root });
  assert.equal(A.tell(h.sys, "busy", "one", { from: "a" }).did, "queued");
  assert.equal(A.tell(h.sys, "busy", "two", { from: "b" }).did, "queued");
  assert.equal(h.sent.length, 0);
  idle(h, f.terminal);
  A.tick(h.sys);
  assert.deepEqual(h.sent, [[f.terminal, "📨 a: one ⏎ 📨 b: two"]]);
  assert.equal(store.waiting("busy").length, 0);
  A.forget(h.sys, "busy");
});

test("a message during the nap cancels it; a new turn before the nap cancels it too", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "nappy", dir: root });
  process.env.HIRE_NAME = "nappy";
  A.sleepRequest(h.sys, {});
  idle(h, f.terminal);
  assert.equal(A.tell(h.sys, "nappy", "wait!", { from: "andre" }).did, "delivered");
  assert.equal(get("nappy").state, "awake");
  A.sleepRequest(h.sys, {}); // sleepTurn = 0
  Object.assign(h.terminals[f.terminal], { status: "idle", turn: 2 }); // its turn ended (1) and the person wrote again (2)
  A.tick(h.sys);
  assert.equal(get("nappy").state, "awake");
  delete process.env.HIRE_NAME;
  A.forget(h.sys, "nappy");
});

test("an alarm rings: a sleeping hire wakes with it", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "clock", dir: root });
  process.env.HIRE_NAME = "clock";
  A.sleepRequest(h.sys, { why: "nothing yet", until: "+1m" });
  delete process.env.HIRE_NAME;
  idle(h, f.terminal, 1); A.tick(h.sys); A.tick(h.sys);
  assert.equal(get("clock").state, "asleep");
  A.tick(h.sys, new Date(Date.now() + 30e3));
  assert.equal(get("clock").state, "asleep", "not yet");
  A.tick(h.sys, new Date(Date.now() + 61e3));
  const c = get("clock");
  assert.equal(c.state, "waking");
  assert.equal(c.alarms.length, 0);
  idle(h, c.terminal);
  A.tick(h.sys, new Date(Date.now() + 62e3));
  assert.equal(get("clock").state, "awake");
  assert.match(h.sent.at(-1)[1], /^⏰ alarm: nothing yet/);
  assert.equal(get("clock").lastWake.kind, "alarm", "the sidebar can say its alarm woke it");
  A.forget(h.sys, "clock");
});

test("its tab was closed while asleep: it wakes in a new tab of its space", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "lost", dir: root });
  process.env.HIRE_NAME = "lost";
  A.sleepRequest(h.sys, {});
  delete process.env.HIRE_NAME;
  idle(h, f.terminal, 1); A.tick(h.sys); A.tick(h.sys);
  delete h.panes[get("lost").card.pane]; // the person closed the tab
  delete h.spaces[f.space].tabs[f.tab];
  A.wake(h.sys, "lost");
  const l = get("lost");
  assert.equal(l.state, "waking");
  assert.equal(l.space, f.space);
  assert.notEqual(l.tab, f.tab);
  A.forget(h.sys, "lost");
});

test("a hire that just started is not taken for stopped", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "newborn", dir: root });
  Object.assign(h.terminals[f.terminal], { agent: "zsh", status: undefined, foreground: { argv: ["zsh"] } });
  A.tick(h.sys);
  assert.equal(get("newborn").state, "awake");
  A.tick(h.sys, new Date(Date.now() + 120e3));
  assert.equal(get("newborn").state, "stopped");
  A.forget(h.sys, "newborn");
});

test("tell to nobody names the ones that exist", () => {
  const h = fakeHerdr();
  A.create(h.sys, { name: "one", dir: root });
  assert.throws(() => A.tell(h.sys, "two", "hi"), /nobody is called "two" \(there is one\)/);
  A.forget(h.sys, "one");
});

test("long messages go to a file and the line points to it", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "reader", dir: root });
  idle(h, f.terminal);
  A.tell(h.sys, "reader", "x".repeat(5000), { from: "ci", kind: "webhook" });
  const [, line] = h.sent.at(-1);
  assert.match(line, /^🪝 ci: x+… \(full text: .*reader-.*\.txt\)$/);
  A.forget(h.sys, "reader");
});

test("only one process wakes a hire: a second wake while it's waking waits", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "twin", dir: root });
  process.env.HIRE_NAME = "twin";
  A.sleepRequest(h.sys, {});
  delete process.env.HIRE_NAME;
  idle(h, f.terminal, 1); A.tick(h.sys); A.tick(h.sys);
  assert.equal(get("twin").state, "asleep");
  assert.equal(A.claimWake("twin"), true);   // the CLI's tell claimed it and is starting Claude…
  store.post("twin", { from: "x", text: "hi" });
  A.tick(h.sys);                             // …the daemon sees a message for a sleeping hire
  const claudes = Object.values(h.terminals).filter((t) => t.state === "live" && t.argv?.includes("--resume"));
  assert.equal(claudes.length, 0, "the daemon did not start a second Claude");
  assert.equal(A.claimWake("twin"), false);
  assert.equal(A.claimWake("twin", Date.now() + 120e3), true, "a wake stuck for 2 minutes can be taken over");
  A.forget(h.sys, "twin");
});

test("a store from before the rename (herdr-familiars) is read as hires", () => {
  const db = store.paths().db;
  const keep = fs.existsSync(db) ? fs.readFileSync(db, "utf8") : null;
  fs.writeFileSync(db, JSON.stringify({ version: 1, familiars: { old: { name: "old", state: "asleep" } } }));
  assert.equal(store.load().hires.old.state, "asleep");
  if (keep === null) fs.rmSync(db); else fs.writeFileSync(db, keep);
});

test("setup counts as done only while its mods are in place (a reinstall can remove them)", () => {
  const mods = path.join(process.env.HERDR_APP_HOME, "mods");
  for (const m of [A.CARD_MOD, A.ROSTER_MOD]) fs.rmSync(path.join(mods, m), { recursive: true, force: true });
  assert.equal(A.setupIntact(), false);
});

test("a waking hire whose only block is the daemon's own mark still gets its message (#44)", () => {
  const h = fakeHerdr();
  h.sys.writeTty = (tty, osc) => { h.osc = osc; for (const t of Object.values(h.terminals)) if (t.status?.msg) t.status = "done"; return true; };
  const exec = h.sys.exec;
  h.sys.exec = (cmd, args, o) => (cmd === "ps" ? { code: 0, stdout: "ttys001\n", stderr: "" } : exec(cmd, args, o));
  const f = A.create(h.sys, { name: "marked", dir: root });
  process.env.HIRE_NAME = "marked";
  A.sleepRequest(h.sys, { why: "later", until: "+1m" });
  delete process.env.HIRE_NAME;
  idle(h, f.terminal, 1); A.tick(h.sys); A.tick(h.sys);
  A.tick(h.sys, new Date(Date.now() + 61e3));
  const c = get("marked");
  assert.equal(c.state, "waking");
  Object.assign(h.terminals[c.terminal], { status: { state: "blocked", msg: "❓ marked: a message hasn't reached it" }, turn: 2, foreground: { argv: ["claude"], pid: 4242 } });
  A.tick(h.sys, new Date(Date.now() + 62e3));
  assert.equal(get("marked").state, "awake", "its own mark must not hold the wake");
  assert.match(h.sent.at(-1)[1], /^⏰ alarm: later/);
  A.forget(h.sys, "marked");
});
