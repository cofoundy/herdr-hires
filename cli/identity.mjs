// Name ↔ session: one name, one session, and the other way round. `hire who` says who a name or a session is and
// where it lives; `hire wake <name> --focus` opens it where it lives and brings it to the front (the toolkit's
// `go NAME`); a hire wakes in its own space, never a new one when the app is slow to answer or its space was
// renamed; `adopt` refuses a name another session already embodies and a session that already is another name,
// unless `--relevo --why` moves the name on purpose — every bind, move and refusal is written down.
// Ported from cofoundy-toolkit herdr-app/sesiones/identidades.py (be, _ligar, who, go, _traer_a_la_vista, _es_clear,
// _transcript, anotar, eventos; toolkit#375 row 19) and sesiones.py `hc_reabrir` (#410, #416). The identity card,
// `nacer` and the home box per machine stay in the layer.
import fs from "node:fs";
import path from "node:path";
import * as store from "./store.mjs";
import * as H from "./herdr.mjs";
import * as TW from "./twin.mjs";
import * as RD from "./ready.mjs";
import * as Sleep from "./sleep.mjs";
import { Oops } from "./oops.mjs";
import { terminalState } from "./attention.mjs";

/** A name or a session that is already taken: exit 3 (as `be` does). */
export class Taken extends Oops {
  constructor(msg, data = {}) { super(msg); this.exitCode = 3; this.data = data; }
}

// ── the record of binds (anotar / eventos) ──
export const logFile = () => path.join(store.paths().home, "identity.jsonl");

export function note(op, name, data = {}) {
  const ev = { ts: new Date().toISOString(), op, name, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v != null && v !== "")) };
  try {
    fs.mkdirSync(path.dirname(logFile()), { recursive: true });
    fs.appendFileSync(logFile(), JSON.stringify(ev) + "\n");
  } catch { /* the record never stops a bind */ }
  return ev;
}

export function events(name) {
  let lines = [];
  try { lines = fs.readFileSync(logFile(), "utf8").split("\n"); } catch { return []; }
  const out = [];
  for (const l of lines) { try { const e = JSON.parse(l); if (!name || e.name === name) out.push(e); } catch { /* a cut line */ } }
  return out;
}

/** Does Claude Code have a conversation for this session? (_transcript) */
export function hasTranscript(session) {
  const root = Sleep.claudeProjects();
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return false; }
  return dirs.some((d) => fs.existsSync(path.join(root, d, `${session}.jsonl`)));
}

/** Where a session runs now: {terminal, live} in Herdr, {pid} outside, or null. */
export const runner = (sys, session) => (session ? TW.twinOf(sys, session) : null);

/** What to do when `name` is to be bound to `session` (be). → {action: "new"|"same"|"move", from?, reason?}.
 * Throws Taken when the session already is another name, or the name lives in another session and nothing says it may
 * move: `relevo` (with `why`), the same terminal after a /clear (labelled with this name, its old session gone), or an
 * old session Claude Code never wrote a conversation for. */
export function decide(sys, db, { name, session, terminal, relevo = false, why }) {
  const other = Object.values(db.hires).find((x) => x.session === session && x.name !== name);
  if (other) {
    note("refuse", name, { session, owner: other.name, why: `that session is already ${other.name}` });
    throw new Taken(`hire: that session is already ${other.name}: one session, one name. Release or forget ${other.name} first.`, { name, session, owner: other.name });
  }
  const f = db.hires[name];
  if (!f) return { action: "new" };
  if (f.session === session) return { action: "same" };
  if (relevo && !String(why ?? "").trim()) throw new Oops("hire: --relevo needs --why \"<why the name moves to this session>\"");
  if (relevo) return { action: "move", from: f.session, reason: "relevo" };
  if (terminal && f.terminal === terminal && clearedIn(sys, terminal, name, f.session)) return { action: "move", from: f.session, reason: "clear" };
  const run = runner(sys, f.session);
  if (!hasTranscript(f.session)) return { action: "move", from: f.session, reason: "no transcript" };
  const where = run?.live ? `alive in ${run.terminal}` : run?.pid ? `alive outside Herdr (pid ${run.pid})` : f.state === "asleep" ? "asleep" : f.state;
  note("refuse", name, { session, owner: f.session, why: `${name} lives in ${f.session} (${where})` });
  throw new Taken(`hire: ${name} already lives in session ${f.session.slice(0, 8)} (${where}). Reach it with: hire tell ${name} "…". `
    + `To move the name to this session on purpose: --relevo --why "…"`, { name, session, owner: f.session, where });
}

/** /clear in its own terminal (_es_clear): the terminal still carries the name, but the Claude in it now runs another
 * session (its session file says so) and the old one runs nowhere else. Its labels still name the old session, so
 * they are not proof it runs there. */
