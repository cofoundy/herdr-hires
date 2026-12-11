// Attention: the three ways an agent waits for its person without saying so.
//  · needs you — its turn ended with a question or a request for its person: the terminal shows in Herdr's
//    «Needs you» and its tab starts with "❓ " until the person writes to it.
//  · stuck — a message to a hire hasn't reached it in STUCK_S: `hire ls --json` says why, and the person gets a
//    system notification (again every few hours while it stays stuck).
//  · usage limit — Claude Code stopped at its usage-limit screen: once the reset time has passed the daemon picks
//    «Stop and wait» (by its text, never by position) and types a reply so the turn goes on.
// By default this looks after hires only; with config `attend: "all"`, after every Claude in Herdr (`hc ls`).
// Ported from cofoundy-toolkit herdr-app/sesiones/sesiones.py (te_toca_sin_espera, fijar_te_toca, mantener_te_toca,
// turno_cerrado, es_mudo, estado_mudo, osc_7501, avisar_atasco, recordar_atascos, por_que_atascada, notify,
// pantalla_limite, reset_limite, reanudar_limites). The behavior, not the code: toolkit#375 rows 9, 10, 11.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store.mjs";
import * as H from "./herdr.mjs";
import { notify as systemNotify } from "./service.mjs";

// The mark: Herdr's «Needs you» is the `blocked` status a program reports with OSC 7501 (`hc --skill`). Claude Code
// reports `blocked` only with a dialog open; a turn that ends in a question stays `done`. So the daemon writes its own
// `blocked` record into the terminal's tty, with a msg that starts with MARK: that is how it tells its mark from a
// real dialog (Claude's say «input needed», «answer: …»). Other tools read MARK (a bus that only types into a `blocked`
// terminal when the block is this mark): never change it.
export const MARK = "❓ ";
export const STUCK_S = 180; // a message that hasn't reached its hire in this long is stuck
export const REMIND_S = 2 * 3600; // a stuck message notifies again this often while it stays stuck
export const LIMIT_RETRY_S = 1800; // the limit screen came back after resuming (the reset hadn't landed): wait this long
const NEEDS_EVERY_S = 10; // how often the daemon looks for turns that ended with something for the person
const FULL_EVERY_S = 60; // how often it also looks at terminals hc doesn't see as Claude (mute ones) and limit screens

// A permission, a question or Claude's «Resume this conversation?» is open: never type over it.
export const DIALOG = /Enter to select|Do you want to (?:proceed|make this edit|create|allow|run)|Esc to cancel|❯\s*1\.\s|Resume this conversation\?|Would you like to proceed|Enter to confirm/i;

/** The attention settings in the store's config.json. */
export function settings(c = store.config()) {
  const remind = Number(c.stuck_remind_min);
  return {
    attend: c.attend === "all" ? "all" : "hires",
    limitReply: typeof c.limit_reply === "string" && c.limit_reply.trim() ? c.limit_reply.trim() : "continue",
    machine: Array.isArray(c.machine_prefixes) ? c.machine_prefixes.map(String).filter(Boolean) : [],
        remindS: Number.isFinite(remind) && c.stuck_remind_min !== null && c.stuck_remind_min !== undefined ? remind * 60 : REMIND_S,
  };
}

// ── pure: what a turn leaves for its person ──

/** Up to n characters, cut at a word, with «…». */
export function short(text, n) {
  const s = String(text ?? "").split(/\s+/).filter(Boolean).join(" ");
  if (s.length <= n) return s;
  let cut = s.slice(0, n - 1);
  if (s[n - 1] !== " " && cut.includes(" ")) cut = cut.slice(0, cut.lastIndexOf(" "));
  return cut.replace(/[,;: ]+$/, "") + "…";
}

const TURN_RE = /^\W*(?:your turn|over to you|needs you|tu turno|te toca|necesito de ti|falta (?:de )?ti)\W*[:—-]\s*\**\s*(.+)/i;
// «Your turn: nothing for now» says it is NOT its person's turn: marking it would lie in «Needs you»
const NO_TURN_RE = /^\W*(?:nothing|none|n\/?a|nada|ninguno|ninguna|ningún)(?![\p{L}\p{N}])/iu;

/** What the agent's last message leaves for its person: a «Your turn: …» line, or a question in its last paragraph.
 * null if nothing. (toolkit `turno_de_andre`) */
