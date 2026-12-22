// Everything that talks to Herdr (`hc` and `herdr-app`). The `sys` argument lets the tests run the same steps
// against a fake Herdr; in real use it is `realSys`.
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";

export const realSys = {
  exec(cmd, args, opts = {}) {
    const timeout = opts.timeout ?? 15000;
    const r = spawnSync(cmd, args, { encoding: "utf8", timeout, env: opts.env ?? process.env, ...(opts.input != null ? { input: opts.input } : {}) });
    // a command cut by its timeout comes back with status null, its partial output and r.error: say so, or the caller
    // only sees «exit 127» with nothing written (toolkit#375, 10 Dec: 15 before_sleep gates over 60 s read as that)
    const timedOut = r.error?.code === "ETIMEDOUT";
    const why = !r.error ? "" : timedOut ? `${cmd}: timed out after ${timeout / 1000} s` : String(r.error.message);
    return { code: r.status ?? (r.error ? 127 : 1), stdout: r.stdout ?? "", stderr: [r.stderr ?? "", why].filter(Boolean).join("\n"),
      ...(timedOut ? { timedOut } : {}) };
  },
  sleep(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); },
};

/** The environment for typing into a terminal as the engine itself: without HC_TERMINAL_ID, `hc send` wraps the text
 * in `<hc from="<that terminal>">…</hc>`, which a plain hire would get instead of the layer's words, and which Claude
 * Code and the toolkit read as a machine, not a person (measured 2026-12-04: a daemon started from a terminal
 * inherited its id). */
export function asEngine(env = process.env) {
  const { HC_TERMINAL_ID, ...rest } = env;
  return rest;
}

