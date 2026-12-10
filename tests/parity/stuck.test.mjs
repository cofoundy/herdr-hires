// toolkit#375 fila 10 — stuck: a message that hasn't reached its hire in STUCK_S (180 s) shows in `hire ls --json` as
// `stuck` with the reason, notifies the person once, reminds every 2 h while it stays stuck, and clears when the message
// arrives. Reproduces cofoundy-toolkit sesiones.py avisar_atasco, recordar_atascos, por_que_atascada, notify and their
// tests in test_sesiones.py (test_atasco_dice_que_es_lo_que_no_llega, test_atasco_abierto_vuelve_a_avisar_cada_2_h_con_el_total,
// test_atasco_sale_en_needs_you_sin_pin_ni_aviso_propio, test_atasco_con_dialogo_abierto_le_dice_que_conteste).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { attentionHerdr, PROMPT } from "./attention-fake.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-stuck-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
process.env.HIRES_NO_DAEMON = "1";
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const att = await import("../../cli/attention.mjs");
const S = await import("../../cli/service.mjs");
const LIMIT = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "limit-weekly.txt"), "utf8");

const get = (n) => store.load().hires[n];
const at = (s) => new Date(Date.now() + s * 1000);
function fresh(name) {
  for (const n of Object.keys(store.load().hires)) store.update((d) => { delete d.hires[n]; });
  store.update((d) => { delete d.attention; });
  const h = attentionHerdr();
  const f = A.create(h.sys, { name, dir: root });
  h.claude(f.terminal, { status: { state: "working", app: "claude-code" }, turn: 1 });
  return { h, f };
}

test("toolkit#375 fila 10: a message a busy hire hasn't taken in 3 min is stuck: ls --json says why, one notification", () => {
  const { h, f } = fresh("busy");
  assert.equal(A.tell(h.sys, "busy", "the build broke", { from: "ci" }).did, "queued");
  assert.deepEqual(att.tick(h.sys, at(60), { force: true }), [], "not yet");
  assert.equal(get("busy").stuck, undefined);
  const log = att.tick(h.sys, at(181), { force: true });
  const s = get("busy").stuck;
  assert.equal(s.n, 1);
  assert.match(s.reason, /working on something else/);
  assert.ok(log.some((l) => /busy: stuck, 1 message not delivered/.test(l)));
  assert.equal(h.notes.length, 1);
  assert.match(h.notes[0], /^❓ busy · 1 message not delivered: it is working/);
  assert.equal(h.osc.length, 0, "no mark over a Claude that is working");
  // the `hire ls --json` contract: the hire record carries it
  const ls = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "hire.mjs"), "ls", "--json"], { encoding: "utf8", env: process.env });
  assert.equal(JSON.parse(ls.stdout).hires.find((x) => x.name === "busy").stuck.reason, s.reason);

  att.tick(h.sys, at(600), { force: true });
  assert.equal(h.notes.length, 1, "once, not every pass");
  A.tell(h.sys, "busy", "and the tests too", { from: "ci" });
  att.tick(h.sys, at(7400), { force: true });
  assert.equal(h.notes.length, 2, "reminded after 2 h, with the total");
  assert.match(h.notes[1], /2 messages not delivered/);

  h.claude(f.terminal, { status: "idle", turn: 2 }); // its turn ended: the daemon delivers
  A.reach(h.sys, "busy");
  const log2 = att.tick(h.sys, at(7420), { force: true });
  assert.equal(get("busy").stuck, null);
  assert.ok(log2.some((l) => /not stuck any more/.test(l)));
});

test("toolkit#375 fila 10: a quiet hire whose message didn't go in shows in «Needs you» with ❓ first in its tab; both go when it arrives", () => {
  const { h, f } = fresh("quiet");
  h.claude(f.terminal, { status: "idle" });
  const send = h.sys.exec;
  let refuse = true;
  h.sys.exec = (cmd, args, o) => (cmd === "hc" && args[0] === "send" && args[1] !== "--force" && refuse ? { code: 1, stdout: "", stderr: "core busy" } : send(cmd, args, o));
  A.tell(h.sys, "quiet", "ping", { from: "ana" }); // tried, hc refused: it stays waiting
  assert.equal(store.waiting("quiet").length, 1);
  att.tick(h.sys, at(200), { force: true });
  assert.deepEqual(h.osc.at(-1).slice(0, 2), [f.terminal, "blocked"]);
  assert.match(h.osc.at(-1)[2], /^❓ 1 message not delivered: its tab has been busy/);
  assert.equal(h.tabOf(f.terminal).name, "❓ quiet · 1 not delivered");
  refuse = false;
  assert.equal(A.reach(h.sys, "quiet").did, "delivered", "the mark steps aside for the message");
  att.tick(h.sys, at(220), { force: true });
  assert.equal(get("quiet").stuck, null);
  assert.equal(h.tabOf(f.terminal).name, "quiet");
});

