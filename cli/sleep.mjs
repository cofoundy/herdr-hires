// Sleeping, the parts a hire doesn't ask for: an idle hire falls asleep by itself after `idle_sleep` minutes
// (the countdown is cancelled when someone writes), a `before_sleep` command has to pass first, a hire with
// agents of its own still working never sleeps, the card shows extra lines a layer above leaves for it, and
// `hire history` reads a hire's last turns from its Claude Code transcript.
// Ported from cofoundy-toolkit herdr-app/sesiones/sesiones.py (toolkit#375 rows 1, 3 and 20): the countdown and
// closeout gate of `ciclo`, `antes_de_dormir`, `closeout_check`, `hijos_trabajando`, `ultimos_turnos`.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as WT from "./waits.mjs";
import * as H from "./herdr.mjs";
import * as RD from "./ready.mjs";
import * as AT from "./attention.mjs";

export const RETRY_S = 300; // a before_sleep that said no isn't asked again for 5 min (REINTENTO_CIERRE_S)
export const GATE_TIMEOUT_MS = 60_000; // as long as the toolkit gives closeout.py
export const SLOW_GATE_MS = 3_000; // a gate runs inside the daemon's pass: past this, every hire waiting on that pass waits for it
export const CARD_LINES_MAX = 6; // more than this and the card's buttons fall out of a short pane (dormida's TOPE)

// ── config: per hire (its record) over global (config.json); off by default ──
function pick(f, cfg, key) {
  if (f && Object.prototype.hasOwnProperty.call(f, key)) return f[key];
  return cfg?.[key];
}

/** Minutes an idle hire waits before it falls asleep by itself, or null (off). */
export function idleMinutes(f, cfg = store.config()) {
  const v = pick(f, cfg, "idle_sleep");
  const n = Number(v);
  return v === null || v === undefined || v === false || v === "" || !(n > 0) ? null : n;
}

/** The command that has to exit 0 before the hire sleeps, or null. */
export function beforeSleepCmd(f, cfg = store.config()) {
  const v = pick(f, cfg, "before_sleep");
  return typeof v === "string" && v.trim() ? v : null;
}

// ── agents of its own: terminals it started (`parent` in `hc ls`) that are still busy ──
/** Port of hijos_trabajando: children of this terminal that work, wait on a dialog, or are a `claude -p` (no status). */
export function childrenWorking(terminal, ls) {
  if (!terminal || !ls) return [];
  const rows = Array.isArray(ls) ? ls : Object.values(ls);
  const busy = (x) => {
    const st = typeof x.status === "string" ? x.status : x.status?.state;
    return st === "working" || st === "blocked" || (x.agent === "claude" && !st); // `claude -p` shows no status while it runs
  };
  return rows.filter((x) => x.parent === terminal && (x.state ?? "live") === "live" && (x.agent === "claude-code" || x.agent === "claude") && busy(x))
    .map((x) => x.address);
}

/** A hire falling asleep waits while its own agents work. → null (free to sleep), or a log line ("" if said before). */
export function holdForKids(name, f, ls) {
  const kids = childrenWorking(f.terminal, ls);
  if (!kids.length) return null;
  const why = `waits for its agents: ${kids.join(", ")}`;
  if (f.lastError === why) return "";
  store.update((d) => { if (d.hires[name]) d.hires[name].lastError = why; });
  return `${name}: ${why}`;
}

// ── the before_sleep gate (closeout_check) ──
/** Runs before_sleep for a hire with `sh -c`, HIRE_SESSION and HIRE_NAME_OF in its environment (not HIRE_NAME:
 * that one turns the hire skill on). → {ok, out}: out is its stdout+stderr, cut. No command = ok. */
