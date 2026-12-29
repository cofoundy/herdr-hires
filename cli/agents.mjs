// Each hire's face by where it is, for the Agents list and "Needs you" (mods/needs-you/faces.js): who has which face now,
// on this machine and on every machine this Herdr reaches, in data/hires/agents.json. Written only when it changes.
//   { lang, states: { "<machine>/<name>": state }, faces: { "<terminal>" | "<machine>/<terminal>": { icon, frames?, every? }, "session:<id>": { icon } } }
// spacebar's live.json (faces.mjs) goes by space, and a space shared by several hires shows one face; this one goes by hire.
//
// The drawing is the engine's cube, moving as motion.mjs says, or `face_cmd`'s: it runs with HIRE_NAME_OF,
// HIRE_SESSION_OF and HIRE_STATE and may print, besides a path or an svg, JSON { svg, frames: [svg…], every }, or every state at once:
// { states: { working: { svg, frames, every }, … } }. It runs in a process apart (`hire draw`), so a slow one never
// holds up the daemon, and what it drew is kept per hire and state until the command changes.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as M from "./motion.mjs";
import { THERE } from "./remote.mjs";
import { liveState, askFace, STATES } from "./faces.mjs";

const DRAW_EVERY_MS = 10_000; // between two `hire draw`, while a drawing is missing
const DRAW_MS = 90_000; // apart from the daemon there is time: on a loaded machine 20 s cut good drawings
const RETRY_MS = 600_000; // a face_cmd that failed for a hire: its cube until then
const REMOTE_EVERY_MS = 30_000;
const REMOTE_OLD_MS = 600_000; // a machine that stopped answering: its sleeping hires keep their face this long

const dir = (...p) => path.join(store.appHome(), "data", "hires", ...p);
export const agentsFile = () => dir("agents.json");
const drawnFile = () => dir("drawn.json");
const remotesFile = () => path.join(store.homeDir(), "remotes.json");
const readJson = (f, or) => { try { return JSON.parse(fs.readFileSync(f, "utf8")) ?? or; } catch { return or; } };

/** Keep a drawing by its content: the same one is written once, and a new one never shows an old cached picture. */
function keep(svg) {
  const file = dir("frames", `${crypto.createHash("sha1").update(svg).digest("hex").slice(0, 16)}.svg`);
  if (!fs.existsSync(file)) store.writeAtomic(file, svg);
  return file;
}

const kept = ({ svg, frames = [], every }) => ({ icon: keep(svg), ...(frames.length && every ? { frames: frames.map(keep), every } : {}) });

// inside the app's folder a path goes relative: the app may see it elsewhere (Windows, with the engine in WSL)
const inApp = (p) => (p.startsWith(`${store.appHome()}/`) ? p.slice(store.appHome().length + 1) : p);
const mood = (state) => (["asleep", "falling", "stopped"].includes(state) ? "asleep" : "awake");
const cubes = new Map(); // the same drawing every pass
function cube(name, state) {
  const k = `${name} ${state}`;
  if (!cubes.has(k)) cubes.set(k, { svg: R.faceSvg(name, mood(state)), frames: M.frames(name, state), every: M.EVERY });
  return kept(cubes.get(k));
}

const fresh = (d, cmd, now) => Boolean(d) && d.cmd === cmd && (d.face ? fs.existsSync(d.face.icon) : now - d.at < RETRY_MS);

/** `hire draw`: ask face_cmd for what the last pass missed. */
export function draw(sys, db, { cfg = store.config(), now = Date.now(), away = remotes(now) } = {}) {
  const cmd = cfg.face_cmd;
  if (!cmd) return 0;
  let n = 0;
  const states = readJson(agentsFile(), {}).states ?? {};
  for (const f of [...Object.values(db.hires), ...away]) {
    const state = states[idOf(f)];
    if (!state || fresh(readJson(drawnFile(), {})[f.name]?.[state], cmd, now)) continue;
    const r = askFace(sys, cmd, f, state, DRAW_MS);
    const got = r.path ? { [state]: { icon: r.path } } : r.states ? Object.fromEntries(Object.entries(r.states).map(([k, x]) => [k, kept(x)])) : { [state]: null };
    const drawn = readJson(drawnFile(), {});
    for (const [k, face] of Object.entries(got)) (drawn[f.name] ??= {})[k] = { cmd, at: Date.now(), face };
    store.writeAtomic(drawnFile(), JSON.stringify(drawn));
    n++;
  }
  return n;
}

/** Drop the drawings nobody uses any more. */
function prune(faces, drawn, now) {
  const used = new Set();
  const use = (f) => { if (f) { used.add(f.icon); for (const x of f.frames ?? []) used.add(x); } };
  Object.values(faces).forEach((f) => use({ icon: path.join(store.appHome(), f.icon), frames: f.frames?.map((x) => path.join(store.appHome(), x)) }));
  for (const states of Object.values(drawn)) for (const d of Object.values(states)) use(d.face);
  let files = [];
  try { files = fs.readdirSync(dir("frames")); } catch { /* none yet */ }
  for (const f of files) {
    const p = dir("frames", f);
    try { if (!used.has(p) && now - fs.statSync(p).mtimeMs > RETRY_MS) fs.rmSync(p, { force: true }); } catch { /* gone */ }
  }
}

