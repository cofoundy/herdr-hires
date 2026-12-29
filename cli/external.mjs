// External hires: a Claude Code agent that runs in another harness (a service, a chat bridge such as buzz-acp) and is
// seen and handled from Herdr as its hire — its space, its face, its card — with one incarnation only.
//   · Herdr never opens it in a terminal: waking runs its start command, a message or an alarm goes through its tell
//     command, the daemon never puts it to sleep nor calls it ended, and a Herdr terminal that resumes its session is
//     reported as a twin.
//   · Its state comes from two sources, never one: "runs" from its status command (exit 0), "working / idle" and its
//     last words from its Claude Code transcript (in its own config folder, when it has one).
//   · Its session follows by itself: the newest transcript of its folder (a harness that restarts starts a new one).
// The engine runs only the commands it was given at attach time; what the harness talks to (a relay, keys, channels)
// stays with the harness and the layer above. Design: cofoundy core/docs/research/2026-12-04_motor-unico/
// e4-fila25-pm-pass.md (toolkit#375 row 25).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as H from "./herdr.mjs";
import * as TW from "./twin.mjs";
import * as SG from "./sign.mjs";
import { notify } from "./service.mjs";
import { Oops } from "./oops.mjs";

export const WORKING_S = 600; // a turn that hasn't closed and was written to in this long is still being worked on
const CARD_MOD = "hire-card";
const CMD_S = 15_000; // how long a status, start, stop or tell command may take