export function clearedIn(sys, terminal, name, old) {
  const g = H.hcGet(sys, terminal);
  if (!g || g.labels?.["hire.name"] !== name) return false;
  const now = RD.sessionOfPid(g.foreground?.pid);
  if (!now || now === old) return false;
  const elsewhere = TW.twinOf(sys, old, { except: terminal });
  return !elsewhere?.live && !elsewhere?.pid;
}

/** Moves a name to another session (inside store.update): keeps its name, about, alarms, inbox and settings. */
export function move(f, { session, terminal, place = {}, dir, awake }) {
  const was = { session: f.session, terminal: f.terminal ?? null, card: f.card ?? null };
  Object.assign(f, {
    session, terminal: terminal ?? null, space: place.space ?? f.space, tab: place.tab ?? f.tab, ...(place.spaceName ? { spaceName: place.spaceName } : {}),
    dir: dir ?? f.dir, state: awake ? "awake" : "asleep", card: null, opening: null, lastError: null, needsYou: null,
    ...(was.session !== session ? { prevSession: was.session } : {}),
    ...(awake ? { wokeAt: new Date().toISOString() } : { sleptAt: new Date().toISOString() }),
  });
  return was;
}

/** After a move: the old terminal stops carrying the name, the old card goes. */
export function leave(sys, was, name) {
  if (was.terminal) {
    const g = H.hcGet(sys, was.terminal);
    if (g?.labels?.["hire.name"] === name) sys.exec("hc", ["label", was.terminal, "hire.name=", "hire.session="]);
  }
  if (was.card?.pane) H.appDo(sys, "pane.close", { pane: was.card.pane });
}

/** Applies a decision inside store.update. `rec` is the record a new hire would get. → {f, was} */
export function apply(db, d, rec) {
  if (d.action === "new") {
    if (db.hires[rec.name]) throw new Oops(`hire: ${rec.name} already exists`);
    const taken = Object.values(db.hires).find((x) => x.session === rec.session);
    if (taken) throw new Taken(`hire: that session is already ${taken.name}: one session, one name.`, { name: rec.name, session: rec.session, owner: taken.name });
    db.hires[rec.name] = rec;
    return { f: rec, was: null };
  }
  const x = db.hires[rec.name];
  if (!x) throw new Oops(`hire: ${rec.name} went away meanwhile; try again`);
  if (d.action === "same" && !rec.terminal) return { f: x, was: null }; // asleep and adopted again: nothing changes
  const was = move(x, { session: rec.session, terminal: rec.terminal, place: { space: rec.space, tab: rec.tab, spaceName: rec.spaceName }, dir: rec.dir, awake: rec.state === "awake" });
  return { f: x, was };
}

/** After the store changed: the old place lets go, the terminal carries the name, the bind is written down. */
export function after(sys, d, f, was, { why } = {}) {
  if (was && (was.terminal !== f.terminal || was.card)) leave(sys, { ...was, terminal: was.terminal !== f.terminal ? was.terminal : null }, f.name);
  if (f.terminal) sys.exec("hc", ["label", f.terminal, `hire.name=${f.name}`, `hire.session=${f.session}`]);
  note(d.action === "move" ? "move" : "bind", f.name, { session: f.session, terminal: f.terminal, from: d.from, reason: d.reason ?? (d.action === "same" ? "again" : "new"), why });
}

// ── before it sleeps: is its terminal still its session? ──
/** The session the Claude in a terminal runs now: its session file (a /clear changes it, the argv doesn't), else the
 * one its argv resumes. null: no Claude there, or it can't be told. */
export function sessionIn(sys, terminal, g = H.hcGet(sys, terminal)) {
  if (!g || (g.state && g.state !== "live")) return null;
  const fg = g.foreground?.argv ?? [];
  if (RD.isClaude(fg)) return RD.sessionOfPid(g.foreground?.pid) ?? RD.sessionInArgv(fg) ?? RD.sessionInArgv(g.argv ?? []);
  if (RD.isStartingShell(fg)) return RD.sessionInArgv(fg) ?? RD.sessionInArgv(g.argv ?? []);
  return null;
}

/** Before the engine puts a hire to sleep (and kills its terminal): the terminal must still run the hire's session.
 * After a /clear in its own terminal the name follows the new session (re-bound, written down, awake again); if
 * another session runs there (a relevo by a layer, a person resumed something else) the hire lets the terminal go
 * — never kills it — and stays asleep with no terminal. → "same" | "unknown" | "rebound" | "released" */
