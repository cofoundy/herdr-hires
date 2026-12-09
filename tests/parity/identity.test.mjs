// toolkit#375 fila 19 · Name ↔ session: `hire who <name|session>`; `hire wake <name> --focus` (the toolkit's `go
// NAME`); a hire wakes in its own space, also when the app doesn't answer (#410, #416); one incarnation: adopt refuses
// a name another session embodies and a session that already is another name, unless --relevo --why moves it (written
// down); a /clear in its own terminal or an old session with no conversation moves by itself.
// Reproduces cofoundy-toolkit herdr-app/sesiones/identidades.py be, _ligar, who, go, _traer_a_la_vista, _es_clear,
// _transcript, anotar (tests it mirrors: tests/test_identidades.py, test_identidad_en_su_espacio.py,
// test_espacio_sin_duplicar.py).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freshHome, herdrPlus, putToSleep } from "./herdr-plus.mjs";

const root = freshHome();
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
const A = await import("../../cli/actions.mjs");
const P = await import("../../cli/plug.mjs");
const ID = await import("../../cli/identity.mjs");
const W = await import("../../cli/wake.mjs");
const store = await import("../../cli/store.mjs");
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "hire.mjs");
const get = (n) => store.load().hires[n];
const S1 = "11111111-aaaa-4aaa-8aaa-000000000001", S2 = "22222222-bbbb-4bbb-8bbb-000000000002", S3 = "33333333-cccc-4ccc-8ccc-000000000003";

function transcript(session) {
  const f = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", "-p", `${session}.jsonl`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ type: "user", message: { content: "hi" } }) + "\n");
}

test.afterEach(() => {
  for (const n of Object.keys(store.load().hires)) A.forget(herdrPlus().sys, n);
  fs.rmSync(ID.logFile(), { force: true });
});

test("hire who: by name or by session (whole or 8+ chars), where it lives; unknown is exit 2", () => {
  const h = herdrPlus();
  const t = h.external(["claude", "--resume", S1], { space: "spPM", tab: "tbPM" });
  transcript(S1);
  P.adoptSession(h.sys, { name: "pm", session: S1, dir: root, terminal: t });
  const v = ID.whoView(h.sys, get("pm"));
  assert.equal(v.name, "pm");
  assert.equal(v.session, S1);
  assert.equal(v.alive, true);
  assert.deepEqual(v.runs, { terminal: t });
  assert.equal(v.space, "spPM");
  assert.equal(v.bound.op, "bind");
  assert.equal(ID.find(store.load(), S1).name, "pm");
  assert.equal(ID.find(store.load(), S1.slice(0, 8)).name, "pm");
  assert.equal(ID.find(store.load(), "nobody"), null);
  const r = spawnSync(process.execPath, [CLI, "who", "nobody", "--json"], { encoding: "utf8", env: process.env });
  assert.equal(r.status, 2);
  assert.deepEqual(JSON.parse(r.stdout), { ref: "nobody", found: false });
});

test("toolkit#375 C6: hire who --json says what its Claude is doing now, so the layer never reads terminals itself", () => {
  const h = herdrPlus();
  const t = h.external(["claude", "--resume", S1]);
  transcript(S1);
  P.adoptSession(h.sys, { name: "pm", session: S1, dir: root, terminal: t });
  assert.deepEqual(ID.whoView(h.sys, get("pm")).status, { state: "idle", seq: "3", mute: false, ours: false });
  h.terminals[t].status = { state: "blocked", msg: "answer: ¿Envío esto?" }; // its own dialog (comms_send, a permission)
  h.terminals[t].turn = 4;
  assert.deepEqual(ID.whoView(h.sys, get("pm")).status, { state: "blocked", seq: "4", mute: false, ours: false });
  h.terminals[t].status = { state: "blocked", msg: "❓ pick a name" }; // our «needs you» mark: a finished turn, not a dialog
  assert.deepEqual(ID.whoView(h.sys, get("pm")).status, { state: "done", seq: "4", mute: false, ours: true });
  const r = spawnSync(process.execPath, [CLI, "who", "pm", "--json"], { encoding: "utf8", env: process.env });
  assert.equal(r.status, 0);
  assert.ok("status" in JSON.parse(r.stdout), "the CLI carries it too");
  h.terminals[t].state = "dead";
  assert.equal(ID.whoView(h.sys, get("pm")).status, null, "no live terminal, no status");
});