export function turnForHuman(text) {
  const lines = String(text ?? "").split("\n").map((l) => l.trim()).filter(Boolean);
  for (const l of lines) {
    const m = l.match(TURN_RE);
    if (m) {
      const val = m[1].replace(/[*_`]/g, "").trim();
      return NO_TURN_RE.test(val) ? null : short(val, 240) || null;
    }
  }
  const para = String(text ?? "").trim().split("\n\n").at(-1) ?? "";
  const qs = para.split("\n").filter((l) => l.trim().endsWith("?"));
  return qs.length ? short(qs.at(-1).replace(/[*_`]/g, "").trim().replace(/^[-• ]+/, ""), 240) : null;
}

// what a person never types: Claude Code's own injected turns, and the letters hires get from each other
const MACHINE = ["<task-notification", "<system-reminder", "<command-", "<local-command", "Caveat:", "[SYSTEM NOTIFICATION",
  "This session is being continued", "<agent-message", "Another Claude session", "[Subagent hand-back", "<hc from=",
  "📨 ", "⏰ ", "🪝 ", "☀️ "];

const textOf = (c) => typeof c === "string" ? c : (Array.isArray(c) ? c.filter((x) => x?.type === "text").map((x) => x.text ?? "").join("\n") : "");

/** Read the end of a transcript (its rows, oldest first) → {last, turn, closed}.
 * last: the agent's last text since its person last wrote · turn: what that leaves for the person (turnForHuman) ·
 * closed: the main turn has ended (the last row that opens or closes a turn is an assistant row with end_turn), even if
 * Herdr still sees it working because a background subagent is alive (toolkit `turno_cerrado`, #400). */
const IDLE_COMPACT = /^Compacted while idle\b/;
// what Claude Code writes as a user row when its person presses Esc: the turn stopped there, at an empty prompt
const INTERRUPTED = /^\[Request interrupted by user( for tool use)?\]$/;
const STOP_HOOK_DONE = new Set(["hook_success", "hook_cancelled"]);

export function readRows(rows, { machine = [] } = {}) {
  const isMachine = (t) => [...MACHINE, ...machine].some((p) => t.trimStart().startsWith(p));
  let last = "";
  for (const r of rows) {
    const msg = r?.message && typeof r.message === "object" ? r.message : {};
    if (r?.type === "assistant") {
      const t = textOf(msg.content).trim();
      if (t) last = t;
    } else if (r?.type === "user") {
      const t = textOf(msg.content).trim();
      if (t && !r.isMeta && !isMachine(t)) last = ""; // what the agent said before has been answered
    }
  }
  let closed = false;
  for (let i = rows.length - 1; i >= 0; i--) {
    const ty = rows[i]?.type;
    // Claude Code 2.1.33x compacts an idle session («Compacted while idle», after its summary and re-attached files):
    // that turn had closed, so the attachments under it don't open it again (pets, 9 Dec: 2 h «working» behind
    // day-old background agents, its screen at an empty prompt)
    if (ty === "system" && IDLE_COMPACT.test(String(rows[i]?.content ?? ""))) { closed = true; break; }
    // comercial, 9 Dec: its person closed a WhatsApp dialog with Esc; 1 h of messages waited behind 4-hour-old teammates
    if (ty === "user" && INTERRUPTED.test(textOf(rows[i]?.message?.content).trim())) { closed = true; break; }
    // Claude Code writes its Stop hooks' result after the turn's last answer (`hook_success` / `hook_cancelled`, event
    // Stop): they ran because the turn ended, so they don't open it (ros-miranda, 11 Dec: 47 min «working» behind
    // day-old teammates, a «Tu turno» question on its screen). A Stop hook that blocks has the turn go on: its rows follow.
    if (ty === "attachment" && STOP_HOOK_DONE.has(rows[i]?.attachment?.type) && rows[i]?.attachment?.hookEvent === "Stop") continue;
    if (ty === "user" || ty === "attachment" || ty === "queue-operation") break;
    if (ty === "assistant") { closed = ["end_turn", "stop_sequence"].includes(rows[i].message?.stop_reason); break; }
  }
  return { last, turn: turnForHuman(last), closed };
}

// ── pure: the usage-limit screen ──
// Measured 2026-12-01 (tests/fixtures/limit-weekly.txt): «You've hit your weekly limit · resets Dec 3 at 11am
// (America/Lima)», then «What do you want to do?» with 1 Stop and wait / 2 Wait here / 3 Switch to usage credits /
// 4 Upgrade your plan. Credits and upgrade cost money: they are the person's, never the daemon's.
const LIMIT = /You[’']ve hit your (?:[\w-]+ )?limit\s*·\s*resets\s+([^(\n]+?)\s*\(([^)\n]+)\)/gi;
const LIMIT_STOP = /^\s*(❯\s*)?(\d)\.\s+Stop and wait\b(.*)$/m;
const LIMIT_END = /enter to confirm[^\n]*\s*$/i; // «Enter…» or, since Claude Code 2.1.34x, «enter to confirm · esc to cancel»
const LIMIT_WHEN = /^(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** The limit screen open at the bottom of a screen → {when, tz, option, cursor}; null unless it is exactly that (another
 * dialog, the limit line without its menu, or anything typed after «Enter to confirm»). (toolkit `pantalla_limite`) */
export function limitScreen(text) {
  const tail = String(text ?? "").slice(-3000);
  let m = null;
  for (const x of tail.matchAll(LIMIT)) m = x;
  if (!m) return null;
  const menu = tail.slice(m.index + m[0].length);
  const op = menu.match(LIMIT_STOP);
  if (!op || !menu.includes("What do you want to do?") || !LIMIT_END.test(menu) || /credits|upgrade/i.test(op[3])) return null;
  return { when: m[1].trim(), tz: m[2].trim(), option: op[2], cursor: Boolean(op[1]) };
}

function validZone(tz) {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return tz; } catch { return Intl.DateTimeFormat().resolvedOptions().timeZone; }
}
function wall(tz, ms) { // the wall clock of `tz` at instant `ms`
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit",
    day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: +p.year, mo: +p.month - 1, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
}
function zoned(tz, y, mo, d, h, mi) { // that wall time in `tz`, as a Date
  const guess = Date.UTC(y, mo, d, h, mi);
  const off = (ms) => { const w = wall(tz, ms); return Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000; };
  return new Date(guess - off(guess - off(guess)));
}

/** The instant of the reset. With a date («Dec 3 at 11am»), the year that puts it nearest to `anchor`; without
 * («11am»), the first time the clock of `tz` shows that hour from `anchor` (when the screen appeared) on.
 * (toolkit `reset_limite`) */
export function limitReset(when, tz, anchor) {
  const m = String(when ?? "").trim().match(LIMIT_WHEN);
  if (!m) return null;
  const zone = validZone(tz);
  const h = (Number(m[3]) % 12) + (m[5].toLowerCase() === "pm" ? 12 : 0), mi = Number(m[4] ?? 0);
  if (h > 23 || mi > 59) return null;
  const at = anchor.getTime(), base = wall(zone, at);
  if (m[1]) {
    const mo = MONTHS.indexOf(m[1].toLowerCase()), d = Number(m[2]);
    if (mo < 0 || d < 1 || d > 31) return null;
    const cands = [base.y - 1, base.y, base.y + 1].map((y) => zoned(zone, y, mo, d, h, mi));
    if (wall(zone, cands[1].getTime()).d !== d) return null; // «Feb 30» rolled over: not a date
    return cands.reduce((a, b) => (Math.abs(b - at) < Math.abs(a - at) ? b : a));
  }
  const r = zoned(zone, base.y, base.mo, base.d, h, mi);
  return r.getTime() >= at ? r : zoned(zone, base.y, base.mo, base.d + 1, h, mi);
}

// ── pure: reading a terminal ──

export const isClaude = (argv) => Array.isArray(argv) && argv.length > 0 && path.basename(String(argv[0])) === "claude";
const statusOf = (g) => (typeof g?.status === "string" ? { state: g.status } : g?.status ?? null);

/** The status is the daemon's own mark, not a dialog of the session. (toolkit `es_nuestro`) */
export const isOurs = (st) => Boolean(st) && st.state === "blocked" && String(st.msg ?? "").startsWith(MARK);

/** Claude runs in the foreground and hc never got a report from it (it happens, on hc's side), or the only report is
 * our mark, or our mark was cleared and hc kept `reported` with no status and no turn. (toolkit `es_mudo`) */
export function isMute(g) {
  if (!isClaude(g?.foreground?.argv)) return false;
  const st = statusOf(g);
  return (!st && (!g.reported || !g.turn)) || (isOurs(st) && !g.turn);
}

/** The state of a Claude hc doesn't see: Claude's title starts with «✳» when it sits still; a dialog shows on screen.
 * When in doubt, working: never type into a busy Claude. (toolkit `estado_mudo`) */
export function muteState(g, screen) {
  if (!String(g?.title ?? "").startsWith("✳")) return "working";
  if (screen == null) return "working";
  return DIALOG.test(screen.slice(-3000)) ? "blocked" : "idle";
}

/** One OSC 7501 root record, with the fields Claude Code uses (`state=…:app=…:kind=…:msg=<base64>`). (toolkit `osc_7501`) */
export function osc7501(state, msg) {
  if (state === "clear") return Buffer.from("\x1b]7501;state=clear\x07");
  const f = [`state=${state}`, "app=claude-code"];
  if (state === "blocked") f.push("kind=question");
  if (msg) f.push("msg=" + Buffer.from(String(msg).slice(0, 2000)).toString("base64"));
  return Buffer.from(`\x1b]7501;${f.join(":")}\x07`);
}

// ── files of Claude Code ──
const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude");
const transcripts = new Map(); // session → its file

function transcriptFile(session) {
  if (!session) return null;
  const known = transcripts.get(session);
  if (known && fs.existsSync(known)) return known;
  const dir = path.join(claudeDir(), "projects");
  let best = null, mtime = -1;
  let subs = [];
  try { subs = fs.readdirSync(dir); } catch { return null; }
  for (const s of subs) {
    const f = path.join(dir, s, `${session}.jsonl`);
    try { const m = fs.statSync(f).mtimeMs; if (m > mtime) { best = f; mtime = m; } } catch { /* not here */ }
  }
  if (best) transcripts.set(session, best);
  return best;
}

/** The end of a session's transcript, read (readRows); {} without one. Its mtime is the «turn» of a mute terminal. */
export function transcript(session, opts = {}) {
  const f = transcriptFile(session);
  if (!f) return { turn: null, closed: false, mtime: 0 };
  let text = "", mtime = 0;
  try {
    const st = fs.statSync(f);
    mtime = Math.floor(st.mtimeMs / 1000);
    const fd = fs.openSync(f, "r");
    try {
      const len = Math.min(st.size, 512 * 1024), buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, st.size - len);
      text = buf.toString("utf8");
    } finally { fs.closeSync(fd); }
  } catch { return { turn: null, closed: false, mtime: 0 }; }
  const rows = [];
  for (const l of text.split("\n")) { try { rows.push(JSON.parse(l)); } catch { /* cut or not JSON */ } }
  return { ...readRows(rows, opts), mtime };
}

// a background task (a shell run in the background, an async subagent) ends with its <task-notification> (completed,
// failed, killed, stopped, error), a TaskStop/KillShell, or, a teammate, its agent-message (toolkit FIN_TAREA)
const TASK_END = /<task-id>([^<]+)<\/task-id>.{0,800}?<status>(?:completed|failed|killed|stopped|error)<\/status>/g;
const TEAM_END = /agent-message from=\\?\\?"([0-9a-z]+)/g;
const pendingSeen = new Map(); // session → {key, ids}

/** Background work this session launched since `sinceMs` (its Claude's start: a --resume kills the older ones) that
 * has no end in its transcript → ids. Reads the whole file, cached by size and mtime: only asked when Herdr says
 * «working» with records and the main turn is closed. (toolkit `leer_transcript` → pendientes) */
export function pendingTasks(session, sinceMs = 0) {
  const f = transcriptFile(session);
  if (!f) return [];
  let st;
  try { st = fs.statSync(f); } catch { return []; }
  const key = `${st.size}:${st.mtimeMs}:${sinceMs}`;
  const hit = pendingSeen.get(session);
  if (hit?.key === key) return hit.ids;
  const launched = new Set(), ended = new Set(), nameOfUse = new Map(), idOfName = new Map();
  let text = "";
  try { text = fs.readFileSync(f, "utf8"); } catch { return []; }
  for (const ln of text.split("\n")) {
    if (!ln) continue;
    if (ln.includes("task-id")) for (const m of ln.matchAll(TASK_END)) ended.add(m[1]);
    if (ln.includes("agent-message")) for (const m of ln.matchAll(TEAM_END)) ended.add(m[1]);
    let r;
    try { r = JSON.parse(ln); } catch { continue; }
    const ms = r.timestamp ? Date.parse(r.timestamp) : 0;
    const tur = r.toolUseResult;
    if (tur && typeof tur === "object" && ms >= sinceMs) {
      if (tur.backgroundTaskId) launched.add(tur.backgroundTaskId);
      else if (tur.isAsync && tur.agentId) {
        launched.add(tur.agentId);
        ended.delete(tur.agentId);
        for (const c of r.message?.content ?? []) if (c && nameOfUse.has(c.tool_use_id ?? "")) idOfName.set(nameOfUse.get(c.tool_use_id), tur.agentId);
      }
    }
    if (r.type !== "assistant") continue;
    for (const x of r.message?.content ?? []) {
      if (x?.type !== "tool_use") continue;
      const inp = x.input ?? {};
      if (x.name === "TaskStop" || x.name === "KillShell") { const id = inp.task_id || inp.shell_id; if (id) ended.add(id); }
      else if (x.name === "Agent" && inp.name) nameOfUse.set(x.id ?? "", String(inp.name));
      else if (x.name === "SendMessage" && ms >= sinceMs) { // a finished subagent spoken to again runs until its next end
        const id = idOfName.get(String(inp.to)) || String(inp.to ?? "");
        if (launched.has(id)) ended.delete(id);
      }
    }
  }
  const ids = [...launched].filter((k) => !ended.has(k));
  pendingSeen.set(session, { key, ids });
  return ids;
}

/** Herdr says «working» only because background work (a subagent, a shell) is alive, and the main turn is closed:
 * the hire takes a message now (#400 for needs-you; for delivery, toolkit#375 fila 9: pets, 8 Dec, waited 15 min
 * behind day-old background agents). `row` is its hc ls row or hc get. */
export function onlyBackground(row, session, opts = {}) {
  const st = typeof row?.status === "string" ? row.status : row?.status?.state;
  return st === "working" && Boolean(row?.records && Object.keys(row.records).length) && Boolean(session) && transcript(session, opts).closed;
}

/** The Claude Code session a terminal runs: a hire's own, `--resume <id>`/`--session-id <id>` in its argv, its
 * `hire.session` label, or ~/.claude/sessions/<pid>.json of its foreground process. */
export function sessionOf(g, hire) {
  if (hire?.session) return hire.session;
  const argv = [...(g?.foreground?.argv ?? []), ...(g?.argv ?? [])].map(String);
  for (const flag of ["--resume", "-r", "--session-id"]) {
    const i = argv.indexOf(flag);
    if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("-")) return argv[i + 1];
  }
  if (g?.labels?.["hire.session"]) return g.labels["hire.session"];
  const pid = g?.foreground?.pid;
  if (pid) try { return JSON.parse(fs.readFileSync(path.join(claudeDir(), "sessions", `${pid}.json`), "utf8")).sessionId ?? null; } catch { /* none */ }
  return null;
}

