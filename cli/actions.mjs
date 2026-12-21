// What hires do: be born, get a message, fall asleep, wake up. The CLI and the daemon both call these.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import { scene } from "./scene.mjs";
import * as H from "./herdr.mjs";
import * as X from "./external.mjs";
import * as attention from "./attention.mjs";
import * as S from "./sleep.mjs";
import * as W from "./wake.mjs";
import * as D from "./deliver.mjs";
import * as AL from "./alarms.mjs";
import * as SG from "./sign.mjs";
import * as FX from "./faces.mjs";
import * as ID from "./identity.mjs";
import * as LS from "./listens.mjs";
import * as WT from "./waits.mjs";
import * as P from "./plug.mjs";

const HELD = "held awake until its hold ends (hire hold); it sleeps then";

export const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "hire.mjs");
export const CARD_MOD = "hire-card";
export const ROSTER_MOD = "hire-roster";
const SHIM = path.join(os.homedir(), ".local", "bin", "hire");

export { Oops } from "./oops.mjs";
import { Oops } from "./oops.mjs";
import * as CP from "./copies.mjs";

export function log(line) {
  try {
    fs.mkdirSync(store.paths().home, { recursive: true });
    fs.appendFileSync(store.paths().log, `${new Date().toISOString()} ${line}\n`);
  } catch { /* logging never breaks a hire */ }
}

/** How agents should call the CLI: `hire` when the shim is on PATH, else node + the full path. */
export function cliRef() {
  const onPath = (process.env.PATH ?? "").split(path.delimiter).includes(path.dirname(SHIM));
  return fs.existsSync(SHIM) && onPath ? "hire" : `node "${CLI}"`;
}

// ── faces ──
export function faces(name) {
  const dir = path.join(store.appHome(), "data", "hires", "faces");
  const out = {};
  for (const mood of ["awake", "asleep"]) {
    const file = path.join(dir, `${name}-${mood}.svg`);
    const svg = R.faceSvg(name, mood);
    let had = null;
    try { had = fs.readFileSync(file, "utf8"); } catch { /* not drawn yet */ }
    if (had !== svg && !coreOnly()) store.writeAtomic(file, svg); // a new face style replaces the old drawing; no app here, no drawing
    out[mood] = file;
    out[`${mood}Rel`] = path.relative(store.appHome(), file);
  }
  // the sidebar list shows the asleep face at full strength: there the card's frame already says it sleeps
  const bright = path.join(dir, `${name}-asleep-bright.svg`);
  const brightSvg = R.faceSvg(name, "asleep").replace(' opacity="0.7"', "");
  let had = null;
  try { had = fs.readFileSync(bright, "utf8"); } catch { /* not drawn yet */ }
  if (had !== brightSvg && !coreOnly()) store.writeAtomic(bright, brightSvg);
  out.brightRel = path.relative(store.appHome(), bright);
  return out;
}

/** The faces the list and the card show: the one another program (a layer) shows for its space in spacebar, so a
 * hire looks the same in the sidebar, its list and its card; else the engine's own (faces). */
export function shownFaces(name, db = store.load()) {
  const own = faces(name);
  const icon = db.layerFaces?.[name];
  const rel = icon ? path.relative(store.appHome(), icon) : null;
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel) || !fs.existsSync(icon)) return own;
  return { ...own, awakeRel: rel, asleepRel: rel, brightRel: rel, layer: true };
}

/** Awake as its card shows it: its Claude runs in Herdr, or an outside hire that isn't asleep. */
export const cardAwake = (f) => Boolean(f) && (f.state === "awake" || (Boolean(f.external) && f.state !== "asleep"));

/** The room it sleeps in, for its card: drawn once per style, like its faces. Awake, the room is lit and its face awake. */
export function scenes(name, about = "", db = store.load()) {
  const icon = db.layerFaces?.[name];
  let face = null;
  if (icon && /\.svg$/i.test(icon)) try { face = fs.readFileSync(icon, "utf8"); } catch { /* the layer's file is gone: the engine's cube */ }
  const sc = scene(name, { about, face, night: !cardAwake(db.hires?.[name]) });
  // Herdr keeps a picture by its path: a redrawn room gets a new name, and the old drawings of this hire go
  const dir = path.join(store.appHome(), "data", "hires", "scenes");
  const tag = crypto.createHash("sha1").update(sc.svg).digest("hex").slice(0, 8);
  const file = path.join(dir, `${name}-${tag}.svg`);
  if (!fs.existsSync(file) && !coreOnly()) {
    store.writeAtomic(file, sc.svg);
    for (const old of fs.readdirSync(dir)) if (old !== path.basename(file) && (old === `${name}.svg` || new RegExp(`^${name}-[0-9a-f]{8}\\.svg$`).test(old))) fs.rmSync(path.join(dir, old), { force: true });
  }
  return { rel: path.relative(store.appHome(), file), ratio: sc.ratio, head: sc.head, svg: sc.svg };
}