test("one name, one session: a name alive elsewhere and a session that is another name are refused (exit 3), written down", () => {
  const h = herdrPlus();
  const t1 = h.external(["claude", "--resume", S1]);
  transcript(S1);
  P.adoptSession(h.sys, { name: "pm", session: S1, dir: root, terminal: t1 });
  const t2 = h.external(["claude", "--resume", S2]);
  let err = assert.throws(() => P.adoptSession(h.sys, { name: "pm", session: S2, dir: root, terminal: t2 }), (e) => e instanceof ID.Taken && e.exitCode === 3 && /already lives in session 11111111 \(alive in t\d+\)/.test(e.message));
  assert.equal(get("pm").session, S1);
  P.adoptSession(h.sys, { name: "copy", session: S2, dir: root, terminal: t2 });
  assert.throws(() => P.adoptSession(h.sys, { name: "pm", session: S2, dir: root, terminal: t2, relevo: true, why: "x" }), /that session is already copy/);
  const refusals = ID.events().filter((e) => e.op === "refuse");
  assert.equal(refusals.length, 2);
  assert.equal(refusals[0].owner, S1);

  // the CLI says it with exit 3
  const r = spawnSync(process.execPath, [CLI, "adopt", "pm", "--session", S2, "--dir", root], { encoding: "utf8", env: process.env });
  assert.equal(r.status, 3, r.stderr);
});

test("--relevo --why moves the name on purpose: same name, alarms and messages, the old terminal lets go, recorded", () => {
  const h = herdrPlus();
  const t1 = h.external(["claude", "--resume", S1]);
  transcript(S1);
  P.adoptSession(h.sys, { name: "pm", session: S1, dir: root, terminal: t1 });
  A.alarm("pm", "+2h", "check in");
  store.post("pm", { from: "ana", text: "the quote?" });
  const t2 = h.external(["claude", "--resume", S2], { space: "spNew", tab: "tbNew" });
  assert.throws(() => P.adoptSession(h.sys, { name: "pm", session: S2, dir: root, terminal: t2, relevo: true }), /--relevo needs --why/);
  P.adoptSession(h.sys, { name: "pm", session: S2, dir: root, terminal: t2, relevo: true, why: "André moved the PM to the new box" });
  const f = get("pm");
  assert.equal(f.session, S2);
  assert.equal(f.prevSession, S1);
  assert.equal(f.terminal, t2);
  assert.equal(f.space, "spNew");
  assert.equal(f.alarms.length, 1, "its alarms stay");
  assert.equal(store.waiting("pm").length, 1, "its messages stay");
  assert.equal(h.labels[t1]["hire.name"], "", "the old terminal no longer carries the name");
  assert.equal(h.labels[t2]["hire.name"], "pm");
  const ev = ID.events("pm").at(-1);
  assert.deepEqual([ev.op, ev.reason, ev.from, ev.session, ev.why], ["move", "relevo", S1, S2, "André moved the PM to the new box"]);
});

test("it moves by itself after a /clear in its own terminal, or when its old session never had a conversation", () => {
  const h = herdrPlus();
  const S1 = "44444444-dddd-4ddd-8ddd-000000000004", S2 = "55555555-eeee-4eee-8eee-000000000005", S3 = "66666666-ffff-4fff-8fff-000000000006";
  // no transcript for S1: Claude Code never wrote it
  const t1 = h.external(["claude", "--resume", S1]);
  P.adoptSession(h.sys, { name: "pm", session: S1, dir: root, terminal: t1 });
  h.terminals[t1].state = "finished";
  const t2 = h.external(["claude", "--resume", S2]);
  P.adoptSession(h.sys, { name: "pm", session: S2, dir: root, terminal: t2 });
  assert.equal(get("pm").session, S2);
  assert.equal(ID.events("pm").at(-1).reason, "no transcript");

  // /clear inside its terminal: same terminal, labelled pm, now running S3 (its session file says so)
  transcript(S2);
  h.terminals[t2].argv = ["claude"]; h.terminals[t2].foreground = { argv: ["claude"] };
  h.sessionFile(t2, S3);
  process.env.CLAUDE_CODE_SESSION_ID = S3; process.env.HC_TERMINAL_ID = t2;
  try { A.adopt(h.sys, { name: "pm" }); } finally { delete process.env.CLAUDE_CODE_SESSION_ID; delete process.env.HC_TERMINAL_ID; }
  assert.equal(get("pm").session, S3);
  assert.equal(ID.events("pm").at(-1).reason, "clear");
});

test("adopting the same session again changes nothing but where it is", () => {
  const h = herdrPlus();
  const t1 = h.external(["claude", "--resume", S1]);
  P.adoptSession(h.sys, { name: "pm", session: S1, dir: root, terminal: t1 });
  A.alarm("pm", "+1h", "x");
  P.adoptSession(h.sys, { name: "pm", session: S1, dir: root, terminal: t1 });
  assert.equal(get("pm").alarms.length, 1);
  assert.equal(ID.events("pm").at(-1).reason, "again");
});