// ── talking to the terminal and to the person ──

const notify = (sys, text) => systemNotify(sys, text); // service.mjs: the one system notification of the daemon

const readScreen = (sys, t) => { const r = sys.exec("hc", ["read", t, "--lines", "0"], { timeout: 4000 }); return r.code === 0 ? r.stdout : null; };

function ttyOf(sys, pid) {
  if (!pid) return null;
  const r = sys.exec("ps", ["-o", "tty=", "-p", String(pid)], { timeout: 2000 });
  const tty = r.code === 0 ? r.stdout.trim() : "";
  return tty && !tty.startsWith("?") ? `/dev/${tty}` : null;
}

function writeTty(file, data) { // out through the pty to herdr-core, as if the program printed it; never blocks
  let fd;
  try { fd = fs.openSync(file, fs.constants.O_WRONLY | (fs.constants.O_NOCTTY ?? 0) | (fs.constants.O_NONBLOCK ?? 0)); } catch { return false; }
  try { return fs.writeSync(fd, data) === data.length; } catch { return false; } finally { fs.closeSync(fd); }
}

/** Write an OSC 7501 status into the terminal's tty. false when it has no tty we can write. */
export function report(sys, terminal, state, msg, g = H.hcGet(sys, terminal)) {
  const tty = ttyOf(sys, g?.foreground?.pid ?? g?.pid);
  return Boolean(tty) && (sys.writeTty ?? writeTty)(tty, osc7501(state, msg));
}