export function runBeforeSleep(sys, f, cfg = store.config()) {
  const cmd = beforeSleepCmd(f, cfg);
  if (!cmd) return { ok: true, out: "" };
  const clock = sys.now ?? Date.now, t0 = clock();
  const r = sys.exec("env", [`HIRE_SESSION=${f.session ?? ""}`, `HIRE_NAME_OF=${f.name}`, `HIRE_DIR=${f.dir ?? ""}`,
    "/bin/sh", "-c", `cd -- "$HIRE_DIR" 2>/dev/null; ${cmd}`], { timeout: GATE_TIMEOUT_MS });
  const ms = clock() - t0;
  const lines = `${r.stdout ?? ""}\n${r.stderr ?? ""}`.split("\n").map((l) => l.trim()).filter(Boolean);
  const out = R.oneLine(lines.slice(-4).join(" · ") || `exit ${r.code}`, 300);
  const needs = r.code === 0 ? null : needsLine(lines);
  return { ok: r.code === 0, out, ms, ...(needs ? { needs } : {}) };
}

/** A gate's «te_toca: <what>» line: something its person has to do before it may sleep (needs you). → text or null */
export function needsLine(lines) {
  for (const l of lines) { const m = String(l).match(/^te_toca:\s*(.+)$/); if (m) return R.oneLine(m[1], 200); }
  return null;
}

/** Whether a hire may go to sleep now. → {ok: true} | {ok: false, why} */
export function mayFallAsleep(sys, f, ls, cfg = store.config()) {
  const kids = childrenWorking(f.terminal, ls);
  if (kids.length) return { ok: false, why: `${kids.length} agent${kids.length === 1 ? "" : "s"} of its own still working (${kids.join(", ")})`, kids };
  const g = runBeforeSleep(sys, f, cfg);
  if (!g.ok) return { ok: false, why: `before_sleep said no: ${g.out}`, gate: true, needs: g.needs ?? null, ms: g.ms };
  return { ok: true, ms: g.ms };
}

// ── what the countdown sees ──
/** hc's row, corrected where it can't tell (toolkit#375, 10 Dec: pets, comercial and ukconfianza «working» for hours
 * behind finished teammates; contenido, a mute Claude, read as a shell): a mute Claude by its screen, with its
 * transcript's mtime as its turn; a closed turn where only background work is left and nothing it launched since its
 * Claude started is still running, as idle (the toolkit's `turno_cerrado` + `pendientes`). → {st, turn} */
export function idleView(sys, f, entry) {
  let st = f.terminal ? R.terminalState(entry) : "gone";
  let turn = entry?.turn ?? null;
  if (!f.terminal || !entry || (st !== "shell" && st !== "working" && st !== "idle")) return { st, turn };
  const g = H.hcGet(sys, f.terminal);
  if (!g) return { st, turn };
  if (st === "shell" || AT.isMute(g)) {
    const look = RD.liveState(sys, f.terminal, f.session);
    if (look.state === "shell" || look.state === "gone") return { st: look.state, turn };
    return { st: look.state === "starting" ? "working" : look.state, turn: `m${AT.transcript(f.session).mtime}` };
  }
  if (st === "working" && AT.onlyBackground(g, f.session)
      && !AT.pendingTasks(f.session, RD.startedOfPid(g.foreground?.pid ?? g.pid)).length) st = "idle";
  return { st, turn };
}

/** Did it really fall asleep? `doSleep` leaves it awake when it can't put its card. */
export const isAsleep = (name) => store.load().hires[name]?.state === "asleep";

// ── the idle countdown, one step per daemon pass ──
const CLEAR = { idleSince: null, idleTurn: null, sleepsAt: null, sleepRetryAt: null };

/** One pass for an awake hire: start, keep, cancel or finish its idle countdown. `doSleep(sys, name)` is the
 * action that puts it to sleep (actions.mjs). → a line for the daemon's log, or null. */
