// A hire whose session Claude Code copied to another account follows the copy. Ported from cofoundy-toolkit
// sesiones.py `seguir_copias` (toolkit#375 fila 26).
//
// Resuming a session that another Claude account started, Claude Code asks «This session belongs to another account»
// → «Copy to <account> and continue» → «Continue», and writes the copy to a NEW transcript: its first line is a
// `history-suppression` row with `cause: fork_inherit`, and its rows carry `forkedFrom.sessionId` = the old session.
// A `/branch` or `--fork-session` of one's own carries `forkedFrom` but not `fork_inherit`: never followed.
// That dialog is the person's consent to move the history to the account signed in now, so it is never typed: the
// opening step names it as the reason the hire isn't awake (`ACCOUNT_REASON`), and once the person copies it, the
// next pass moves the hire to the copy, so its next sleep and wake resume the copy and not the old one.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store.mjs";

export const ACCOUNT = /This session belongs to another account|Copy this session to \S+\?/;
export const ACCOUNT_REASON = "another Claude account started its session: choose «Copy to … and continue», then «Continue»; I follow the copy by myself";
const FORKED = /"forkedFrom":\s*\{\s*"sessionId":\s*"([0-9a-f-]{36})"/;
const HEAD = 1 << 20; // the inherited rows come right after the first line

const projects = () => path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects");
const origin = new Map(); // transcript → the session it is a copy of, or "" (read once: a transcript's head never changes)

function originOf(file) {
  if (origin.has(file)) return origin.get(file);
  let head;
  try {
    const fd = fs.openSync(file, "r");
    try { const b = Buffer.alloc(HEAD); head = b.subarray(0, fs.readSync(fd, b, 0, HEAD, 0)).toString("utf8"); } finally { fs.closeSync(fd); }
  } catch { return null; } // unreadable now: look again next pass
  const nl = head.indexOf("\n");
  if (nl < 0) return null; // still being written
  const m = head.slice(0, nl).includes("fork_inherit") ? FORKED.exec(head) : null;
  if (!m && head.slice(0, nl).includes("fork_inherit")) return null; // its inherited rows aren't written yet
  const from = m ? m[1] : "";
  origin.set(file, from);
  return from;
}

/** {old session → [{session, mtime}]} of every account copy under Claude's projects folder. */
export function copies(dir = projects()) {
  const out = new Map();
  let subs = [];
  try { subs = fs.readdirSync(dir); } catch { return out; }
  for (const s of subs) {
    let files = [];
    try { files = fs.readdirSync(path.join(dir, s)).filter((f) => f.endsWith(".jsonl")); } catch { continue; }
    for (const f of files) {
      const file = path.join(dir, s, f);
      const from = originOf(file);
      if (!from) continue;
      let mtime = 0;
      try { mtime = fs.statSync(file).mtimeMs; } catch { continue; }
      if (!out.has(from)) out.set(from, []);
      out.get(from).push({ session: f.slice(0, -6), mtime });
    }
  }
  return out;
}

/** One pass: each hire whose session was copied moves to its copy (the one written last), one hop a pass
 * (A→B→C takes two). External hires run in their own harness and are left alone. → log lines */
export function follow(sys, dir = projects()) {
  const db = store.load();
  const mine = Object.values(db.hires).filter((f) => f.session && !f.external);
  if (!mine.length) return [];
  const all = copies(dir);
  const out = [];
  for (const f of mine) {
    const kids = all.get(f.session);
    if (!kids?.length) continue;
    const to = kids.reduce((a, b) => (b.mtime > a.mtime ? b : a)).session;
    if (to === f.session) continue;
    store.update((d) => { const x = d.hires[f.name]; if (x && x.session === f.session) x.session = to; });
    if (f.terminal) sys.exec("hc", ["label", f.terminal, `hire.session=${to}`]);
    out.push(`${f.name}: Claude Code copied its session ${f.session.slice(0, 8)} to another account; it follows the copy ${to.slice(0, 8)}`);
  }
  return out;
}