/** Take our mark off if it is still there (if the person already wrote, Claude has replaced it): a Claude that reports
 * gets its `done` back; a mute one, nothing (as it was). */
export function unmark(sys, terminal) {
  const g = H.hcGet(sys, terminal);
  if (g && isOurs(statusOf(g))) report(sys, terminal, isMute(g) ? "clear" : "done", null, g);
}

/** Before typing a message into a hire that shows as blocked: if the block is only our mark and no dialog is on its
 * screen, the mark steps aside (hc refuses to type into a `blocked` terminal). → true when it may be typed into. */
export function yieldMark(sys, terminal) {
  const g = H.hcGet(sys, terminal);
  if (!g || !isOurs(statusOf(g))) return false;
  const screen = readScreen(sys, terminal);
  if (screen == null || DIALOG.test(screen.slice(-3000))) return false;
  if (!report(sys, terminal, isMute(g) ? "clear" : "done", null, g)) return false;
  for (let i = 0; i < 10; i++) {
    if (!isOurs(statusOf(H.hcGet(sys, terminal)))) return true;
    sys.sleep(100);
  }
  return false;
}

/** Every terminal's tab in the open window: terminal → {tab, name, focused}. */
function tabs(sys) {
  const out = {};
  for (const s of H.appLs(sys)?.spaces ?? []) {
    if (s.machine) continue;
    for (const tb of s.tabs ?? []) for (const tr of tb.terminals ?? []) out[tr.terminal] = { tab: tb.id, name: tb.name ?? "", focused: Boolean(s.active && tb.active) };
  }
  return out;
}
// a tab name we wrote never becomes the name to give back: «❓ scout · …» → «scout»
const baseName = (name) => (String(name ?? "").startsWith(MARK) ? String(name).slice(MARK.length).split(" · ")[0] : String(name ?? ""));
const sign = (base, what) => `${MARK}${base ? `${base} · ` : ""}${what}`;
// an empty name gives the tab back its number, as Herdr names it: never leave our sign on it
const rename = (sys, tab, name) => { if (tab && name != null) H.appDo(sys, "tab.rename", { id: tab, name }); };

