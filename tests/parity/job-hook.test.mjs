// herdr-hires#56 · `/hire <a job>` makes this session the job's hire: the prompt hook says so, the stop hook holds
// the turn until `hire adopt` has bound the session (once: a second stop goes through, never a loop).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freshHome } from "./herdr-plus.mjs";

freshHome();
const JOB = await import("../../cli/job-hook.mjs");
const store = await import("../../cli/store.mjs");
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "hire.mjs");
const REAL = "/herdr-hires:hire help me get the o1 visa for next year\nread all the screenshots of my clipboard history";

test("a job is told apart from a subcommand, typed or expanded", () => {
  assert.match(JOB.jobOf(REAL), /^help me get the o1 visa/);
  assert.equal(JOB.jobOf("/hire ls"), null);
  assert.equal(JOB.jobOf("/herdr-hires:hire new scout --dir ~/x"), null);
  assert.equal(JOB.jobOf("/hire"), null);
  assert.equal(JOB.jobOf("what is a hire?"), null);
  assert.match(JOB.jobOf("<command-name>/herdr-hires:hire</command-name>\n<command-args>watch CI on main</command-args>"), /^watch CI/);
});

test("the real case: told on the prompt, held at the stop, free once adopted", () => {
  const s = "99999999-aaaa-4aaa-8aaa-000000000009";
  const told = JOB.onEvent({ hook_event_name: "UserPromptSubmit", session_id: s, prompt: REAL });
  assert.match(told.hookSpecificOutput.additionalContext, /hire adopt <name>/);
  const held = JOB.onEvent({ hook_event_name: "Stop", session_id: s });
  assert.equal(held.decision, "block");
  store.update((db) => { db.hires["visa-o1"] = { name: "visa-o1", session: s, alarms: [] }; });
  assert.equal(JOB.onEvent({ hook_event_name: "Stop", session_id: s }), null);
  assert.equal(JOB.onEvent({ hook_event_name: "Stop", session_id: s }), null, "the mark is gone");
  assert.equal(JOB.onEvent({ hook_event_name: "UserPromptSubmit", session_id: s, prompt: REAL }), null, "already a hire: silent");
});

test("held once, never a loop; other prompts and sessions are left alone", () => {
  const s = "99999999-bbbb-4bbb-8bbb-000000000010";
  JOB.onEvent({ hook_event_name: "UserPromptSubmit", session_id: s, prompt: "/hire triage the inbox every morning" });
  assert.equal(JOB.onEvent({ hook_event_name: "Stop", session_id: s, stop_hook_active: true }), null);
  assert.equal(JOB.onEvent({ hook_event_name: "Stop", session_id: "someone-else" }), null);
  assert.equal(JOB.onEvent({ hook_event_name: "UserPromptSubmit", session_id: s, prompt: "fix the build" }), null);
});

test("the CLI hook reads the event on stdin and prints JSON (silent when nothing applies)", () => {
  const ev = { hook_event_name: "UserPromptSubmit", session_id: "99999999-cccc-4ccc-8ccc-000000000011", prompt: REAL };
  const r = spawnSync(process.execPath, [CLI, "hook", "job"], { input: JSON.stringify(ev), encoding: "utf8", env: process.env });
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /becomes the hire/);
  const q = spawnSync(process.execPath, [CLI, "hook", "job"], { input: JSON.stringify({ ...ev, prompt: "hola" }), encoding: "utf8", env: process.env });
  assert.equal(q.status, 0); assert.equal(q.stdout, "");
});

test("prose that starts with a command word is still a job; the command is a command", () => {
  store.update((db) => { db.hires.scout = { name: "scout", session: "s-scout", alarms: [] }; });
  assert.equal(JOB.jobOf("/hire tell scout CI is red"), null);
  assert.equal(JOB.jobOf("/hire set scout idle_sleep=10"), null);
  assert.equal(JOB.jobOf("/hire help"), null);
  assert.ok(JOB.jobOf("/hire set up a watcher for the deploys"));
  assert.ok(JOB.jobOf("/hire stop the leads from going cold"));
});