// ── the sidebar: a "Hires" list above Herdr's agents list, in each of the person's own layouts ──
export function sidebar(on) {
  const app = store.appHome();
  const dir = path.join(app, "layouts");
  let shipped = new Set();
  try {
    shipped = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(app, "installed.json"), "utf8")))
      .filter((k) => k.startsWith("layout:")).map((k) => k.slice(7)));
  } catch { /* an older Herdr: every layout file counts as the person's */ }
  const changed = [], theirs = [];
  let files = [];
  try { files = fs.readdirSync(dir).filter((f) => f.endsWith(".json")); } catch { /* no layouts yet */ }
  for (const file of files) {
    const name = file.slice(0, -5);
    let tree;
    try { tree = JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")); } catch { continue; }
    if (!(on ? R.addRoster(tree, ROSTER_MOD) : R.removeRoster(tree))) continue;
    if (shipped.has(name)) { theirs.push(name); continue; }
    store.writeAtomic(path.join(dir, file), JSON.stringify(tree, null, 2) + "\n");
    changed.push(name);
  }
  store.update((d) => { d.sidebar = on ? (changed.length ? "on" : "none") : "off"; });
  if (changed.length) return { ok: true, message: `sidebar → ${on ? "a Hires list in" : "no Hires list in"} ${changed.join(", ")}${on ? " (undo: hire sidebar off)" : ""}` };
  if (on && theirs.length) return { ok: false, message: `sidebar → ${theirs.join(", ")} ${theirs.length > 1 ? "are" : "is"} Herdr's own and takes no new blocks. Make it yours with \`herdr-app do layout.clone --name ${theirs[0]}\`, then run \`hire sidebar\`.` };
  return { ok: !on, message: on ? "sidebar → no layout with an agents list to put it next to" : "sidebar → no Hires list to take away" };
}

/** Faces in herdr-spacebar's sidebar, when it is installed (faces.mjs): each hire's space in its state now. `ls` is
 * this pass's `hc ls` (the daemon gives it; without it an awake hire keeps the state it showed last). */
export function paintLive(db = store.load(), { ls, sys } = {}) {
  return FX.paint(db, { ls, sys, cubes: faces, log });
}

// ── the daemon: one per machine, started on demand ──
export function daemonPid() {
  try {
    const pid = Number(fs.readFileSync(store.paths().pid, "utf8"));
    if (pid) { process.kill(pid, 0); return pid; }
  } catch { /* not running */ }
  return null;
}

/** Starts the daemon if it isn't running. It runs as a herdr-core terminal of its own (no space or tab labels, so
 * Herdr doesn't show it): a process started from a hire's terminal would die when that terminal is killed to
 * put the hire to sleep (measured on Linux, 2026-12-03). Without hc, a detached child. */