/** What a terminal's Claude is doing, as this pass sees it: working, blocked (a dialog of its own), idle or done (its
 * turn closed: our mark sits on it, or only background work is left, #400); `seq` changes with each turn; `ours`: the
 * block is our mark, not a dialog. The getters read the screen and the transcript only when they are needed. */
export function stateOf(g, screenOf, trOf) {
  const st = statusOf(g), ours = isOurs(st);
  if (isMute(g)) return { state: muteState(g, String(g.title ?? "").startsWith("✳") ? screenOf() : null), seq: `m${trOf().mtime}`, mute: true, ours };
  let state = st?.state ?? "idle";
  if (ours) state = "done"; // the mark sits on a finished turn
  // only background work is left (#400); hc gives records as an object keyed by id, never an array
  else if (state === "working" && Object.keys(g.records ?? {}).length && trOf().closed) state = "done";
  return { state, seq: String(g.turn ?? ""), mute: false, ours };
}

/** `stateOf` for one live terminal, read now: what `hire who --json` says as `status` (toolkit#375 C6: the layer asks
 * this instead of reading terminals itself). → null when hc doesn't answer for it. */
export function terminalState(sys, terminal, session) {
  const g = H.hcGet(sys, terminal);
  if (!g || (g.state && g.state !== "live")) return null;
  return stateOf(g, () => readScreen(sys, terminal), () => transcript(session, settings()));
}

