// Is a Claude ready to be typed into? Herdr's status when it reports one; for a Claude that Herdr never saw (a "mute"
// terminal: Claude in the foreground, no status), its screen and Claude Code's own session file. Ported from
// cofoundy-toolkit herdr-app/sesiones/sesiones.py (es_mudo, estado_mudo, sesion_de_pid, resume_de, es_claude).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as H from "./herdr.mjs";

/** A dialog on screen (a permission, a menu, "trust this folder?"): nothing is typed over it. */
export const DIALOG = /Enter to select|Do you want to (?:proceed|make this edit|create|allow|run)|Esc to cancel|❯\s*1\.\s|Resume this conversation\?|Would you like to proceed|Enter to confirm|trust (?:the files in )?this folder/i;
/** Claude Code's input line: "❯" and a (non-breaking) space at the start of a line. */
export const PROMPT = /^[❯>][  ]/m;
const SHELLS = new Set(["sh", "bash", "zsh", "fish", "dash", "ksh", "tcsh", "nu", "pwsh"]);

export function claudeSessionsDir() {
  if (process.env.HIRES_CLAUDE_SESSIONS) return process.env.HIRES_CLAUDE_SESSIONS;
  return path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "sessions");
}

/** Claude Code writes ~/.claude/sessions/<pid>.json with its sessionId. → the session id, or null */
export function sessionOfPid(pid) {
  if (!pid) return null;
  try { return JSON.parse(fs.readFileSync(path.join(claudeSessionsDir(), `${Number(pid)}.json`), "utf8")).sessionId ?? null; } catch { return null; }
}

/** When that Claude started (ms), from its session file; 0 if unknown. Background work older than this died with a
 * --resume. */
export function startedOfPid(pid) {
  if (!pid) return 0;
  try { return Number(JSON.parse(fs.readFileSync(path.join(claudeSessionsDir(), `${Number(pid)}.json`), "utf8")).startedAt) || 0; } catch { return 0; }
}

const base = (a) => path.basename(String(a ?? "")).replace(/^-/, "");
export const isClaude = (argv) => Boolean(argv?.length) && base(argv[0]) === "claude";

/** The session an argv resumes or starts (`--resume X`, `-r X`, `--resume=X`, `--session-id X`), or null. */
export function sessionInArgv(argv = []) {
  for (let i = 0; i < argv.length; i++) {
    const a = String(argv[i]);
    if ((a === "--resume" || a === "-r" || a === "--session-id") && argv[i + 1]) return String(argv[i + 1]);
    const m = a.match(/^--(?:resume|session-id)=(.+)$/);
    if (m) return m[1];
  }
  return null;
}

/** A login shell still on its way to a command (`zsh -lic …`), not an interactive one left behind (`zsh -li`). */
export function isStartingShell(argv = []) {
  return SHELLS.has(base(argv[0])) && argv.slice(1).some((a) => /^-[a-z]*c[a-z]*$/i.test(String(a)));
}

/** hc's status of a terminal, as one word, or null when it reports none. */
function statusOf(g) {
  const s = typeof g.status === "string" ? g.status : g.status?.state;
  return s || null;
}

/** What a terminal is doing, looked at closely (one `hc get`, and its screen when it is mute or about to be typed into).
 * → { state: idle | working | blocked | starting | shell | gone, reported, turn, g }
 *   starting = its shell hasn't reached Claude yet; shell = Claude ended and left its shell. */
export function liveState(sys, terminal, session) {
  const g = terminal ? H.hcGet(sys, terminal) : null;
  if (!g || (g.state && g.state !== "live")) return { state: "gone", reported: false, turn: null, g };
  const fg = g.foreground?.argv ?? [];
  const status = statusOf(g);
  const claude = isClaude(fg) || g.agent === "claude-code" || g.status?.app === "claude-code";
  const turn = g.turn ?? null;
  if (!claude) return { state: isStartingShell(fg) ? "starting" : "shell", reported: false, turn, g };
  if (status === "working") return { state: "working", reported: true, turn, g };
  if (status === "blocked") return { state: "blocked", reported: true, turn, g };
  if (status === "idle" || status === "done") return { state: "idle", reported: true, turn, g };
  // mute: Herdr says nothing. Ready only with both signals: Claude Code's session file for this pid says it is this
  // session, and its screen shows the input line with no dialog. In doubt, working: never type over a busy Claude.
  const mine = !session || sessionOfPid(g.foreground?.pid ?? g.pid) === session;
  const screen = readScreen(sys, terminal);
  if (screen == null) return { state: "working", reported: false, turn, g };
  const tail = screen.slice(-3000);
  if (DIALOG.test(tail)) return { state: "blocked", reported: false, turn, g };
  return { state: mine && PROMPT.test(tail) ? "idle" : "working", reported: false, turn, g };
}

export function readScreen(sys, terminal) {
  const r = sys.exec("hc", ["read", terminal, "--lines", "0"]);
  return r.code === 0 ? r.stdout : null;
}