export function ensureDaemon(sys = H.realSys) {
  if (process.env.HIRES_NO_DAEMON) return null;
  const pid = daemonPid();
  if (pid) return pid;
  fs.mkdirSync(store.paths().home, { recursive: true });
  const env = ["HIRES_HOME", "HERDR_APP_HOME", "XDG_STATE_HOME"].filter((k) => process.env[k]).map((k) => `${k}=${process.env[k]}`);
  const r = sys.exec("hc", ["run", "--bg", "--rm", "--no-parent", "--no-notify", "--json", "--name", "hire-daemon", "--cwd", os.homedir(), "--label", "hire.daemon=1",
    "--", "/bin/sh", "-c", 'exec "$@" >>"$0" 2>&1', store.paths().log, "env", ...env, process.execPath, CLI, "daemon", "run"]);
  if (r.code === 0) {
    for (let i = 0; i < 20 && !daemonPid(); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    return daemonPid();
  }
  const out = fs.openSync(store.paths().log, "a");
  const child = spawn(process.execPath, [CLI, "daemon", "run"], { detached: true, stdio: ["ignore", out, out], env: process.env });
  child.unref();
  return child.pid;
}

export function stopDaemon() {
  const pid = daemonPid();
  if (pid) try { process.kill(pid, "SIGTERM"); } catch { /* gone */ }
  return pid;
}

// ── who am I ──
export function me(db = store.load()) {
  const byName = process.env.HIRE_NAME && db.hires[process.env.HIRE_NAME];
  if (byName) return byName;
  const s = process.env.CLAUDE_CODE_SESSION_ID, t = process.env.HC_TERMINAL_ID;
  return Object.values(db.hires).find((f) => (s && f.session === s) || (t && f.terminal === t)) ?? null;
}

function need(db, name) {
  const f = db.hires[name];
  if (!f) {
    const known = Object.keys(db.hires);
    throw new Oops(`hire: nobody is called "${name}"${known.length ? ` (there is ${known.join(", ")})` : ". Make one: hire new <name>"}`);
  }
  return f;
}

function rename(sys, kind, id, name) {
  if (id) H.appDo(sys, `${kind}.rename`, { id, name });
}

// ── born ──
export function create(sys, { name, dir, about, flags = [] }) {
  if (!R.validName(name)) throw new Oops("hire: a name is lowercase letters, digits and dashes, starting with a letter (scout, pr-buddy)");
  const folder = path.resolve(dir || process.cwd());
  if (!fs.existsSync(folder)) throw new Oops(`hire: no folder ${folder}`);
  const f = { name, dir: folder, about: about || "", flags, session: crypto.randomUUID(), state: "awake", created: new Date().toISOString(), alarms: [] };
  store.update((db) => {
    if (db.hires[name]) throw new Oops(`hire: ${name} already exists (hire ls)`);
    db.hires[name] = f;
  });
  const space = H.newId("sp"), tab = H.newId("tb");
  const intro = `Hi ${name}, you were just created. Say hello in one line (who you are and what you do), then go to sleep until someone needs you.`;
  const t = H.runInTab(sys, f, H.claudeArgv(f, { resume: false, prompt: intro, system: R.identityPrompt(f, cliRef()) }), { space, tab });
  if (!t) {
    store.update((db) => { delete db.hires[name]; });
    throw new Oops("hire: Herdr didn't start the terminal (is herdr-core running? try `hc ls`)");
  }
  H.waitForTab(sys, tab);
  rename(sys, "space", space, name);
  rename(sys, "tab", tab, name);
  store.update((db) => Object.assign(db.hires[name], { space, tab, terminal: t }));
  faces(name);
  paintLive();
  ensureDaemon();
  log(`${name}: born in ${t}`);
  return { ...f, space, tab, terminal: t };
}

/** A session that becomes a hire wears its name like a born one (#56): its tab always, its space when alone there. */
function wearName(sys, name, place) {
  if (!place.tab) return;
  rename(sys, "tab", place.tab, name);
  const sp = (H.appLs(sys)?.spaces ?? []).find((s) => s.id === place.space);
  if (!sp || (sp.tabs ?? []).length !== 1) return; // a shared space keeps its own name
  rename(sys, "space", place.space, name);
  store.update((db) => { if (db.hires[name]) db.hires[name].spaceName = name; });
}

/** This Claude Code session becomes a hire (it gets its identity the next time it wakes). */
export function adopt(sys, { name, about, relevo = false, why }) {
  if (!R.validName(name)) throw new Oops("hire: a name is lowercase letters, digits and dashes, starting with a letter");
  const session = process.env.CLAUDE_CODE_SESSION_ID, t = process.env.HC_TERMINAL_ID;
  if (!session || !t) throw new Oops("hire: adopt runs inside Claude Code in a Herdr terminal (no CLAUDE_CODE_SESSION_ID or HC_TERMINAL_ID here)");
  const place = H.placeOf(sys, t) ?? {};
  const d = ID.decide(sys, store.load(), { name, session, terminal: t, relevo, why }); // one name, one session (identity.mjs)
  const { f, was } = store.update((db) => ID.apply(db, d, { name, dir: process.cwd(), about: about || "", flags: [], session, state: "awake", created: new Date().toISOString(), alarms: [], terminal: t, space: place.space, tab: place.tab, spaceName: place.spaceName }));
  ID.after(sys, d, f, was, { why });
  wearName(sys, name, place);
  faces(name);
  paintLive();
  ensureDaemon();
  return { ...store.load().hires[name], bind: d };
}

// ── messages ──
export function tell(sys, name, text, { from, kind = "message" } = {}) {
  if (!String(text ?? "").trim()) throw new Oops("hire: nothing to say (hire tell <name> \"...\")");
  const db = store.load();
  const to = need(db, name);
  if (to.external && !to.external.tell) throw new Oops(`hire: ${name} runs outside Herdr${to.external.where ? ` (${to.external.where})` : ""} and has no tell command: reach it there, or attach it again with --tell "<command>"`);
  const sender = from || me(db)?.name || store.config().you || process.env.USER || "someone";
  store.post(name, { from: sender, kind, text });
  const r = reach(sys, name);
  ensureDaemon();
  return r;
}

/** Get the waiting messages to a hire now if it can take them: deliver, wake, or leave them for the daemon. */
export function reach(sys, name, now = new Date()) {
  return D.reachHire(sys, name, now);
}

export function deliver(sys, f, msgs) {
  return D.deliverNow(sys, f, msgs);
}

export function alarm(name, at, text) {
  const when = R.parseWhen(at);
  if (!when) throw new Oops(`hire: I can't read the time "${at}" (use +30m, +2h, +1d, 09:30 or an ISO date)`);
  const a = { id: crypto.randomBytes(4).toString("hex"), at: when.toISOString(), text: text || "wake up" };
  const x = need(store.load(), name).external;
  if (x && !x.tell) throw new Oops(`hire: ${name} runs outside Herdr and has no tell command, so an alarm couldn't reach it: attach it again with --tell "<command>"`);
  store.update((db) => { need(db, name).alarms = [...(db.hires[name].alarms ?? []), a]; });
  ensureDaemon();
  return a;
}

// ── sleep ──
export function sleepRequest(sys, { why, note, until, now = false }) {
  const db = store.load();
  const f = me(db);
  if (!f) throw new Oops("hire: this session isn't a hire. Make it one first: hire adopt <name> --about \"...\"");
  if (f.external) throw new Oops(`hire: ${f.name} runs outside Herdr; its own harness decides when it stops (hire stop ${f.name})`);
  const t = process.env.HC_TERMINAL_ID || f.terminal;
  const gate = S.runBeforeSleep(sys, f);
  if (!gate.ok && gate.needs) attention.markFromGate(sys, { ...f, terminal: t }, gate.needs); // «te_toca: …»: its person has something to do
  if (!gate.ok) { store.update((d) => { d.hires[f.name].lastError = `before_sleep said no: ${gate.out}`; }); throw new Oops(`hire: not asleep yet, before_sleep said no: ${gate.out}`); }
  const ls = H.hcLs(sys);
  const a = until ? alarm(f.name, until, why || "wake up") : null;
  store.update((d) => Object.assign(d.hires[f.name], {
    state: "falling", why: why || "", note: note || "", terminal: t, sleepAsked: new Date().toISOString(), sleepTurn: ls?.[t]?.turn ?? null, idleSeen: 0, sleepNow: Boolean(now),
  }));
  paintLive();
  ensureDaemon();
  return { name: f.name, alarm: a, daemon: daemonPid() };
}

/** The daemon puts a hire to sleep once its turn has ended: card beside its terminal, then the terminal goes. */
export function doSleep(sys, name) {
  need(store.load(), name);
  const own = ID.reconcile(sys, name); // a /clear or a relevo in its tab: never sleep (kill) a session that isn't its own
  if (own === "rebound") { log(`${name}: its terminal runs a new session after a /clear; the name follows it, awake`); paintLive(); return null; }
  if (own === "released") { log(`${name}: its terminal runs another session; let go of it (not killed), asleep with no terminal`); paintLive(); return null; }
  const f = need(store.load(), name);
  const place = f.terminal ? H.placeOf(sys, f.terminal) : null;
  if (!place) {
    // its terminal still runs (no screen here to put a card on, or it was parked): it goes, or "asleep" would leave its
    // Claude running. An app that is closed (#72) is no screen, as on a core-only box; one that didn't answer may still
    // be there: it stays awake and the next tick tries again.
    const live = f.terminal ? H.hcGet(sys, f.terminal) : null;
    const noScreen = coreOnly() || H.appClosed(sys);
    if (live && !noScreen && H.appLs(sys) == null) {
      store.update((d) => Object.assign(d.hires[name], { state: "awake", lastError: "no card: the Herdr app didn't answer" }));
      log(`${name}: stays awake, the Herdr app didn't answer`);
      return null;
    }
    let cardT = null;
    // a card the app of another machine drew in its tab is still there (it woke and slept again before that machine
    // closed it): it shows it again, no text card beside it (screen.mjs)
    const drawn = noScreen && f.card?.screen ? f.card : null;
    const labels = live?.labels ?? {}; // where it is now: its person may have moved it
    const at = { space: labels["herdr.space"] ?? f.space, tab: labels["herdr.tab"] ?? f.tab };
    if (live) {
      const screen = sys.exec("hc", ["read", f.terminal, "--lines", "0"]);
      if (screen.code === 0) store.writeAtomic(path.join(store.paths().screens, `${name}.txt`), screen.stdout);
      cardT = noScreen && !drawn ? H.runCardTerminal(sys, { ...f, ...at }, cliRef()) : null;
      H.killTerminal(sys, f.terminal);
    }
    store.update((d) => Object.assign(d.hires[name], { state: "asleep", card: drawn ?? (cardT ? { terminal: cardT, tab: at.tab } : null), ...(cardT ? at : {}), terminal: null, sleptAt: new Date().toISOString(), lastError: null, sleepNow: false }));
    log(cardT ? `${name}: asleep, its card terminal ${cardT} keeps its place` : live ? `${name}: asleep, no screen here for its card (its terminal is gone)` : `${name}: asleep (its terminal was not on screen, no card)`);
    return null;
  }
  const screen = sys.exec("hc", ["read", f.terminal, "--lines", "0"]);
  if (screen.code === 0) store.writeAtomic(path.join(store.paths().screens, `${name}.txt`), screen.stdout);
  const card = H.appDo(sys, "pane.split", { pane: place.pane, direction: "right", mod: CARD_MOD, props: { name } });
  const cardPane = card.data?.pane;
  if (cardPane) H.appDo(sys, "pane.rename", { pane: cardPane, name: `${name} · asleep` }); // its header names it, not the mod
  if (!card.ok || !cardPane) {
    store.update((d) => Object.assign(d.hires[name], { state: "awake", lastError: `no card: ${card.err}` }));
    log(`${name}: stays awake, Herdr didn't open the card (${card.err})`);
    return null;
  }
  H.killTerminal(sys, f.terminal);
  const sign = SG.signFor(f, { cfg: store.config().sign, current: H.tabName(sys, place.tab) ?? "" });
  rename(sys, "tab", place.tab, sign);
  store.update((d) => Object.assign(d.hires[name], {
    state: "asleep", card: { pane: cardPane, tab: place.tab }, space: place.space, tab: place.tab, terminal: null, sleptAt: new Date().toISOString(), lastError: null, sign, sleepNow: false,
  }));
  paintLive();
  log(`${name}: asleep, card ${cardPane}`);
  return cardPane;
}

// ── a stopped hire keeps its place ──
const PLACE_RETRY_MS = 60_000; // an app that didn't answer, or a card that didn't open: once a minute, not every pass
const placeLooked = new Map(); // name → when its card was last seen in place: `herdr-app ls` once a minute, not every pass

/** A hire whose Claude ended and whose terminal is gone (its pane was closed, or the machine restarted) leaves its
 * space empty, and Herdr removes an empty space: the hire would exist with nowhere to be found. Its card takes a tab
 * there instead, saying it stopped (Enter resumes it); a space already gone is made again with its name. A stopped
 * hire whose Claude left a shell is repair's (its card goes beside that shell). `apps()` = this pass's `herdr-app ls`.
 * → a log line, or null */
export function keepPlace(sys, name, apps = () => H.appLs(sys), now = new Date()) {
  const f = store.load().hires[name];
  if (!f || f.state !== "stopped" || f.external || coreOnly()) return null;
  if (f.card?.tab && now - (placeLooked.get(name) ?? 0) < PLACE_RETRY_MS) return null;
  const app = apps();
  if (!app) return null;
  const spaces = (app.spaces ?? []).filter((s) => s.id && !s.machine);
  if (f.card?.tab && spaces.some((s) => (s.tabs ?? []).some((t) => t.id === f.card.tab))) { placeLooked.set(name, +now); return null; } // it's there
  if (f.placeTriedAt && now - Date.parse(f.placeTriedAt) < PLACE_RETRY_MS) return null;
  store.update((d) => { if (d.hires[name]) d.hires[name].placeTriedAt = now.toISOString(); });
  const own = f.space && spaces.find((s) => s.id === f.space);
  let space = own?.id ?? null, first = null;
  if (!space) {
    const s = H.appDo(sys, "space.new", { name: f.spaceName || name, ...(f.dir ? { folder: f.dir } : {}) });
    space = s.data?.space ?? null;
    first = s.data?.terminal ?? null;
    if (!space) return `${name}: stopped, and its space couldn't be made again (${s.err || "no answer"}); trying again in a minute`;
  }
  const sign = SG.signFor(f, { cfg: store.config().sign, now });
  const r = H.appDo(sys, "tab.new", { mod: CARD_MOD, props: { name }, name: sign, space });
  if (first) H.killTerminal(sys, first); // the shell space.new starts with: the card is its only tab
  if (!r.data?.pane) return `${name}: stopped, couldn't open its card (${r.err || "no pane"}); trying again in a minute`;
  store.update((d) => {
    const x = d.hires[name];
    if (x?.state === "stopped") Object.assign(x, { card: { pane: r.data.pane, tab: r.data.tab ?? null }, space, tab: r.data.tab ?? x.tab, terminal: null, sign, placeTriedAt: null });
  });
  paintLive();
  return `${name}: stopped; its card keeps its place in «${own?.name || f.spaceName || name}»${own ? "" : " (its space was gone: made again)"}`;
}

// ── wake ──
export const WAKING_S = 90; // a claimed wake with no terminal yet after this long crashed: someone else may try

/** Only one process wakes a hire: the one that turns it to "waking" under the lock. → true if it's us */
export function claimWake(name, now = Date.now()) {
  return store.update((d) => {
    const f = d.hires[name];
    if (!f) return false;
    if (f.state === "waking" && f.opening && !f.opening.failed) return false; // opening: the daemon's opening step owns it
    if (f.state === "waking" && !f.opening && now - Date.parse(f.wakingSince ?? 0) < WAKING_S * 1000) return false;
    f.prevState = f.state === "waking" ? f.prevState : f.state;
    f.state = "waking";
    f.wakingSince = new Date(now).toISOString();
    return true;
  });
}

export function wake(sys, name, { claimed = false } = {}) {
  const db = store.load();
  if (!db.hires[name]) { // not "already waking up": there is nobody to wake
    const known = Object.keys(db.hires);
    throw new Oops(`hire: no hire named ${name}${known.length ? ` (there is ${known.join(", ")})` : ". Make one: hire new <name>"}`);
  }
  if (db.hires[name].external) return X.start(sys, name); // one incarnation: its own harness starts it
  if (!claimed && !claimWake(name)) throw new Oops(`hire: ${name} is already waking up`);
  try {
    return wakeNow(sys, name);
  } catch (e) {
    store.update((d) => { const f = d.hires[name]; if (f?.state === "waking") f.state = f.prevState || "asleep"; });
    throw e;
  }
}

function wakeNow(sys, name) {
  return W.wakeHire(sys, name);
}

export function forget(sys, name) {
  const f = need(store.load(), name);
  H.closeCard(sys, f.card);
  store.update((d) => { delete d.hires[name]; });
  paintLive();
  return f;
}

/** A hire has really lost its Claude: it had a minute to start (right after a start or a wake the terminal
 * isn't listed yet, or its login shell is still on its way to Claude), and no claude runs in its foreground. */
export function ended(sys, f, now = new Date()) {
  const since = Date.parse(f.wokeAt || f.created || 0);
  if (now - since < 60_000) return false;
  const g = f.terminal ? H.hcGet(sys, f.terminal) : null;
  if (!g || g.state !== "live") return true;
  const argv = g.foreground?.argv ?? [];
  return !argv.some((a) => /(^|\/)claude$/.test(a));
}

// ── one pass of the daemon ──
export function tick(sys, now = new Date()) {
  const ls = H.hcLs(sys);
  if (!ls) return ["hc didn't answer"];
  const out = [];
  try { out.push(...CP.follow(sys)); } catch (e) { out.push(`copies: ${e.message}`); } // fila 26: a session copied to another account
  try { out.push(...LS.prune(now)); } catch (e) { out.push(`listens: ${e.message}`); } // this box's, past their end
  for (const { name, then } of WT.endHolds(now)) { // a meeting's hold ended: sleep comes back; its `then`, once
    out.push(`${name}: its hold ended`);
    if (then) try { P.tellQueued(name, then, { from: "hold" }); } catch (e) { out.push(`${name}: ${e.message}`); }
  }
  try { out.push(...WT.waitStep(sys, ls, (name, text, from) => P.tellQueued(name, text, { from }), now)); } catch (e) { out.push(`waits: ${e.message}`); }
  const db = store.load();
  let app; // `herdr-app ls`, read once and only if a stopped hire needs it
  for (const f0 of Object.values(db.hires)) {
    const name = f0.name;
    try {
      const due = AL.ringDue(name, now); // only the due ids, under the lock: one set during this pass stays (#423)
      if (due.length) out.push(`${name}: ${due.length} alarm(s)`);
      const f = store.load().hires[name];
      if (!f) continue;
      if (f.external) { // runs outside Herdr: followed, never opened, put to sleep or called ended here
        out.push(...X.step(sys, name, now));
        if (store.load().hires[name]?.state !== f.state) paintLive();
        continue;
      }
      if (f.state === "waking" && f.opening) { out.push(...W.openingStep(sys, name, now)); continue; }
      SG.showSign(sys, f, now);
      const entry = f.terminal ? ls[f.terminal] : null;
      const st = f.terminal ? R.terminalState(entry) : "gone";
      if (f.state === "falling") {
        if (entry && f.sleepTurn != null && entry.turn > f.sleepTurn + 1) { // its own turn ending counts one
          store.update((d) => { d.hires[name].state = "awake"; });
          out.push(`${name}: someone wrote to it, no nap`);
        } else if (st === "idle") {
          const seen = (f.idleSeen ?? 0) + 1;
          const need = f.sleepNow ? 1 : 2; // sleep --now: at the first idle
          const kids = seen >= need ? S.holdForKids(name, f, ls) : null; // its own agents still working: not yet
          if (seen >= need && WT.held(f, now)) { if (f.lastError !== HELD) { store.update((d) => { d.hires[name].lastError = HELD; }); out.push(`${name}: ${HELD}`); } }
          else if (kids !== null) { if (kids) out.push(kids); }
          else if (seen >= need) { doSleep(sys, name); if (S.isAsleep(name)) out.push(`${name}: asleep`); } // if not, it said why
          else store.update((d) => { d.hires[name].idleSeen = seen; });
        } else if (st === "gone" || st === "shell") {
          doSleep(sys, name); out.push(`${name}: asleep (its Claude had ended)`);
        }
      } else if (f.state === "awake" && (st === "gone" || st === "shell") && ended(sys, f, now)) {
        store.update((d) => { d.hires[name].state = "stopped"; });
        out.push(`${name}: its Claude ended (stopped)`);
      }
      if (st === "gone" && store.load().hires[name]?.state === "stopped") { // nowhere to be found: its card keeps its place
        const k = keepPlace(sys, name, () => (app === undefined ? (app = H.appLs(sys)) : app), now);
        if (k) out.push(k);
      }
      const z = S.idleStep(sys, name, { entry, ls, now, doSleep, owner: (n) => ID.reconcile(sys, n), needs: (h, q) => attention.markFromGate(sys, h, q, now) });
      if (z) out.push(z);
      if (store.waiting(name, { now }).length) {
        const r = reach(sys, name, now);
        if (r.did !== "queued" && r.did !== "nothing") out.push(`${name}: ${r.did}`);
      }
    } catch (e) {
      out.push(`${name}: ${e.message}`);
    }
  }
  try { paintLive(store.load(), { ls, sys }); } catch (e) { out.push(`faces: ${e.message}`); } // working, needs you… as they change
  return out;
}

// ── install ──
/** A box with Herdr's core and no app (a server reached from another machine's app): no card, no sidebar, no faces.
 * Its terminals show in the app of the machine connected to it; the engine sleeps and wakes them the same. */
export const coreOnly = () => !fs.existsSync(store.appHome());

/** Where setup records what it installed: in the app's data, or in the store on a core-only box. */
const installedFile = () => (coreOnly() ? path.join(store.paths().home, "cli.json") : path.join(store.appHome(), "data", "hires", "cli.json"));

function writeShims() {
  fs.mkdirSync(path.dirname(SHIM), { recursive: true });
  store.writeAtomic(SHIM, `#!/bin/sh\nexec "${nodePath()}" "${CLI}" "$@"\n`);
  fs.chmodSync(SHIM, 0o755);
  // its old name stays as an alias: a hire hired before 0.2 remembers `familiar` from its own conversation
  const alias = path.join(path.dirname(SHIM), "familiar");
  store.writeAtomic(alias, `#!/bin/sh\nexec "${nodePath()}" "${CLI}" "$@"\n`);
  fs.chmodSync(alias, 0o755);
}

export function setup(sys, { quiet = false } = {}) {
  const app = store.appHome();
  if (coreOnly()) {
    if (!H.hcLs(sys)) throw new Oops(`hire: no Herdr here (no app folder at ${app}, and hc doesn't answer): install Herdr from https://herdr.dev, or set HERDR_APP_HOME`);
    writeShims();
    store.writeAtomic(installedFile(), JSON.stringify({ node: nodePath(), cli: CLI, home: store.paths().home, version: version(), coreOnly: true }, null, 2));
    if (!quiet) for (const l of [`core-only box (no Herdr app at ${app}): no card or sidebar; its terminals show in the app of a machine connected to it`,
      `command  → ${SHIM}${cliRef() === "hire" ? "" : " (not on your PATH: add ~/.local/bin, or call it with node)"}`]) console.log(l);
    return true;
  }
  // before 0.2 this was herdr-familiars: its card and faces go (the command stays as an alias); the store moves in store.homeDir()
  for (const old of [path.join(app, "mods", "familiar-card"), path.join(app, "data", "familiars"), path.join(app, "data", "familiar-card")])
    fs.rmSync(old, { recursive: true, force: true });
  for (const mod of [CARD_MOD, ROSTER_MOD]) {
    const src = path.join(path.dirname(CLI), "..", "mods", mod);
    const to = path.join(app, "mods", mod);
    fs.mkdirSync(to, { recursive: true });
    for (const file of fs.readdirSync(src)) fs.copyFileSync(path.join(src, file), path.join(to, file));
  }
  const dst = path.join(app, "mods", CARD_MOD);
  store.writeAtomic(installedFile(), JSON.stringify({ node: nodePath(), cli: CLI, home: store.paths().home, version: version() }, null, 2));
  writeShims();
  const check = sys.exec("herdr-app", ["check", dst], { timeout: 60_000 });
  const check2 = sys.exec("herdr-app", ["check", path.join(app, "mods", ROSTER_MOD)], { timeout: 60_000 });
  const verdict = (c) => (c.code === 0 ? "check passed" : `check FAILED: ${(c.stderr || c.stdout).trim()}`);
  // the first setup puts the Hires list in the sidebar once; `hire sidebar off` takes it away for good
  const side = store.load().sidebar ? null : sidebar(true).message;
  const lines = [
    `card mod → ${dst} (${verdict(check)})`,
    `sidebar mod → ${path.join(app, "mods", ROSTER_MOD)} (${verdict(check2)})`,
    ...(side ? [side] : []),
    `command  → ${SHIM}${cliRef() === "hire" ? "" : " (not on your PATH: add ~/.local/bin, or call it with node)"}`,
  ];
  if (!quiet) for (const l of lines) console.log(l);
  return check.code === 0 && check2.code === 0;
}

/** The node to record for the card and the shim: the one on PATH (survives upgrades), else this one. */
export function nodePath() {
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    const p = path.join(dir, "node");
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
  }
  return process.execPath;
}

