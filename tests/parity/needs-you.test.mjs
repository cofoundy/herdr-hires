// toolkit#375 fila 9 — «needs you»: a turn that ends with something for its person puts the terminal in Herdr's
// «Needs you» (an OSC 7501 `blocked` record whose msg starts with "❓ ") and its tab starts with "❓ ", until the person
// writes. Reproduces cofoundy-toolkit sesiones.py te_toca_sin_espera, fijar_te_toca, mantener_te_toca, soltar,
// turno_de_andre, turno_cerrado, es_mudo, estado_mudo, osc_7501 and their tests in test_sesiones.py
// (test_turno_de_andre_lee_tu_turno_y_preguntas_finales, test_tu_turno_nada_no_se_fija,
// test_254_sesion_sin_espera_con_tu_turno_sale_fijada_y_se_suelta_al_escribirle,
// test_needs_you_un_mudo_se_marca_sigue_mudo_y_se_desmarca_cuando_andre_escribe, test_400_turno_cerrado_lee_la_cola_del_transcript).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { attentionHerdr, transcript, said, wrote } from "./attention-fake.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-needs-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
process.env.HIRES_NO_DAEMON = "1";
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const att = await import("../../cli/attention.mjs");

const get = (n) => store.load().hires[n];
let clock = Date.parse("2026-12-04T15:00:00Z");
const pass = (h) => att.tick(h.sys, new Date((clock += 15_000)), { force: true });
const setAttend = (v) => store.saveConfig({ ...store.config(), attend: v });
function fresh(name) {
  for (const n of Object.keys(store.load().hires)) store.update((d) => { delete d.hires[n]; });
  store.update((d) => { delete d.attention; });
  const h = attentionHerdr();
  const f = A.create(h.sys, { name, dir: root });
  h.claude(f.terminal);
  return { h, f };
}

test("toolkit#375 fila 9: what a last message leaves for its person (turno_de_andre)", () => {
  assert.equal(att.turnForHuman("Built it.\n\nYour turn: approve the deploy to prod"), "approve the deploy to prod");
  assert.equal(att.turnForHuman("**Tu turno:** mandar el correo"), "mandar el correo");
  assert.equal(att.turnForHuman("Draft ready.\n\nShall I send it today or on Monday?"), "Shall I send it today or on Monday?");
  assert.equal(att.turnForHuman("Did you want this? I did it.\n\nThe dev server keeps running."), null, "an old question is not one");
  for (const t of ["Your turn: nothing for now", "Tu turno: nada por ahora", "**Your turn**: none.", "Your turn: n/a"]) assert.equal(att.turnForHuman(t), null, t);
  assert.equal(att.turnForHuman("Your turn: nothingness is a word too"), "nothingness is a word too");
  assert.ok(att.turnForHuman(`Your turn: ${"word ".repeat(80)}`).length <= 240);
});

test("toolkit#375 fila 9: the transcript decides — a person's message answers, injected turns don't; end_turn closes (turno_cerrado)", () => {
  const ask = said("Ready.\n\nYour turn: pick a name");
  assert.equal(att.readRows([ask]).turn, "pick a name");
  assert.equal(att.readRows([ask, wrote("call it atlas")]).turn, null, "the person answered");
  assert.equal(att.readRows([ask, wrote("<task-notification>done</task-notification>")]).turn, "pick a name");
  assert.equal(att.readRows([ask, wrote("📨 ana: ping")]).turn, "pick a name", "a letter from another hire is not its person");
  assert.equal(att.readRows([ask, wrote("[evento externo] x")], { machine: ["[evento externo"] }).turn, "pick a name", "machine_prefixes adds the layer's own");
  assert.equal(att.readRows([ask, { type: "system" }]).closed, true);
  assert.equal(att.readRows([ask, wrote("more")]).closed, false);
  assert.equal(att.readRows([ask, { type: "queue-operation" }]).closed, false);
  assert.equal(att.readRows([said("calling a tool", "tool_use")]).closed, false);
});

test("toolkit#375: a session Claude Code compacted while idle is closed, not «working» behind its background agents", () => {
  // pets, 9 Dec (Claude Code 2.1.337): the boundary, its summary, the re-attached files, then this notice
  const idle = { type: "system", subtype: "informational", level: "notice",
    content: "Compacted while idle, before the prompt cache expired ·\u00a0turn off with \"idleCompaction\": false in settings.json" };
  const compacted = [said("Done."), { type: "system", subtype: "compact_boundary", content: "Conversation compacted" },
    { type: "user", isCompactSummary: true, message: { role: "user", content: "This session is being continued…" } },
    { type: "attachment" }, { type: "attachment" }, idle, { type: "last-prompt" }];
  assert.equal(att.readRows(compacted).closed, true);
  assert.equal(att.readRows([...compacted, wrote("and now this")]).closed, false, "its person wrote after it");
  assert.equal(att.readRows(compacted.filter((r) => r !== idle)).closed, false, "a compaction mid-turn stays open");
});