export function reconcile(sys, name) {
  const f = store.load().hires[name];
  if (!f?.terminal) return "unknown";
  const g = H.hcGet(sys, f.terminal);
  const now = sessionIn(sys, f.terminal, g);
  if (!now) return "unknown";
  if (now === f.session) return "same";
  const t = f.terminal;
  const owner = Object.values(store.load().hires).find((x) => x.session === now && x.name !== name);
  if (!owner && clearedIn(sys, t, name, f.session)) {
    store.update((d) => {
      const x = d.hires[name];
      if (!x) return;
      Object.assign(x, { prevSession: x.session, session: now, state: "awake", sleepNow: false, sleepTurn: null, idleSeen: 0,
        idleSince: null, idleTurn: null, sleepsAt: null, sleepRetryAt: null, lastError: null, needsYou: null, wokeAt: new Date().toISOString() });
    });
    sys.exec("hc", ["label", t, `hire.name=${name}`, `hire.session=${now}`]);
    note("move", name, { session: now, terminal: t, from: f.session, reason: "clear" });
    return "rebound";
  }
  store.update((d) => {
    const x = d.hires[name];
    if (x) Object.assign(x, { state: "asleep", terminal: null, card: null, sleepNow: false, sleepTurn: null, idleSeen: 0,
      idleSince: null, idleTurn: null, sleepsAt: null, sleepRetryAt: null, sleptAt: new Date().toISOString(), sleptBy: "released" });
  });
  if (g?.labels?.["hire.name"] === name) sys.exec("hc", ["label", t, "hire.name=", "hire.session="]);
  note("release", name, { session: f.session, terminal: t, runs: now, owner: owner?.name, why: `its terminal runs another session (${now.slice(0, 8)})` });
  return "released";
}

// ── who (who / ficha) ──
/** A hire by name, or by its session (whole or its first 8+ characters). */
export function find(db, ref) {
  const r = String(ref ?? "").trim();
  if (!r) return null;
  if (db.hires[r]) return db.hires[r];
  const hits = Object.values(db.hires).filter((f) => f.session === r || (r.length >= 8 && String(f.session ?? "").startsWith(r)));
  return hits.length === 1 ? hits[0] : null;
}

export function whoView(sys, f) {
  const run = runner(sys, f.session);
  const space = f.space ? (H.appLs(sys)?.spaces ?? []).find((s) => s.id === f.space) : null;
  const last = events(f.name).filter((e) => e.op === "bind" || e.op === "move").at(-1) ?? null;
  return {
    name: f.name, session: f.session, state: f.state, alive: Boolean(run?.live || run?.pid),
    runs: run?.live ? { terminal: run.terminal } : run?.pid ? { pid: run.pid } : null,
    terminal: f.terminal ?? null, space: f.space ?? null, spaceName: space?.name ?? f.spaceName ?? null, tab: f.tab ?? null,
    dir: f.dir ?? null, about: f.about || "", group: f.group ?? null, plain: Boolean(f.plain),
    sleptAt: f.sleptAt ?? null, wokeAt: f.wokeAt ?? null, prevSession: f.prevSession ?? null, bound: last,
    // what its Claude is doing now (working, blocked, idle, done; seq changes each turn): toolkit#375 C6 reads this
    status: run?.live ? terminalState(sys, run.terminal, f.session) : null,
  };
}

export function whoLine(v) {
  const where = v.runs?.terminal ? `alive in ${v.runs.terminal}` : v.runs?.pid ? `alive outside Herdr (pid ${v.runs.pid})` : v.state;
  return `${v.name} · session ${String(v.session).slice(0, 8)} · ${where}${v.spaceName ? ` · space «${v.spaceName}»` : ""} · ${v.dir ?? "?"}`;
}

/** `hire who <name|session> [--json]` → exit code. Unknown: 2. */
export function whoCmd(sys, ref, { json = false } = {}) {
  const f = find(store.load(), ref);
  if (!f) {
    if (json) console.log(JSON.stringify({ ref: ref ?? null, found: false }));
    else console.error(`hire: no hire is called or runs «${ref ?? ""}»`);
    return 2;
  }
  const v = whoView(sys, f);
  console.log(json ? JSON.stringify(v) : whoLine(v));
  return 0;
}

// ── in front (go NAME / _traer_a_la_vista) ──
/** Brings a hire's terminal to the front. → true if Herdr took it. */
export function focus(sys, name) {
  const f = store.load().hires[name];
  if (!f?.terminal) return false;
  return H.appDo(sys, "agent.focus", { terminal: f.terminal }).ok;
}

// ── its own space (#410, #416) ──
/** The space a hire whose tab is gone wakes in: its own (also when the app doesn't answer: never a new one), else a
 * space with its name (it was renamed or remade), else null (a new one). */
export function homeSpace(sys, f, space = f.space) {
  const app = H.appLs(sys);
  if (!app) return space ?? null; // the app is slow or stuck: its own space, by its id (#416)
  const spaces = (app.spaces ?? []).filter((s) => !s.machine);
  if (space && spaces.some((s) => s.id === space)) return space;
  const want = [f.spaceName, f.name].filter(Boolean).map((s) => s.trim().toLowerCase());
  return spaces.find((s) => want.includes(String(s.name ?? "").trim().toLowerCase()))?.id ?? null;
}