test("toolkit#375 fila 10: the reason says what holds it — an open dialog, the usage limit, no tab (por_que_atascada)", () => {
  const { h, f } = fresh("why");
  h.claude(f.terminal, { status: { state: "blocked", app: "claude-code", msg: "input needed" } });
  h.screens[f.terminal] = "Do you want to proceed?\n❯ 1. Yes\n  2. No\n\nEsc to cancel\n";
  assert.match(att.stuckReason(h.sys, get("why")), /a question is open in its tab: answer it/);
  h.screens[f.terminal] = LIMIT;
  assert.match(att.stuckReason(h.sys, get("why")), /usage limit \(resets Dec 3 at 11am\): it resumes by itself/);
  h.screens[f.terminal] = PROMPT;
  h.claude(f.terminal, { agent: "zsh", status: null, reported: false, turn: 0, title: "◐ thinking" });
  assert.match(att.stuckReason(h.sys, get("why")), /busy all this time: look whether it hung/, "a mute one that never reports");
  assert.match(att.stuckReason(h.sys, { name: "x", state: "asleep" }), /can't find its tab/);
  assert.match(att.stuckReason(h.sys, { name: "x", state: "waking" }), /waking up for minutes/);
  // a hire with a real dialog: stuck, notified, never marked over the dialog
  h.claude(f.terminal, { agent: "claude-code", status: { state: "blocked", app: "claude-code", msg: "input needed" }, turn: 4 });
  h.screens[f.terminal] = "Do you want to proceed?\n❯ 1. Yes\n";
  A.tell(h.sys, "why", "hello", { from: "ana" });
  att.tick(h.sys, at(200), { force: true });
  assert.match(get("why").stuck.reason, /question is open/);
  assert.equal(h.osc.length, 0);
  assert.equal(h.notes.length, 1);
});

test("toolkit#375 fila 10: stuck_remind_min 0 notifies once and never again", () => {
  const { h } = fresh("once");
  store.saveConfig({ ...store.config(), stuck_remind_min: 0 });
  try {
    A.tell(h.sys, "once", "x", { from: "ana" });
    att.tick(h.sys, at(200), { force: true });
    att.tick(h.sys, at(20000), { force: true });
    assert.equal(h.notes.length, 1);
  } finally { const c = store.config(); delete c.stuck_remind_min; store.saveConfig(c); }
});

test("toolkit#375 fila 10: hire notify shows a system notification on each platform — the one notify of service.mjs (notify, toast_windows)", () => {
  const calls = [];
  const sys = (platform) => ({ platform, exec: (cmd, args) => { calls.push([cmd, ...args]); return { code: 0, stdout: "", stderr: "" }; } });
  assert.ok(S.notify(sys("darwin"), "a \"quoted\"\nline", { title: "hire" }));
  assert.deepEqual(calls.at(-1), ["osascript", "-e", 'display notification "a \\"quoted\\" line" with title "hire"']);
  assert.ok(S.notify(sys("linux"), "hello"));
  assert.deepEqual(calls.at(-1), ["notify-send", "hire", "hello"]);
  assert.ok(S.notify(sys("win32"), "hello"));
  assert.equal(calls.at(-1)[0], "powershell");
  assert.match(Buffer.from(calls.at(-1).at(-1), "base64").toString("utf16le"), /<text>hello<\/text>/);
  assert.equal(S.notify(sys("linux"), "   "), false, "nothing to say");
  store.saveConfig({ ...store.config(), notify_title: "Acme" });
  try { S.notify(sys("linux"), "x"); assert.deepEqual(calls.at(-1), ["notify-send", "Acme", "x"], "notify_title"); }
  finally { const c = store.config(); delete c.notify_title; store.saveConfig(c); }
});

test("toolkit#375: notify_via sends the notice through the box's own command (the person may be at another machine; a server has no screen), and falls back to the system one if it fails", () => {
  const calls = [];
  let viaRc = 0;
  const sys = { platform: "linux", exec: (cmd, args) => { calls.push([cmd, ...args]); return { code: cmd === "relay" ? viaRc : 0, stdout: "", stderr: "" }; } };
  store.saveConfig({ ...store.config(), notify_via: ["relay", "--to", "mac"] });
  try {
    assert.ok(S.notify(sys, "seo · a question\nopen"));
    assert.deepEqual(calls, [["relay", "--to", "mac", "seo · a question open"]], "only the command: no second notice here");
    viaRc = 1;
    assert.ok(S.notify(sys, "again"));
    assert.deepEqual(calls.slice(1), [["relay", "--to", "mac", "again"], ["notify-send", "hire", "again"]]);
  } finally { const c = store.config(); delete c.notify_via; store.saveConfig(c); }
});