// ── stuck: why a message isn't reaching its hire ──

/** What holds the hire, in a person's words: an open dialog gets answered; otherwise it is busy. (toolkit `por_que_atascada`) */
export function stuckReason(sys, f, g = f.terminal ? H.hcGet(sys, f.terminal) : null) {
  if (f.external) { // it runs outside Herdr: what holds it is its tell command, or that it has none
    if (!f.external.tell) return "it runs outside Herdr and has no way to get messages (attach it again with --tell)";
    return f.lastError ? `its tell command fails: ${f.lastError}` : "its tell command hasn't taken the message yet";
  }
  if (f.opening?.problem) return f.opening.problem; // waking: wake.mjs knows why its Claude isn't ready
  if (!f.terminal || !g || (g.state && g.state !== "live")) {
    return f.state === "waking" ? "it has been waking up for minutes and its Claude never came up" : "I can't find its tab";
  }
  const screen = readScreen(sys, f.terminal);
  const lim = limitScreen(screen);
  if (lim) return `it stopped at Claude's usage limit (resets ${lim.when}): it resumes by itself after that`;
  const st = statusOf(g), mute = isMute(g);
  const state = mute ? muteState(g, screen) : isOurs(st) ? "ours" : st?.state ?? "";
  if (state === "blocked") return "a question is open in its tab: answer it";
  if (state === "working" && !mute) return "it is working on something else: the message reaches it when that turn ends";
  return "its tab has been busy all this time: look whether it hung";
}

// ── the pass ──
let last = { needs: 0, full: 0 };

/** One attention pass of the daemon. Cheap to call every tick: it only looks every NEEDS_EVERY_S (and at limit screens
 * and mute terminals every FULL_EVERY_S). → log lines */
export function tick(sys, now = new Date(), { force = false } = {}) {
  const t0 = now.getTime();
  if (!force && t0 - last.needs < NEEDS_EVERY_S * 1000) return [];
  const full = force || t0 - last.full >= FULL_EVERY_S * 1000;
  last = { needs: t0, full: full ? t0 : last.full };
  const cfg = settings();
  const db = store.load();
  if (cfg.attend !== "all" && !Object.keys(db.hires).length && !db.attention) return [];
  const ls = H.hcLs(sys);
  if (!ls) return [];
  const att = { needs: {}, limits: {}, ...(db.attention ?? {}) };
  const patch = {}; // hire name → fields to set
  const out = [];
  const byTerminal = Object.fromEntries(Object.values(db.hires).filter((f) => f.terminal).map((f) => [f.terminal, f]));
  const win = tabs(sys);

  // the terminals to look at: hires' always; with attend "all", every Claude (mute ones on the full pass)
  const seen = new Set();
  for (const row of Object.values(ls)) {
    const t = row.address;
    if (row.state && row.state !== "live") continue;
    const hire = byTerminal[t];
    // another box's terminal («arch/t4v») is that box's to look after: its own engine or layer (two owners otherwise)
    if (!hire && String(t).includes("/")) continue;
    if (!hire && !(cfg.attend === "all" && (row.agent === "claude-code" || full || att.needs[t] || att.limits[t]))) continue;
    const g = H.hcGet(sys, t);
    if (!g || g.labels?.["hire.daemon"]) continue;
    const mute = isMute(g);
    if (!mute && row.agent !== "claude-code" && !isClaude(g.foreground?.argv) && statusOf(g)?.app !== "claude-code") continue;
    seen.add(t);
    const session = sessionOf(g, hire);
    let screen;
    const screenOf = () => (screen === undefined ? (screen = readScreen(sys, t)) : screen);
    let tr;
    const trOf = () => (tr ??= transcript(session, cfg));
    const { state, seq, ours } = stateOf(g, screenOf, trOf);
    const c = { t, g, hire, session, state, seq, mute, ours, tab: win[t], who: hire?.name || baseName(win[t]?.name) || t };
    try { needsYou(sys, c, att, patch, cfg, t0, trOf, out); } catch (e) { out.push(`${t}: needs-you check failed: ${e.message}`); }
    if (full && state !== "working") try { limits(sys, c, att, cfg, t0, screenOf, out); } catch (e) { out.push(`${t}: limit check failed: ${e.message}`); }
  }
  // gone terminals keep nothing (an asleep hire's tab carries its own sign)
  for (const t of Object.keys(att.needs)) if (!seen.has(t) && !ls[t]) {
    const n = att.needs[t]; delete att.needs[t];
    if (n.name) patch[n.name] = { ...patch[n.name], needsYou: null };
  }
  if (full) for (const t of Object.keys(att.limits)) if (!ls[t]) delete att.limits[t];

  for (const f of Object.values(db.hires)) try { stuck(sys, f, att, patch, cfg, t0, win, out); } catch (e) { out.push(`${f.name}: stuck check failed: ${e.message}`); }

  if (JSON.stringify(att) !== JSON.stringify(db.attention ?? { needs: {}, limits: {} }) || Object.keys(patch).length) {
    store.update((d) => { // only attention writes `attention`; the hire fields go onto the record as it is now
      d.attention = att;
      for (const [name, p] of Object.entries(patch)) if (d.hires[name]) Object.assign(d.hires[name], p);
    });
  }
  return out;
}