test("wake --focus brings it to the front where it lives", () => {
  const h = herdrPlus();
  const f = A.create(h.sys, { name: "go", dir: root });
  assert.equal(ID.focus(h.sys, "go"), true);
  assert.deepEqual(h.calls.at(-1), ["herdr-app", "do", "agent.focus", "--terminal", f.terminal]);
});

test("its own space: also with the app not answering it is never a new one; a renamed space is found by its name", () => {
  const h = herdrPlus();
  const f = A.create(h.sys, { name: "seo", dir: root });
  const z = putToSleep(A, store, h, "seo");
  delete h.panes[z.card.pane]; // its card tab was closed
  delete h.spaces[f.space].tabs[z.card.tab];
  const inner = h.sys.exec;
  let down = true;
  h.sys.exec = (cmd, args, o) => (down && cmd === "herdr-app" && args[0] === "ls" ? { code: 1, stdout: "", stderr: "app busy" } : inner(cmd, args, o));
  assert.equal(ID.homeSpace(h.sys, get("seo")), f.space, "app stuck: its own space by id");
  A.wake(h.sys, "seo");
  const run = h.calls.filter((c) => c[0] === "hc" && c[1] === "run").at(-1);
  assert.ok(run.includes(`herdr.space=${f.space}`), "woke in its own space, not a new one (#416)");
  down = false;

  // its space is gone and another one carries its name (remade by hand): that one
  delete h.spaces[f.space];
  h.spaces.spSeo = { id: "spSeo", name: "SEO", tabs: {} };
  assert.equal(ID.homeSpace(h.sys, get("seo"), "spGone"), "spSeo");
  delete h.spaces.spSeo;
  assert.equal(ID.homeSpace(h.sys, get("seo"), "spGone"), null);
  assert.equal(typeof W.wakeHire, "function");
});

// ── before it sleeps, its terminal must still be its session (critic round 5) ──
/** A hire idle past idle_sleep whose terminal now runs `session` (its session file says so). */
function idleWith(h, name, session) {
  const f = A.create(h.sys, { name, dir: root });
  store.update((d) => { d.hires[name].idle_sleep = 1; });
  h.idle(f.terminal, 1);
  if (session) h.sessionFile(f.terminal, session);
  return f;
}
const passes = (h, t0 = new Date()) => { A.tick(h.sys, t0); A.tick(h.sys, new Date(t0.getTime() + 2 * 60e3)); };

test("a /clear in its tab: the idle countdown never sleeps (kills) the new session; the name follows it", () => {
  const h = herdrPlus();
  const NEW = "77777777-aaaa-4aaa-8aaa-000000000007";
  const f = idleWith(h, "clr", NEW);
  passes(h);
  const x = get("clr");
  assert.equal(h.terminals[f.terminal].state, "live", "its terminal (the new session) was not killed");
  assert.equal(x.state, "awake");
  assert.equal(x.terminal, f.terminal);
  assert.equal(x.session, NEW);
  assert.equal(x.prevSession, f.session);
  assert.equal(h.labels[f.terminal]["hire.session"], NEW);
  const ev = ID.events("clr").at(-1);
  assert.deepEqual([ev.op, ev.reason, ev.from, ev.session], ["move", "clear", f.session, NEW]);
});

test("another session in its tab (a relevo by the layer): it lets the terminal go, never kills it, and sleeps with no terminal", () => {
  const h = herdrPlus();
  const OTHER = "88888888-bbbb-4bbb-8bbb-000000000008";
  const f = idleWith(h, "rlv", OTHER);
  h.labels[f.terminal]["hire.name"] = "the-layers-name"; // the layer moved its identity to that tab
  passes(h);
  const x = get("rlv");
  assert.equal(h.terminals[f.terminal].state, "live", "the other session keeps running");
  assert.deepEqual([x.state, x.terminal, x.session], ["asleep", null, f.session]);
  assert.equal(h.labels[f.terminal]["hire.name"], "the-layers-name", "not our label: left as it is");
  assert.equal(ID.events("rlv").at(-1).op, "release");
  assert.equal(A.doSleep(h.sys, "rlv"), null, "asleep with no terminal: nothing to kill");
});

test("its own session in its tab: it still falls asleep as before", () => {
  const h = herdrPlus();
  const f = idleWith(h, "own", null);
  h.sessionFile(f.terminal, get("own").session);
  passes(h);
  assert.equal(get("own").state, "asleep");
  assert.notEqual(h.terminals[f.terminal]?.state, "live", "its own terminal goes, as before");
});