export function idleStep(sys, name, { entry, ls, now = new Date(), doSleep, owner, needs, cfg = store.config() } = {}) {
  const f = store.load().hires[name];
  if (!f || f.state !== "awake") return null;
  const mins = idleMinutes(f, cfg);
  const { st, turn } = idleView(sys, f, entry);
  const reset = () => {
    if (f.idleSince || f.sleepsAt) store.update((d) => { if (d.hires[name]) Object.assign(d.hires[name], CLEAR); });
  };
  // no countdown: off, not idle, it needs its person, or messages are on their way to it
  if (!mins || st !== "idle" || f.needsYou || store.waiting(name, { now }).length || WT.held(f, now)) { reset(); return null; } // held: a meeting (hire hold)
  if (!f.idleSince || f.idleTurn !== turn) { // someone wrote (or it worked again): from zero
    const since = now.toISOString();
    store.update((d) => { if (d.hires[name]) Object.assign(d.hires[name], { idleSince: since, idleTurn: turn, sleepsAt: new Date(now.getTime() + mins * 60e3).toISOString(), sleepRetryAt: null }); });
    return f.idleSince ? `${name}: someone wrote, idle countdown starts again` : null;
  }
  const sleepsAt = new Date(Date.parse(f.idleSince) + mins * 60e3);
  if (f.sleepsAt !== sleepsAt.toISOString()) store.update((d) => { if (d.hires[name]) d.hires[name].sleepsAt = sleepsAt.toISOString(); }); // idle_sleep changed
  if (now < sleepsAt) return null;
  if (f.sleepRetryAt && now < new Date(f.sleepRetryAt)) return null;
  const own = owner ? owner(name) : "unknown"; // its terminal runs another session (a /clear, a relevo): not this one's to sleep
  if (own === "rebound") return `${name}: its terminal runs a new session after a /clear; the name follows it`;
  if (own === "released") return `${name}: its terminal runs another session; let go of it (not killed)`;
  const may = mayFallAsleep(sys, f, ls, cfg);
  // a slow gate holds the whole pass (a hire asked to sleep --now waits behind it): said every time, to find which one
  const slow = may.ms > SLOW_GATE_MS ? ` (its before_sleep took ${(may.ms / 1000).toFixed(1)} s)` : "";
  if (!may.ok && may.needs && needs) needs(f, may.needs); // «te_toca: …» from before_sleep: ❓ as attention marks it
  if (!may.ok) {
    const retry = new Date(now.getTime() + (may.gate ? RETRY_S * 1000 : 0));
    store.update((d) => { if (d.hires[name]) Object.assign(d.hires[name], { lastError: may.why, sleepRetryAt: may.gate ? retry.toISOString() : null }); });
    return f.lastError === may.why && !slow ? null : `${name}: stays awake, ${may.why}${slow}`;
  }
  store.update((d) => { if (d.hires[name]) Object.assign(d.hires[name], CLEAR, { why: d.hires[name].why || "", sleptBy: "idle" }); });
  doSleep(sys, name);
  if (!isAsleep(name)) return null; // it said why in the log (#72)
  return `${name}: asleep after ${mins} min idle${slow}`;
}

// ── card lines: what a layer above wants the card to say under "waiting for" ──
export function cardLinesFile(name) {
  return path.join(store.paths().home, "card", `${name}.txt`);
}

/** The lines of card/<name>.txt (no blanks), the first CARD_LINES_MAX, and how many more there were. */
export function cardLines(name) {
  let text = "";
  try { text = fs.readFileSync(cardLinesFile(name), "utf8"); } catch { return { lines: [], more: 0 }; }
  const all = text.split(/\r?\n/).map((l) => R.oneLine(l, 160)).filter(Boolean);
  const lines = all.length > CARD_LINES_MAX ? all.slice(0, CARD_LINES_MAX - 1) : all;
  return { lines, more: all.length - lines.length };
}

/** cardView plus the layer's lines. */
export function withCardLines(view, name) {
  const { lines, more } = cardLines(name);
  return { ...view, lines, moreLines: more };
}