export function version() {
  try {
    return JSON.parse(fs.readFileSync(path.join(path.dirname(CLI), "..", "package.json"), "utf8")).version;
  } catch { return "0.0.0"; }
}

export function installedVersion() {
  try {
    return JSON.parse(fs.readFileSync(installedFile(), "utf8"));
  } catch { return null; }
}

/** "0.4.10" vs "0.4.9": <0, 0 or >0 (numeric parts; a missing part is 0). */
export function compareVersions(a, b) {
  const pa = String(a ?? "").split(".").map((x) => parseInt(x, 10) || 0), pb = String(b ?? "").split(".").map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}

/** May this CLI run setup over what is installed? Never an older version over a newer one: a session opened before an
 * update still has the old plugin loaded, and its SessionStart (a resume, /clear, a compaction) would put the old
 * command and mods back (Mac, 8 Dec: 0.4.2 over 0.4.4). */
export function mayInstall(inst, own = version()) {
  return !inst?.version || compareVersions(own, inst.version) >= 0;
}

/** Is what setup puts in place still there? A reinstall or a cleanup can remove the mods or the command
 * while cli.json still names this version. */
export function setupIntact() {
  const app = store.appHome();
  if (coreOnly()) return fs.existsSync(SHIM);
  return [CARD_MOD, ROSTER_MOD].every((m) => fs.existsSync(path.join(app, "mods", m, "main.js"))) && fs.existsSync(SHIM);
}