/** Needs you: mark a turn that ended with something for its person; keep it until the person writes. (toolkit
 * `te_toca_sin_espera`, `fijar_te_toca`, `mantener_te_toca`, `soltar`) */
function needsYou(sys, c, att, patch, cfg, t0, trOf, out) {
  const rec = att.needs[c.t];
  const quiet = c.state === "idle" || c.state === "done";
  if (rec) {
    let why = null;
    if (!quiet || String(rec.seq) !== c.seq) why = "its person wrote";
    else if (!rec.from && !trOf().turn) why = "its last message no longer asks anything"; // a gate's ask isn't in the transcript
    if (why) {
      unmark(sys, c.t);
      if (rec.tab) rename(sys, rec.tab, rec.tabName);
      delete att.needs[c.t];
      if (rec.name) patch[rec.name] = { ...patch[rec.name], needsYou: null };
      out.push(`${c.who}: needs you no more (${why})`);
      return;
    }
    if (rec.marked && !c.ours && !c.tab?.focused) { // the mark got lost (Claude re-reported idle, hc restarted): put it back
      rec.marked = markNeeds(sys, c.t, rec.question, c.g);
      if (rec.marked) out.push(`${c.who}: still needs you; marked again`);
    }
    return;
  }
  if (!quiet || !c.session) return;
  if (c.hire && (c.hire.state !== "awake" || store.waiting(c.hire.name).length)) return; // messages on the way: they go first
  if (c.hire?.waits?.length) return; // it waits on another tab (hire wait): that tab's ask is the one (toolkit `atada`)
  if (c.tab?.focused) return; // the person has it in front: answering it right there
  const turn = trOf().turn;
  if (!turn) return;
  const marked = markNeeds(sys, c.t, turn, c.g);
  const tabName = c.hire ? c.hire.name : baseName(c.tab?.name);
  if (c.tab?.tab) rename(sys, c.tab.tab, sign(tabName, short(turn, 40)));
  if (!marked) notify(sys, `${MARK}${c.who} · ${short(turn, 120)}`); // no tty: Herdr can't show it, the system does
  att.needs[c.t] = { session: c.session, question: turn, seq: c.seq, at: new Date(t0).toISOString(), marked, tab: c.tab?.tab ?? null,
    tabName, ...(c.hire ? { name: c.hire.name } : {}) };
  if (c.hire) patch[c.hire.name] = { ...patch[c.hire.name], needsYou: turn };
  out.push(`${c.who}: needs you (${short(turn, 80)}); ${marked ? "in «Needs you»" : "notified"}`);
}

const markNeeds = (sys, t, question, g) => report(sys, t, "blocked", MARK + short(question, 200), g);

/** Needs you set from outside its transcript — before_sleep's «te_toca: <what>»: the same mark as a turn that asks
 * (❓ in «Needs you», the tab's sign, needsYou on the hire), kept until its person writes to it. */
export function markFromGate(sys, f, question, now = new Date()) {
  const t = f.terminal;
  const g = t ? H.hcGet(sys, t) : null;
  if (!g) { store.update((d) => { if (d.hires[f.name]) d.hires[f.name].needsYou = question; }); return false; }
  const rec0 = store.load().attention?.needs?.[t];
  if (rec0?.question === question) return rec0.marked; // already marked with this ask
  const tab = tabs(sys)[t];
  const marked = markNeeds(sys, t, question, g);
  if (tab?.tab) rename(sys, tab.tab, sign(f.name, short(question, 40)));
  if (!marked) notify(sys, `${MARK}${f.name} · ${short(question, 120)}`);
  store.update((d) => {
    d.attention ??= { needs: {}, limits: {} };
    d.attention.needs ??= {};
    d.attention.needs[t] = { session: f.session, question, seq: isMute(g) ? `m${transcript(f.session, settings()).mtime}` : String(g.turn ?? ""), at: now.toISOString(), marked, tab: tab?.tab ?? null,
      tabName: rec0?.tabName ?? f.name, name: f.name, from: "before_sleep" };
    if (d.hires[f.name]) d.hires[f.name].needsYou = question;
  });
  return marked;
}

/** Usage limit: once a minute, the screen of each Claude that isn't working; past the reset, «Stop and wait» and the
 * reply. (toolkit `reanudar_limites`) */