test("toolkit#375: a turn its person stopped with Esc is closed, not «working» behind its background agents", () => {
  // comercial, 9 Dec (Claude Code 2.1.340): a comms_send dialog closed with Esc, then the recap
  const esc = (t) => ({ type: "user", message: { role: "user", content: [{ type: "text", text: t }] } });
  const tool = { type: "user", message: { role: "user", content: [{ type: "tool_result", content: "No enviado" }] } };
  const stopped = [said("calling a tool", "tool_use"), tool, { type: "attachment" }, { type: "api-request" },
    esc("[Request interrupted by user]"), { type: "system", subtype: "away_summary", content: "Estamos con…" }];
  assert.equal(att.readRows(stopped).closed, true);
  assert.equal(att.readRows([said("calling a tool", "tool_use"), esc("[Request interrupted by user for tool use]\n")]).closed, true);
  assert.equal(att.readRows([...stopped, wrote("now do this")]).closed, false, "its person wrote after it");
  assert.equal(att.readRows([said("calling a tool", "tool_use"), esc("[Request interrupted by user] but go on")]).closed, false,
    "a person's own words are not the marker");
});

test("toolkit#375: the Stop hooks' rows after a finished turn don't open it again", () => {
  // ros-miranda, 11 Dec (Claude Code 2.1.34x): end_turn, the session's metadata rows, its Stop hook's result, the summary
  const hook = (type, hookEvent = "Stop") => ({ type: "attachment", attachment: { type, hookName: hookEvent, hookEvent } });
  const ended = [said("Tu turno: ¿lanzo los agentes?"), { type: "custom-title" }, { type: "bridge-session" },
    { type: "api-request-route" }, hook("hook_success"), { type: "system", subtype: "stop_hook_summary" }];
  assert.equal(att.readRows(ended).closed, true);
  assert.equal(att.readRows([said("Done."), hook("hook_cancelled"), hook("hook_success")]).closed, true);
  assert.equal(att.readRows([...ended, wrote("sí, lánzalos")]).closed, false, "its person wrote after it");
  assert.equal(att.readRows([said("calling a tool", "tool_use"), hook("hook_success", "PostToolUse")]).closed, false,
    "another event's hook is mid-turn");
  assert.equal(att.readRows([said("Done."), hook("hook_success", "SessionStart")]).closed, false, "a SessionStart hook can be a compaction mid-turn");
  assert.equal(att.readRows([said("Done."), hook("hook_blocking_error")]).closed, false, "a Stop hook that blocks: the turn goes on");
});

test("toolkit#375 fila 9: a hire whose turn ends with a question shows in «Needs you», ❓ first in its tab, and lets go when its person writes", () => {
  const { h, f } = fresh("scout");
  transcript(f.session, [said("The build is green.\n\nYour turn: approve the deploy to prod")]);
  h.claude(f.terminal, { status: "done", turn: 3 });
  const log = pass(h);
  assert.deepEqual(h.osc.at(-1).slice(0, 2), [f.terminal, "blocked"]);
  assert.ok(h.osc.at(-1)[2].startsWith("❓ approve the deploy"), "the msg starts with the mark other tools read");
  assert.equal(h.tabOf(f.terminal).name, "❓ scout · approve the deploy to prod");
  assert.equal(get("scout").needsYou, "approve the deploy to prod");
  assert.ok(log.some((l) => /scout: needs you/.test(l) && /Needs you/.test(l)));
  assert.equal(h.notes.length, 0, "marked: Herdr shows it, no notification of ours");

  pass(h); // still waiting: nothing new
  assert.equal(h.osc.length, 1);

  transcript(f.session, [said("Your turn: approve the deploy to prod"), wrote("approved"), said("Deploying.")]);
  h.claude(f.terminal, { status: { state: "working", app: "claude-code" }, turn: 4 }); // Claude replaced the mark
  pass(h);
  assert.equal(get("scout").needsYou, null);
  assert.equal(h.tabOf(f.terminal).name, "scout", "its tab gets its name back");
  assert.equal(h.osc.length, 1, "the mark was already gone: nothing written over a working Claude");
});