// ── history: the last turns of its conversation, read from Claude Code's transcript (ultimos_turnos) ──
export function claudeProjects() {
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
}

function transcriptOf(session, root = claudeProjects()) {
  let best = null;
  let dirs = [];
  try { dirs = fs.readdirSync(root); } catch { return null; }
  for (const d of dirs) {
    const file = path.join(root, d, `${session}.jsonl`);
    try {
      const m = fs.statSync(file).mtimeMs;
      if (!best || m > best.m) best = { file, m };
    } catch { /* not in this project */ }
  }
  return best?.file ?? null;
}

const textOf = (c) => (typeof c === "string" ? c : (Array.isArray(c) ? c : []).filter((x) => x?.type === "text").map((x) => x.text ?? "").join("\n"));

// a line typed by `hc send` from another terminal (the daemon delivering, another agent) arrives wrapped like this
const HC_WRAP = /^<hc from="[^"]*">([\s\S]*)<\/hc>$/;

function readTail(file, size, len) {
  const fd = fs.openSync(file, "r");
  try {
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8").split("\n");
  } finally { fs.closeSync(fd); }
}

/** The last `n` turns with text (no tools, no meta, no <tags>), oldest first. `width` cuts each one; 0 keeps it whole.
 * Reads the end of the file, and more of it while it has fewer than `n` turns: a fresh session can open with
 * hundreds of KB of context before its first prompt (measured 2026-12-04: 638 KB for a two-line conversation). */
export function lastTurns(session, { n = 6, tail = 524_288, width = 400, most = 16 * 1024 * 1024, config = null } = {}) {
  const file = session && transcriptOf(session, config ? path.join(config, "projects") : undefined);
  if (!file) return [];
  let size;
  try { size = fs.statSync(file).size; } catch { return []; }
  for (let len = Math.min(size, tail); ; len = Math.min(size, len * 4)) {
    let lines;
    try { lines = readTail(file, size, len); } catch { return []; }
    const out = [];
    for (const ln of lines) {
      let r;
      try { r = JSON.parse(ln); } catch { continue; } // the first line of a tail is usually cut
      if ((r.type !== "user" && r.type !== "assistant") || r.isMeta) continue;
      let x = textOf(r.message?.content).trim();
      const wrapped = r.type === "user" && x.match(HC_WRAP);
      if (wrapped) x = wrapped[1].trim();
      if (!x || x.startsWith("<")) continue;
      const s = width ? (x.length > width ? `${x.slice(0, width - 1)}…` : x) : x;
      out.push({ who: r.type === "user" ? "you" : "claude", text: s, at: r.timestamp ?? null });
    }
    if (out.length >= n || len >= size || len >= most) return out.slice(-n);
  }
}

/** `hire history` as text: one block per turn. */
export function renderTurns(turns) {
  return turns.map((t) => `${t.who === "you" ? "▶ you" : "● claude"}  ${(t.at ?? "").slice(0, 16).replace("T", " ")}\n${t.text}`).join("\n\n");
}

// ── the commands (hire.mjs only routes to these) ──
/** `hire history <name> [--turns N] [--full] [--json]` */
export function historyCmd(pos, opt) {
  const f = store.load().hires[pos[0]];
  if (!f) { console.error(pos[0] ? `hire: nobody is called "${pos[0]}"` : "hire history <name> [--turns N] [--full] [--json]"); return 1; }
  const n = Math.max(1, Number(opt.turns) || 6);
  const config = f.external?.config ?? null; // an external hire may keep its conversation in its own Claude config
  const turns = lastTurns(f.session, { n, width: opt.full ? 0 : 400, config });
  if (opt.json) { console.log(JSON.stringify({ name: f.name, session: f.session, turns })); return 0; }
  if (!turns.length) { console.log(`${f.name}: no conversation found for session ${f.session} in ${config ? path.join(config, "projects") : claudeProjects()}`); return 0; }
  console.log(renderTurns(turns));
  return 0;
}