const idOf = (f) => (f.machine ? `${f.machine}/${f.name}` : f.name);

/** The hires of the other machines, as the last answer of each says: [{ machine, name, session, state, terminal, needsYou }]. */
export function remotes(now = Date.now()) {
  return Object.entries(readJson(remotesFile(), {})).flatMap(([machine, d]) => (now - d.at > REMOTE_OLD_MS ? [] : (d.hires ?? []).map((h) => ({ ...h, machine }))));
}

/** `hire remotes`, run apart by the daemon: a machine that is down or slow never holds up a pass. */
export function readRemotes(sys, now = Date.now()) {
  const r = sys.exec("hc", ["machine", "ls", "--json"]);
  if (r.code !== 0) return false;
  let list;
  try { list = JSON.parse(r.stdout); } catch { return false; }
  const had = readJson(remotesFile(), {}), next = {};
  for (const { name, state } of list.machines ?? list ?? []) {
    if (!name) continue;
    if (had[name]) next[name] = had[name];
    if (state && state !== "connected") continue;
    const x = sys.exec("hc", ["exec", "--on", name, "--timeout", "20", "--", ...THERE, "ls", "--json"], { timeout: 25_000 });
    try {
      const d = JSON.parse(x.stdout), all = Array.isArray(d) ? d : d.hires ?? Object.values(d);
      next[name] = { at: now, hires: all.map((h) => ({ name: h.name, session: h.session, state: h.state, terminal: h.terminal ?? null, needsYou: h.needsYou || undefined, external: Boolean(h.external) || undefined })) };
    } catch { /* no hires there, or no answer: what it said last */ }
  }
  store.writeAtomic(remotesFile(), JSON.stringify(next));
  return true;
}

const ran = {}, running = new Set();
/** Run `hire <what>` in a process of its own: one at a time, at most once every `everyMs`. */
export function apart(cli, what, everyMs, now = Date.now()) {
  if (running.has(what) || now - (ran[what] ?? 0) < everyMs) return false;
  ran[what] = now;
  const c = spawn(process.execPath, [cli, what], { detached: true, stdio: "ignore" });
  running.add(what);
  for (const e of ["exit", "error"]) c.on(e, () => running.delete(what));
  c.unref();
  return true;
}

let last = {}; // hire → the state it showed, for a pass that couldn't read its terminal

/** `ls`: this pass's `hc ls`, which lists the terminals of every machine. → { wrote, missing: drawings to ask for } */
export function paint(db, { ls, cfg = store.config(), now = Date.now(), away = remotes(now) } = {}) {
  const cmd = cfg.face_cmd ?? null, drawn = cmd ? readJson(drawnFile(), {}) : {};
  const faces = {}, states = {}, rank = {};
  let missing = 0;
  const faceOf = (name, state) => {
    if (!cmd) return cube(name, state);
    const d = drawn[name] ?? {};
    if (!fresh(d[state], cmd, now)) missing++;
    const had = d[state]?.face ?? Object.entries(d).find(([k, x]) => x.face && mood(k) === mood(state))?.[1].face; // while it's drawn: its nearest face
    return had && fs.existsSync(had.icon) ? had : cube(name, state);
  };
  for (const f of [...Object.values(db.hires), ...away]) {
    if (f.external) continue; // no terminal of its own in Herdr
    const terminal = f.terminal && (f.machine ? `${f.machine}/${f.terminal}` : f.terminal);
    let state = liveState(f, ls ? (terminal ? ls[terminal] ?? null : null) : undefined, last[idOf(f)]);
    if (state === "blocked" && f.needsYou) state = "needs_you"; // Herdr's `blocked` is how a finished turn that asks is marked (attention.mjs)
    states[idOf(f)] = state;
    const up = terminal && state !== "asleep" && state !== "stopped";
    const key = up ? terminal : f.session ? `session:${f.session}` : null;
    if (!key || (key in faces && rank[key] <= STATES.indexOf(state))) continue;
    rank[key] = STATES.indexOf(state);
    const { icon, frames, every } = faceOf(f.name, state);
    faces[key] = up && frames ? { icon: inApp(icon), frames: frames.map(inApp), every } : { icon: inApp(icon) };
  }
  last = states;
  const text = JSON.stringify({ lang: cfg.sign?.lang === "es" ? "es" : "en", states, faces }, null, 1) + "\n";
  let had = null;
  try { had = fs.readFileSync(agentsFile(), "utf8"); } catch { /* first time */ }
  if (had === text) return { wrote: false, missing };
  store.writeAtomic(agentsFile(), text);
  prune(faces, drawn, now);
  return { wrote: true, missing };
}

/** The daemon's pass: the faces, and what a process apart has to bring for the next ones. */
export function step(cli, db, opts = {}) {
  const r = paint(db, opts);
  apart(cli, "remotes", REMOTE_EVERY_MS);
  if (r.missing) apart(cli, "draw", DRAW_EVERY_MS);
  return r;
}