test("toolkit#375 fila 9: nothing for its person, a focused tab, or a turn still running: no mark", () => {
  const { h, f } = fresh("quiet");
  transcript(f.session, [said("Merged. Your turn: nothing, it's all done")]);
  h.claude(f.terminal, { status: "done", turn: 2 });
  pass(h);
  assert.equal(h.osc.length, 0);
  transcript(f.session, [said("Your turn: review PR 12")]);
  h.claude(f.terminal, { status: "working" });
  pass(h);
  assert.equal(h.osc.length, 0, "working");
  h.claude(f.terminal, { status: "done" });
  const p = Object.values(h.panes).find((x) => x.terminal === f.terminal);
  h.front = { space: p.space, tab: p.tab };
  pass(h);
  assert.equal(h.osc.length, 0, "its person has it in front of them");
  h.front = null;
  pass(h);
  assert.equal(h.osc.length, 1);
});

test("toolkit#375 fila 9: background subagents keep hc on `working` but a closed turn still needs its person (#400)", () => {
  const { h, f } = fresh("lead");
  transcript(f.session, [said("Two agents are on it.\n\nYour turn: which repo first?"), { type: "system", subtype: "stop_hook_summary" }]);
  h.claude(f.terminal, { status: { state: "working", app: "claude-code" }, turn: 5, records: [{ id: "sub1" }] });
  pass(h);
  assert.equal(get("lead").needsYou, "which repo first?");
});

test("toolkit#375 fila 9: a mark that got lost while its person hasn't written comes back; the mark steps aside to deliver a message", () => {
  const { h, f } = fresh("keeper");
  transcript(f.session, [said("Your turn: send me the API key")]);
  h.claude(f.terminal, { status: "done", turn: 7 });
  pass(h);
  h.claude(f.terminal, { status: { state: "idle", app: "claude-code" } }); // Claude re-reported idle: same turn
  const log = pass(h);
  assert.equal(h.osc.at(-1)[1], "blocked");
  assert.ok(log.some((l) => /marked again/.test(l)));

  const r = A.tell(h.sys, "keeper", "here it is", { from: "ana" });
  assert.equal(r.did, "delivered", "hc refuses a blocked terminal: the mark stepped aside first");
  assert.equal(h.osc.at(-1)[1], "done");
  assert.ok(h.sent.some(([t, text]) => t === f.terminal && /here it is/.test(text)));
});

test("toolkit#375 fila 9: a mute Claude (hc never saw it) is marked, stays mute, and is cleared when its person writes (es_mudo, estado_mudo)", () => {
  const { h, f } = fresh("mute");
  const file = transcript(f.session, [said("Done.\n\nYour turn: add Melissa to the group")]);
  h.claude(f.terminal, { agent: "zsh", status: null, reported: false, turn: 0, title: "✳ Group admin" });
  pass(h);
  assert.deepEqual(h.osc.at(-1).slice(0, 2), [f.terminal, "blocked"]);
  assert.ok(att.isMute(h.terminals[f.terminal]), "marked, it is still mute (turn 0)");
  pass(h);
  assert.equal(h.osc.length, 1);
  transcript(f.session, [said("Your turn: add Melissa to the group"), wrote("added"), said("Great, writing to the group.")]);
  fs.utimesSync(file, new Date(), new Date(Date.now() + 60_000));
  pass(h);
  assert.deepEqual(h.osc.at(-1).slice(0, 2), [f.terminal, "clear"], "a mute one goes back to no status, not to done");
  assert.equal(get("mute").needsYou, null);
  assert.equal(att.muteState({ title: "◐ working" }, "❯ "), "working");
  assert.equal(att.muteState({ title: "✳ x" }, null), "working", "no screen: assume working");
  assert.equal(att.muteState({ title: "✳ x" }, "Do you want to proceed?\n❯ 1. Yes"), "blocked");
});

test("toolkit#375 fila 9: attend \"hires\" (default) leaves other Claudes alone; attend \"all\" marks them and gives their tab name back", () => {
  const { h } = fresh("solo");
  const other = h.other("tb-x", { status: "done", turn: 2, argv: ["claude", "--resume", "sess-other"] });
  h.terminals[other].foreground.argv = ["claude", "--resume", "sess-other"];
  h.tabOf(other).name = "api work";
  transcript("sess-other", [said("Tests pass.\n\nShould I open the PR now?")]);
  pass(h);
  assert.equal(h.osc.filter(([t]) => t === other).length, 0);
  setAttend("all");
  try {
    pass(h);
    assert.deepEqual(h.osc.at(-1).slice(0, 2), [other, "blocked"]);
    assert.equal(h.tabOf(other).name, "❓ api work · Should I open the PR now?");
    h.claude(other, { status: { state: "working", app: "claude-code" }, turn: 3 });
    pass(h);
    assert.equal(h.tabOf(other).name, "api work");
  } finally { setAttend("hires"); }
});