function json(r) {
  if (r.code !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
}

/** Live terminals by address, or null if hc didn't answer. */
export function hcLs(sys) {
  const d = json(sys.exec("hc", ["ls", "--json"]));
  if (!d) return null;
  return Object.fromEntries((d.terminals ?? []).map((t) => [t.address, t]));
}
export const hcGet = (sys, t) => json(sys.exec("hc", ["get", t, "--json"]));
export const appLs = (sys) => json(sys.exec("herdr-app", ["ls"]));
/** This machine has the app but its window is closed (nobody opened it after a restart). Not one that is slow: only the
 * app's own «no Herdr window» says so. */
export const appClosed = (sys) => {
  const r = sys.exec("herdr-app", ["ls"]);
  return r.code !== 0 && /no Herdr window/i.test(r.stderr || r.stdout || "");
};
export const appDo = (sys, cmd, args) => {
  const flat = [];
  for (const [k, v] of Object.entries(args)) if (v !== undefined && v !== null) flat.push(`--${k}`, typeof v === "string" ? v : JSON.stringify(v));
  const r = sys.exec("herdr-app", ["do", cmd, ...flat]);
  return { ok: r.code === 0, data: json(r), err: (r.stderr || r.stdout || "").trim() };
};

/** Where a terminal sits: {space, tab, pane} from `herdr-app ls`, or null. */
export function placeOf(sys, terminal) {
  const d = appLs(sys);
  for (const s of d?.spaces ?? []) {
    if (s.machine) continue;
    for (const t of s.tabs ?? []) {
      for (const tr of t.terminals ?? []) if (tr.terminal === terminal) return { space: s.id, tab: t.id, pane: tr.pane, spaceName: s.name };
    }
  }
  return null;
}

/** The space a tab is in on this machine: `prefer` when that one has it, else the first that does; null if none. */
export function spaceOfTab(sys, tab, prefer = null, app = appLs(sys)) {
  if (!tab) return null;
  const has = (app?.spaces ?? []).filter((s) => !s.machine && (s.tabs ?? []).some((t) => t.id === tab)).map((s) => s.id);
  return has.includes(prefer) ? prefer : has[0] ?? null;
}

export function spaceExists(sys, id) {
  return Boolean((appLs(sys)?.spaces ?? []).find((s) => s.id === id));
}

export const newId = (prefix) => prefix + crypto.randomBytes(16).toString("hex");

export function loginShell() {
  return process.env.SHELL || (os.platform() === "darwin" ? "/bin/zsh" : "/bin/bash");
}

export const ENV_KEY = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The argv that starts (or resumes) a hire's Claude Code in its folder, and leaves a shell when it exits.
 * `env` is set for this start only (`hc run` doesn't pass the caller's environment, so it goes in the argv). A plain
 * hire (adopt --plain) is resumed as itself: no identity prompt, no HIRE_NAME, no `--allowed-tools`, no `--name`. */
export function claudeArgv(f, { resume, prompt, system, env = {} }) {
  const sh = loginShell();
  const vars = Object.entries(env ?? {}).filter(([k]) => ENV_KEY.test(k)).map(([k, v]) => `${k}=${v}`);
  const claude = f.plain ? [
    "claude",
    ...(resume ? ["--resume", f.session] : ["--session-id", f.session]),
    ...(f.flags ?? []),
    ...(prompt ? [prompt] : []),
  ] : [
    "claude",
    "--allowed-tools", "Bash(hire *)", // a hire sleeps, sets alarms and writes to others without a permission prompt
    ...(resume ? ["--resume", f.session] : ["--session-id", f.session]),
    "--name", f.name,
    "--append-system-prompt", system,
    ...(f.flags ?? []),
    ...(prompt ? [prompt] : []),
  ];
  return [sh, "-lic", 'cd -- "$1" 2>/dev/null; shift; "$@"; exec "$0" -li', sh, f.dir, "env", ...(f.plain ? [] : [`HIRE_NAME=${f.name}`]), ...vars, ...claude];
}

/** The name a tab shows now, or null. */
export function tabName(sys, tab) {
  for (const s of appLs(sys)?.spaces ?? []) for (const t of s.tabs ?? []) if (t.id === tab) return t.name ?? "";
  return null;
}

/** The space of this machine with this name (case ignored), or null. */
export function spaceNamed(sys, name, app = appLs(sys)) {
  const want = String(name ?? "").trim().toLowerCase();
  if (!want) return null;
  return (app?.spaces ?? []).find((s) => !s.machine && String(s.name ?? "").trim().toLowerCase() === want) ?? null;
}

/** Is this tab the one on screen (its space and the tab both active)? */
export function tabInFront(sys, tab) {
  return (appLs(sys)?.spaces ?? []).some((s) => s.active && !s.machine && (s.tabs ?? []).some((t) => t.id === tab && t.active));
}

/** A new terminal for the hire in a space and tab (made if Herdr doesn't know them). → address or null */
export function runInTab(sys, f, argv, { space, tab }) {
  const r = sys.exec("hc", ["run", "--bg", "--keep", "--no-parent", "--no-notify", "--json", "--cwd", f.dir,
    "--label", `herdr.space=${space}`, "--label", `herdr.tab=${tab}`, "--label", `hire.name=${f.name}`, "--label", `hire.session=${f.session}`, "--", ...argv]);
  return json(r)?.address ?? null;
}

/** Wait (a little) until the app shows the tab: renaming it before fails. */
export function waitForTab(sys, tab, tries = 20) {
  for (let i = 0; i < tries; i++) {
    const d = appLs(sys);
    if ((d?.spaces ?? []).some((s) => (s.tabs ?? []).some((t) => t.id === tab))) return true;
    sys.sleep(150);
  }
  return false;
}

/** A core-only box has no app to draw a card: a light terminal takes its place in the hire's tab, so the space stays
 * in the app that shows this box (an empty space is dropped). ⏎ in it wakes the hire. Never labeled with the session:
 * it must not pass for the hire's Claude. → its address or null */
export function runCardTerminal(sys, f, hireCmd) {
  if (!f.space || !f.tab) return null;
  const q = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
  const wake = `${hireCmd} wake ${q(f.name)}`;
  const script = `printf '\n  💤 %s duerme.  ⏎ para despertarlo\n' ${q(f.name)}; read _; `
    + `if command -v setsid >/dev/null; then setsid -f ${wake} >/dev/null 2>&1; else nohup ${wake} >/dev/null 2>&1 & fi; sleep 60`;
  const r = sys.exec("hc", ["run", "--bg", "--keep", "--no-parent", "--no-notify", "--json", "--cwd", f.dir,
    "--label", `herdr.space=${f.space}`, "--label", `herdr.tab=${f.tab}`, "--label", `hire.card=${f.name}`, "--", "sh", "-c", script]);
  return json(r)?.address ?? null;
}

/** Close a card's pane. One Herdr no longer has («no pane "p…"») is closed already: asking again would never end. */
export function closePane(sys, pane) {
  const r = appDo(sys, "pane.close", { pane });
  return !r.ok && /\bno (such )?pane\b/i.test(r.err) ? { ...r, ok: true } : r;
}

/** Close a hire's card, whichever kind it is: the app's card pane or a core-only box's card terminal. */
export function closeCard(sys, card) {
  if (card?.pane) appDo(sys, "pane.close", { pane: card.pane });
  if (card?.terminal) killTerminal(sys, card.terminal);
}

export function killTerminal(sys, t) {
  sys.exec("hc", ["kill", t]);
  for (let i = 0; i < 15; i++) {
    if (sys.exec("hc", ["rm", t]).code === 0) return true;
    sys.sleep(200);
  }
  return false;
}
