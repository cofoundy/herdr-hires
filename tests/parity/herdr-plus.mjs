// The fake Herdr of tests/fake-herdr.mjs, plus what the delivery tests need to see: labels, a screen and a pid per
// terminal, `hc send --if idle` refusing a busy terminal, the tab on screen, notifications, terminals started by
// someone else (a person, the bus), and Claude Code's session files.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fakeHerdr } from "../fake-herdr.mjs";

/** A fresh state folder for one test file; call before importing the CLI modules. */
export function freshHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-parity-"));
  process.env.HIRES_HOME = path.join(root, "state");
  process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
  process.env.HIRES_CLAUDE_SESSIONS = path.join(root, "claude-sessions");
  process.env.HIRES_NO_DAEMON = "1";
  fs.mkdirSync(path.join(process.env.HERDR_APP_HOME, "mods", "spacebar"), { recursive: true });
  fs.mkdirSync(process.env.HIRES_CLAUDE_SESSIONS, { recursive: true });
  return root;
}

export function herdrPlus() {
  const h = fakeHerdr();
  Object.assign(h, { labels: {}, screens: {}, notes: [], front: null, pids: {}, alive: new Set(), pgrep: null, nextPid: 5000 });
  const inner = h.sys.exec;
  h.sys.exec = (cmd, args, opts) => {
    if (cmd === "hc") {
      const [sub, t] = args;
      if (sub === "label") {
        h.calls.push([cmd, ...args]);
        for (const kv of args.slice(2)) { const [k, ...v] = kv.split("="); (h.labels[t] ??= {})[k] = v.join("="); }
        return { code: 0, stdout: "{}", stderr: "" };
      }
      if (sub === "get" && h.terminals[t]) {
        h.calls.push([cmd, ...args]);
        const x = h.terminals[t];
        const pid = h.pids[t] ??= h.nextPid++;
        return { code: 0, stdout: JSON.stringify({ ...x, labels: h.labels[t] ?? {}, pid, foreground: { ...(x.foreground ?? {}), pid } }), stderr: "" };
      }
      if (sub === "read") {
        h.calls.push([cmd, ...args]);
        return { code: 0, stdout: h.screens[t] ?? "the last screen\n", stderr: "" };
      }
      if (sub === "send") {
        const i = args.indexOf("--if");
        if (i >= 0 && h.terminals[args[1]]?.status !== args[i + 1]) { h.calls.push([cmd, ...args]); return { code: 1, stdout: "", stderr: "not idle" }; }
        if (!h.terminals[args[1]] || h.terminals[args[1]].state !== "live") { h.calls.push([cmd, ...args]); return { code: 1, stdout: "", stderr: "no such terminal" }; }
      }
      if (sub === "run") {
        const r = inner(cmd, args, opts);
        const addr = JSON.parse(r.stdout).address;
        for (let i = 0; i < args.length; i++) if (args[i] === "--label") { const [k, ...v] = args[i + 1].split("="); (h.labels[addr] ??= {})[k] = v.join("="); }
        return r;
      }
    }
    if (cmd === "herdr-app" && args[0] === "ls") {
      const r = inner(cmd, args, opts);
      const d = JSON.parse(r.stdout);
      for (const s of d.spaces) {
        for (const tb of s.tabs) tb.active = tb.id === h.front;
        s.active = s.tabs.some((tb) => tb.active);
      }
      return { ...r, stdout: JSON.stringify(d) };
    }
    if (cmd === "osascript" || cmd === "notify-send") { h.calls.push([cmd, ...args]); h.notes.push(args.join(" ")); return { code: 0, stdout: "", stderr: "" }; }
    if (cmd === "ps") { const pid = Number(args.at(-1)); return h.alive.has(pid) ? { code: 0, stdout: "Thu Dec  4 10:00:00 2026\n", stderr: "" } : { code: 1, stdout: "", stderr: "" }; }
    if (cmd === "pgrep") return h.pgrep ? { code: 0, stdout: `${h.pgrep}\n`, stderr: "" } : { code: 1, stdout: "", stderr: "" };
    if (cmd === "/bin/sh") { const r = spawnSync(cmd, args, { encoding: "utf8", ...(opts?.input != null ? { input: opts.input } : {}) }); return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" }; }
    return inner(cmd, args, opts);
  };
  /** A terminal someone else started (the bus, a person): argv as given, in a space and tab of its own. */
  h.external = (argv, { space = "spX", tab = `tbX${h.n + 1}`, status = "idle", fg } = {}) => {
    const address = `t${++h.n}`, pane = `p${h.n}`;
    h.terminals[address] = { address, state: "live", agent: "claude-code", status, turn: 3, argv, foreground: { argv: fg ?? argv } };
    h.panes[pane] = { pane, terminal: address, space, tab };
    (h.spaces[space] ??= { id: space, name: space, tabs: {} }).tabs[tab] ??= { id: tab, name: tab };
    return address;
  };
  /** Make a terminal mute: Claude in front, no status from hc, as `claude --resume` sometimes runs. */
  h.mute = (t) => Object.assign(h.terminals[t], { agent: "zsh", status: undefined, reported: false, turn: 0, foreground: { argv: ["claude", "--resume", "x"] } });
  /** Claude Code's ~/.claude/sessions/<pid>.json for the Claude running in this terminal. */
  h.sessionFile = (t, sessionId) => {
    const pid = h.pids[t] ??= h.nextPid++;
    fs.writeFileSync(path.join(process.env.HIRES_CLAUDE_SESSIONS, `${pid}.json`), JSON.stringify({ pid, sessionId, startedAt: Date.now() }));
    return pid;
  };
  h.idle = (t, turn) => Object.assign(h.terminals[t], { status: "idle", ...(turn != null ? { turn } : {}) });
  h.resumes = (session) => Object.values(h.terminals).filter((x) => x.state === "live" && x.argv?.includes("--resume") && x.argv.includes(session));
  return h;
}

export const PROMPT_SCREEN = "✻ Worked for 3s\n\n──────────\n❯ \n──────────\n  -- INSERT --\n";

/** Put a hire to sleep the way it does itself: `hire sleep`, its turn ends, two idle passes. */
export function putToSleep(A, store, h, name, opts = {}) {
  const f = store.load().hires[name];
  process.env.HIRE_NAME = name; process.env.HC_TERMINAL_ID = f.terminal;
  try { A.sleepRequest(h.sys, opts); } finally { delete process.env.HIRE_NAME; delete process.env.HC_TERMINAL_ID; }
  h.idle(f.terminal, (h.terminals[f.terminal].turn ?? 0) + 1);
  A.tick(h.sys); A.tick(h.sys);
  return store.load().hires[name];
}