test("toolkit#375 fila 9: without a tty to write the mark, the person gets a system notification instead", () => {
  const { h, f } = fresh("notty");
  transcript(f.session, [said("Your turn: unlock the vault")]);
  h.claude(f.terminal, { status: "done", turn: 1 });
  h.terminals[f.terminal].foreground.pid = undefined;
  pass(h);
  assert.equal(h.osc.length, 0);
  assert.equal(h.notes.length, 1);
  assert.match(h.notes[0], /^❓ notty · unlock the vault/);
  assert.equal(store.load().attention.needs[f.terminal].marked, false);
});

test("toolkit#375 fila 9: the OSC 7501 record has the fields Claude Code writes (osc_7501)", () => {
  const rec = att.osc7501("blocked", "❓ hi").toString();
  assert.match(rec, /^\x1b\]7501;state=blocked:app=claude-code:kind=question:msg=/);
  assert.equal(Buffer.from(rec.split("msg=")[1].slice(0, -1), "base64").toString(), "❓ hi");
  assert.equal(att.osc7501("clear").toString(), "\x1b]7501;state=clear\x07");
  assert.ok(att.isOurs({ state: "blocked", msg: "❓ x" }) && !att.isOurs({ state: "blocked", msg: "input needed" }));
});

test("toolkit#375 fila 9: attend \"all\" never looks after another box's terminal (arch/…): that box's own engine does", () => {
  const { h } = fresh("solo2");
  const local = h.other("tb-r", { status: "done", turn: 2, argv: ["claude", "--resume", "sess-remote"] });
  const remote = `arch/${local}`;
  h.terminals[remote] = { ...h.terminals[local], address: remote };
  delete h.terminals[local];
  transcript("sess-remote", [said("Should I deploy?")]);
  setAttend("all");
  try {
    pass(h);
    assert.equal(h.osc.filter(([t]) => t === remote || t === local).length, 0);
    assert.equal(store.load().attention?.needs?.[remote], undefined);
  } finally { setAttend("hires"); }
});

test("toolkit#375 fila 24: hire wake --json says the terminal, for go and myturn to focus it", async () => {
  const { spawnSync } = await import("node:child_process");
  const { fileURLToPath } = await import("node:url");
  const cli = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "hire.mjs");
  const r = spawnSync(process.execPath, [cli, "wake", "nobody-here", "--json"], { encoding: "utf8", env: { ...process.env, HIRES_NO_DAEMON: "1" } });
  assert.notEqual(r.status, 0); // nobody by that name: an error, never a fake terminal
});

test("toolkit#375 fila 9: a message reaches a hire whose turn closed while background work keeps hc on `working`", () => {
  const { h, f } = fresh("vet");
  transcript(f.session, [said("Fixed the district."), { type: "system", subtype: "stop_hook_summary" }]);
  h.claude(f.terminal, { status: { state: "working", app: "claude-code" }, turn: 9, records: [{ id: "old-sub" }] });
  const r = A.tell(h.sys, "vet", "the client wrote", { from: "ana" });
  assert.equal(r.did, "delivered", "pets, 8 Dec: day-old background agents held a client message");
  assert.ok(h.sent.some(([t, text]) => t === f.terminal && /the client wrote/.test(text)));
});

test("toolkit#375 fila 9: a turn still open waits, background work or not", () => {
  const { h, f } = fresh("busy");
  transcript(f.session, [said("Working on it…", "tool_use")]);
  h.claude(f.terminal, { status: { state: "working", app: "claude-code" }, turn: 3, records: [{ id: "sub" }] });
  const r = A.tell(h.sys, "busy", "later", { from: "ana" });
  assert.equal(r.did, "queued");
  assert.ok(!h.sent.some(([t, text]) => t === f.terminal && /later/.test(text)));
});

test("toolkit#375, 10 Dec: hc's records are an object keyed by id; a closed turn behind them is done, not working", () => {
  const g = { status: { state: "working", app: "claude-code" }, turn: 59, records: { tA: { state: "working" }, tB: { state: "working" } } };
  assert.equal(att.stateOf(g, () => null, () => ({ closed: true, mtime: 1 })).state, "done");
  assert.equal(att.stateOf(g, () => null, () => ({ closed: false, mtime: 1 })).state, "working");
  assert.equal(att.stateOf({ ...g, records: {} }, () => null, () => ({ closed: true, mtime: 1 })).state, "working", "no background: its own turn");
});