const projectsOf = (config) => path.join(config || process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
/** Claude Code's folder for a working directory: every character that isn't a letter or a digit becomes "-". */
export const projectKey = (dir) => path.resolve(dir).replace(/[^A-Za-z0-9]/g, "-");

/** The newest transcript of the agent's folder → {session, file, mtime} or null. */
export function latestSession(dir, config) {
  const folder = path.join(projectsOf(config), projectKey(dir));
  let best = null;
  let files = [];
  try { files = fs.readdirSync(folder).filter((f) => f.endsWith(".jsonl")); } catch { return null; }
  for (const f of files) {
    try {
      const m = fs.statSync(path.join(folder, f)).mtimeMs;
      if (!best || m > best.mtime) best = { session: f.slice(0, -6), file: path.join(folder, f), mtime: m };
    } catch { /* gone */ }
  }
  return best;
}

const textOf = (c) => (typeof c === "string" ? c : (Array.isArray(c) ? c : []).filter((x) => x?.type === "text").map((x) => x.text ?? "").join("\n"));

/** The end of a transcript → {closed, said, at}: whether its last turn ended (end_turn), its last words, and when. */
export function readTail(file, len = 262_144) {
  let rows = [];
  try {
    const size = fs.statSync(file).size, n = Math.min(size, len), buf = Buffer.alloc(n);
    const fd = fs.openSync(file, "r");
    try { fs.readSync(fd, buf, 0, n, size - n); } finally { fs.closeSync(fd); }
    for (const l of buf.toString("utf8").split("\n")) { try { rows.push(JSON.parse(l)); } catch { /* cut */ } }
  } catch { return { closed: false, said: "", at: null }; }
  let said = "", at = null, closed = false;
  for (const r of rows) if (r?.type === "assistant") { const t = textOf(r.message?.content).trim(); if (t) { said = t; at = r.timestamp ?? at; } }
  for (let i = rows.length - 1; i >= 0; i--) {
    const ty = rows[i]?.type;
    if (ty === "user" || ty === "attachment" || ty === "queue-operation") break;
    if (ty === "assistant") { closed = ["end_turn", "stop_sequence"].includes(rows[i].message?.stop_reason); break; }
  }
  return { closed, said, at };
}

/** Run one of its commands with `sh -c`, with HIRE_NAME_OF, HIRE_DIR, HIRE_SESSION and `extra` in its environment
 * (not HIRE_NAME, as before_sleep and face_cmd: a `hire` call inside the command must not take itself for the hire). */
function run(sys, f, cmd, extra = {}) {
  const env = { HIRE_NAME_OF: f.name, HIRE_DIR: f.dir, HIRE_SESSION: f.session ?? "", ...extra };
  return sys.exec("env", [...Object.entries(env).map(([k, v]) => `${k}=${v}`), "sh", "-c", cmd], { timeout: CMD_S });
}
const said = (r) => R.oneLine((r.stderr || r.stdout || "").trim(), 300);

/** What the agent is doing now → {running: true|false|null, activity, session, said, at, twin}. */
export function look(sys, f, now = new Date()) {
  const x = f.external ?? {};
  const running = x.status ? run(sys, f, x.status).code === 0 : null; // no status command: unknown, never "on"
  const latest = latestSession(f.dir, x.config);
  const session = latest?.session ?? f.session ?? null;
  const tail = latest ? readTail(latest.file) : { closed: false, said: "", at: null };
  const fresh = latest && now - latest.mtime < WORKING_S * 1000;
  const activity = running === false || !latest ? null : !tail.closed && fresh ? "working" : "idle";
  const tw = session ? TW.twinOf(sys, session) : null;
  return { running, activity, session, said: tail.said ? R.oneLine(tail.said, 280) : "", at: tail.at, twin: tw?.live ? tw.terminal : null };
}

// ── attach ──
const CMD_KEYS = ["status", "start", "stop", "tell"];

/** An agent that runs outside Herdr becomes a hire: its own space with its card, its face, its state. An awake hire of
 * the same name is refused (it runs in Herdr: put it to sleep first); an asleep one becomes external and keeps its
 * alarms, group and about. Attaching again changes what is given and keeps the rest. */
export function attach(sys, { name, dir, config, status, start, stop, tell, where, about, group }) {
  if (!R.validName(name)) throw new Oops("hire: a name is lowercase letters, digits and dashes, starting with a letter");
  const folder = path.resolve(dir || process.cwd());
  if (!fs.existsSync(folder)) throw new Oops(`hire: no folder ${folder}`);
  if (config && !fs.existsSync(config)) throw new Oops(`hire: no Claude config folder ${config}`);
  const had = store.load().hires[name];
  if (had && !had.external && had.terminal && ["awake", "falling", "waking"].includes(had.state)) {
    throw new Oops(`hire: ${name} is awake in Herdr (${had.terminal}); one incarnation only: put it to sleep first, then attach it`);
  }
  const given = { status, start, stop, tell, where };
  const external = { ...(had?.external ?? {}), attachedAt: had?.external?.attachedAt ?? new Date().toISOString() };
  for (const k of [...CMD_KEYS, "where"]) if (typeof given[k] === "string") external[k] = given[k];
  if (config) external.config = path.resolve(config);
  const latest = latestSession(folder, external.config);
  const f = { ...(had ?? { created: new Date().toISOString(), alarms: [] }), name, dir: folder, about: about ?? had?.about ?? "", external,
    session: latest?.session ?? had?.session ?? null, state: had?.external ? had.state : "awake", terminal: null, ...(group ? { group } : {}) };
  delete f.opening; delete f.falling;
  // its card, in its space: a space of its own if it has none yet
  let space = had?.space && H.spaceExists(sys, had.space) ? had.space : null, first = null;
  if (!space) {
    const s = H.appDo(sys, "space.new", { name });
    space = s.data?.space ?? null;
    first = s.data?.terminal ?? null;
  }
  let card = had?.card?.pane && cardOpen(sys, had.card.tab) ? had.card : null;
  if (!card && space) {
    const r = H.appDo(sys, "tab.new", { mod: CARD_MOD, props: { name }, name, space });
    if (r.data?.pane) card = { pane: r.data.pane, tab: r.data.tab ?? null };
  }
  if (first) H.killTerminal(sys, first); // the shell space.new starts with: the card is its only tab
  Object.assign(f, { space: space ?? f.space ?? null, tab: card?.tab ?? f.tab ?? null, card });
  store.update((d) => { d.hires[name] = f; });
  return f;
}
const cardOpen = (sys, tab) => Boolean(tab) && (H.appLs(sys)?.spaces ?? []).some((s) => (s.tabs ?? []).some((t) => t.id === tab));

// ── one pass of the daemon for an external hire ──
const signOf = (f, running, current) => {
  const base = SG.baseName(current) || f.name, ask = String(current ?? "").startsWith("❓ ") ? "❓ " : "";
  return running === false ? `${ask}💤 ${base}` : `${ask}${base}`;
};

/** Follow it: state, activity, session, last words, its tab's name, a twin; then hand it what waits for it. */
export const LOOK_EVERY_S = 10; // looking runs commands and reads every terminal (twins): not on every daemon pass
export function step(sys, name, now = new Date()) {
  const f = store.load().hires[name];
  if (!f?.external) return [];
  const out = [];
  if (f.checkedAt && now - Date.parse(f.checkedAt) < LOOK_EVERY_S * 1000) {
    const r = reach(sys, name, now);
    return r.did !== "nothing" && r.did !== "queued" ? [`${name}: ${r.did}`] : [];
  }
  const l = look(sys, f, now);
  const state = l.running === false ? "asleep" : "awake";
  const patch = { state, activity: l.activity, session: l.session, lastSaid: l.said, lastSaidAt: l.at, twin: l.twin, checkedAt: now.toISOString() };
  if (state !== f.state) {
    out.push(`${name}: ${state === "asleep" ? "stopped running" : "runs"} (outside Herdr)`);
    patch[state === "asleep" ? "sleptAt" : "wokeAt"] = now.toISOString();
  }
  if (l.twin && l.twin !== f.twin) {
    notify(sys, `⚠️ ${name} also runs in Herdr (${l.twin}): two copies of one agent. Close one.`);
    out.push(`${name}: a twin in Herdr (${l.twin}) resumes its session`);
  }
  if (f.card?.tab) {
    const current = H.tabName(sys, f.card.tab) ?? f.name;
    const sign = signOf(f, l.running, current);
    if (sign !== current) H.appDo(sys, "tab.rename", { id: f.card.tab, name: sign });
  }
  store.update((d) => { if (d.hires[name]) Object.assign(d.hires[name], patch); });
  const r = reach(sys, name, now);
  if (r.did !== "nothing" && r.did !== "queued") out.push(`${name}: ${r.did}`);
  return out;
}

/** Hand it the waiting messages through its tell command (started first if it doesn't run and can be started), one
 * call per message, in order, with that message's HIRE_ID, HIRE_FROM, HIRE_KIND and HIRE_TEXT: a layer can check each
 * one on its own (the harness took this event) and a batch from two senders is never signed by the first. The first
 * one refused stops the round: the rest wait behind it, so the order holds. */
export function reach(sys, name, now = new Date()) {
  const f = store.load().hires[name];
  const msgs = store.waiting(name);
  if (!msgs.length) return { name, did: "nothing" };
  const x = f.external ?? {};
  if (!x.tell) return { name, did: "queued", state: "no-tell" };
  let started = false;
  if (x.start && x.status && run(sys, f, x.status).code !== 0) {
    const s = run(sys, f, x.start);
    if (s.code !== 0) { lastError(name, `start failed: ${said(s)}`); return { name, did: "queued", state: "not-running" }; }
    started = true;
  }
  let sent = 0;
  for (const m of msgs) {
    const r = run(sys, f, x.tell, { HIRE_ID: m.id ?? "", HIRE_FROM: m.from ?? "", HIRE_KIND: m.kind ?? "message", HIRE_TEXT: f.plain ? m.text : R.letter(m) });
    if (r.code !== 0) {
      lastError(name, `tell failed: ${said(r)}`);
      return sent ? { name, did: "delivered", outside: true, partial: true } : { name, did: "queued", state: "retry" };
    }
    store.done([m]);
    sent++;
  }
  lastError(name, null);
  return { name, did: started ? "woke" : "delivered", outside: true };
}
const lastError = (name, e) => store.update((d) => { if (d.hires[name]) d.hires[name].lastError = e; });

/** `hire wake` on an external hire: its start command (nothing to do if it already runs). */
export function start(sys, name) {
  const f = store.load().hires[name];
  const x = f.external ?? {};
  if (x.status && run(sys, f, x.status).code === 0) return `${name} already runs (outside Herdr)`;
  if (!x.start) throw new Oops(`hire: ${name} runs outside Herdr${x.where ? ` (${x.where})` : ""} and has no start command: attach it again with --start "<command>"`);
  const r = run(sys, f, x.start);
  if (r.code !== 0) { lastError(name, `start failed: ${said(r)}`); throw new Oops(`hire: ${name}'s start command failed: ${said(r)}`); }
  store.update((d) => { if (d.hires[name]) Object.assign(d.hires[name], { state: "awake", wokeAt: new Date().toISOString(), lastError: null }); });
  return `${name} started (outside Herdr)`;
}

/** `hire stop <name>`: its stop command. */
export function stop(sys, name) {
  const f = store.load().hires[name];
  if (!f) throw new Oops(`hire: nobody is called "${name}"`);
  const x = f.external;
  if (!x) throw new Oops(`hire: ${name} lives in Herdr: it falls asleep by itself (hire sleep, inside it)`);
  if (!x.stop) throw new Oops(`hire: ${name} has no stop command: attach it again with --stop "<command>"`);
  const r = run(sys, f, x.stop);
  if (r.code !== 0) throw new Oops(`hire: ${name}'s stop command failed: ${said(r)}`);
  store.update((d) => { if (d.hires[name]) Object.assign(d.hires[name], { state: "asleep", activity: null, sleptAt: new Date().toISOString() }); });
  return `${name} stopped (outside Herdr)`;
}

/** What its card shows beyond the usual: where it runs, whether it runs, what it is doing, its last words, its twin. */
export function cardExtra(f, now = new Date()) {
  const x = f.external ?? {};
  const running = x.status ? f.state !== "asleep" : null;
  return {
    external: {
      where: x.where || "outside Herdr",
      running,
      status: running === null ? "Runs outside Herdr" : running ? (f.activity === "working" ? "Working" : "Running · idle") : "Not running",
      activity: f.activity ?? null,
      said: f.lastSaid || "",
      saidAt: f.lastSaidAt ? R.shortTime(f.lastSaidAt, now) : null,
      twin: f.twin ?? null,
      canStart: Boolean(x.start), canStop: Boolean(x.stop), canTell: Boolean(x.tell),
      lastError: f.lastError ?? null,
    },
  };
}