function limits(sys, c, att, cfg, t0, screenOf, out) {
  const info = limitScreen(screenOf());
  if (!info) {
    const r = att.limits[c.t];
    if (r && !(r.done && t0 - Date.parse(r.done) < LIMIT_RETRY_S * 1000)) delete att.limits[c.t];
    return;
  }
  const key = `${info.when} (${info.tz})`;
  let rec = att.limits[c.t] ?? {};
  if (rec.when !== key) rec = att.limits[c.t] = { when: key, seen: new Date(t0).toISOString(), ...(rec.done ? { done: rec.done } : {}) };
  const reset = limitReset(info.when, info.tz, new Date(Date.parse(rec.seen) || t0));
  if (!reset) {
    if (!rec.unreadable) { rec.unreadable = true; out.push(`${c.who}: usage-limit screen with a reset I can't read («${key}»): left alone`); }
    return;
  }
  rec.reset = reset.toISOString();
  if (t0 < reset.getTime() || (rec.done && t0 - Date.parse(rec.done) < LIMIT_RETRY_S * 1000)) return;
  rec.done = new Date(t0).toISOString();
  const [ok, what] = resumeLimit(sys, c.t, info, cfg.limitReply);
  out.push(`${c.who}: usage limit reset (${key}): ${what}`);
  if (!ok) notify(sys, `⚠️ ${c.who} is still at its usage-limit screen after the reset: ${what}. Have a look.`);
}

/** «Stop and wait» (its number; if the digit only moved the cursor, Enter on THAT option), then the reply. Between
 * steps it reads the screen again: it only types over the limit screen, and the reply only once no dialog is open. */
export function resumeLimit(sys, t, info, reply = "continue") {
  const again = () => { sys.sleep(800); const s = readScreen(sys, t); return [s, limitScreen(s)]; };
  sys.exec("hc", ["keys", t, info.option]);
  let [screen, still] = again();
  if (still?.cursor) { sys.exec("hc", ["keys", t, "enter"]); [screen, still] = again(); }
  if (screen == null) return [false, "couldn't read its screen after choosing; typed nothing"];
  if (still) return [false, "the limit screen is still open after choosing «Stop and wait»"];
  if (DIALOG.test(screen.slice(-3000))) return [false, "another dialog is open: typed nothing"];
  const r = sys.exec("hc", ["send", "--force", t, reply], { timeout: 75_000, env: H.asEngine() });
  if (r.code !== 0) return [false, `chose «Stop and wait» but typing «${reply}» failed`];
  return [true, `chose «Stop and wait» and typed «${reply}»`];
}

/** Stuck: a message older than STUCK_S that hasn't reached its hire. (toolkit `avisar_atasco`, `recordar_atascos`) */
function stuck(sys, f, att, patch, cfg, t0, win, out) {
  const msgs = store.waiting(f.name, { now: new Date(t0) }); // one held for its listen's opening is not stuck
  const was = f.stuck;
  if (!msgs.length) {
    if (was) {
      if (was.marked && f.terminal) unmark(sys, was.terminal ?? f.terminal);
      if (was.tab && f.terminal) rename(sys, was.tab, f.name);
      patch[f.name] = { ...patch[f.name], stuck: null };
      out.push(`${f.name}: not stuck any more`);
    }
    return;
  }
  const since = Date.parse(msgs[0].at);
  if (!(t0 - since >= STUCK_S * 1000)) return;
  const n = msgs.length, what = `${n} message${n === 1 ? "" : "s"} not delivered`;
  const g = f.terminal ? H.hcGet(sys, f.terminal) : null;
  const reason = stuckReason(sys, f, g);
  const live = Boolean(g) && (!g.state || g.state === "live");
  const s = { since: new Date(since).toISOString(), n, reason, notified: was?.notified ?? null, marked: was?.marked ?? false,
    terminal: f.terminal ?? null, tab: was?.tab ?? null };
  const remind = was && cfg.remindS > 0 && t0 - Date.parse(was.notified ?? 0) >= cfg.remindS * 1000;
  if (!was || remind) {
    // in «Needs you» with what doesn't arrive and why, only over a quiet Claude: a dialog already put it there, and a
    // mark over a working one would hide that it works (and its own next report replaces it anyway)
    const st = statusOf(g);
    const quiet = live && (isMute(g) ? !isOurs(st) && muteState(g, readScreen(sys, f.terminal)) === "idle" : st?.state === "idle" || st?.state === "done");
    if (quiet) s.marked = report(sys, f.terminal, "blocked", `${MARK}${what}: ${short(reason, 160)}`, g);
    const tab = live ? win[f.terminal]?.tab : null;
    if (tab) { rename(sys, tab, sign(f.name, `${n} not delivered`)); s.tab = tab; }
    notify(sys, `${MARK}${f.name} · ${what}: ${reason}`);
    s.notified = new Date(t0).toISOString();
    out.push(`${f.name}: stuck, ${what} (${reason})${was ? " — reminded" : ""}`);
  }
  patch[f.name] = { ...patch[f.name], stuck: s };
}

/** The daemon has someone to look after even with no hires: attend "all". */
export const wanted = () => settings().attend === "all";
