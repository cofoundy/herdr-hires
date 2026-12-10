// toolkit#375 fila 11 — usage limit: a Claude stopped at the usage-limit screen («You've hit your … limit · resets …») is
// resumed past the reset: the daemon picks «Stop and wait» by its text (never credits or upgrade, which cost money) and
// types a reply. Hires by default; every Claude in Herdr with attend "all". Reproduces cofoundy-toolkit sesiones.py
// pantalla_limite, reset_limite, reanudar_limites (and Herdr.reanudar_limite) and their tests in test_limite.py. The
// fixture is the real screen of 2026-12-01 (hooks/tests/fixtures/pane-limite-semanal.txt), with the person's prompt
// above it replaced by a neutral one.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { attentionHerdr, PROMPT } from "./attention-fake.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-limits-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
process.env.HIRES_NO_DAEMON = "1";
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const att = await import("../../cli/attention.mjs");
const FX = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "limit-weekly.txt"), "utf8");
const PERMISSION = "Bash command\n  rm -rf build\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No, and tell Claude what to do differently\n\nEsc to cancel\n";

const lima = (s) => new Date(`${s}-05:00`); // America/Lima has no DST
const pass = (h, when) => att.tick(h.sys, when, { force: true });
const typed = (h) => [...h.keys.map(([t, k]) => ["keys", t, k]), ...h.forced.map(([t, x]) => ["send", t, x])];
function fresh(name, screen = FX, status = { state: "blocked", app: "claude-code", msg: "input needed" }) {
  for (const n of Object.keys(store.load().hires)) store.update((d) => { delete d.hires[n]; });
  store.update((d) => { delete d.attention; });
  const h = attentionHerdr();
  const f = A.create(h.sys, { name, dir: root });
  h.claude(f.terminal, { status, turn: 3 });
  h.screens[f.terminal] = screen;
  return { h, t: f.terminal };
}

test("toolkit#375 fila 11: the real screen is recognized, «Stop and wait» found by its text (pantalla_limite)", () => {
  assert.deepEqual(att.limitScreen(FX), { when: "Dec 3 at 11am", tz: "America/Lima", option: "1", cursor: true });
  assert.equal(att.limitScreen(PROMPT), null);
  assert.equal(att.limitScreen(PERMISSION), null);
  assert.equal(att.limitScreen("  ⎿  You've hit your weekly limit · resets Dec 3 at 11am (America/Lima)\n" + PROMPT), null, "the line without its menu");
  assert.equal(att.limitScreen(FX + "\n❯ something typed after"), null, "the menu is no longer at the bottom");
  const lower = FX.replace(/Enter to confirm/g, "enter to confirm").replace(/Esc to cancel/g, "esc to cancel");
  assert.ok(lower !== FX, "the fixture has the footer");
  assert.deepEqual(att.limitScreen(lower), { when: "Dec 3 at 11am", tz: "America/Lima", option: "1", cursor: true }, "Claude Code 2.1.34x writes its footer in lowercase");
});

test("toolkit#375 fila 11: before the reset nothing is typed; the reset is remembered", () => {
  const { h, t } = fresh("early");
  pass(h, lima("2026-12-01T07:45:00"));
  assert.deepEqual(typed(h), []);
  assert.equal(store.load().attention.limits[t].reset, "2026-12-03T16:00:00.000Z");
});

test("toolkit#375 fila 11: past the reset it picks 1 and types the reply, once", () => {
  const { h, t } = fresh("late");
  pass(h, lima("2026-12-01T07:45:00"));
  const log = pass(h, lima("2026-12-03T11:01:00"));
  assert.deepEqual(typed(h), [["keys", t, "1"], ["send", t, "continue"]]);
  assert.ok(log.some((l) => /late: usage limit reset \(Dec 3 at 11am \(America\/Lima\)\)/.test(l) && /continue/.test(l)));
  pass(h, lima("2026-12-03T11:05:00")); // back at the prompt: nothing more
  assert.equal(typed(h).length, 2);
});

test("toolkit#375 fila 11: limit_reply sets the words typed (the layer types «continúa»)", () => {
  store.saveConfig({ ...store.config(), limit_reply: "continúa" });
  try {
    const { h, t } = fresh("es");
    pass(h, lima("2026-12-03T12:00:00"));
    assert.deepEqual(h.forced, [[t, "continúa"]]);
  } finally { const c = store.config(); delete c.limit_reply; store.saveConfig(c); }
});

test("toolkit#375 fila 11: if the digit only moves the cursor, Enter confirms on «Stop and wait»", () => {
  const { h, t } = fresh("cursor");
  h.digitConfirms = false;
  pass(h, lima("2026-12-03T12:00:00"));
  assert.deepEqual(typed(h), [["keys", t, "1"], ["keys", t, "enter"], ["send", t, "continue"]]);
});

test("toolkit#375 fila 11: never credits or upgrade, even when the order changes", () => {
  const screen = FX.replace("❯ 1. Stop and wait for limit to reset", "❯ 1. Switch to usage credits").replace("    3. Switch to usage credits", "    3. Stop and wait for limit to reset");
  const { h, t } = fresh("order", screen);
  pass(h, lima("2026-12-03T12:00:00"));
  assert.deepEqual(typed(h)[0], ["keys", t, "3"]);
  assert.ok(!h.keys.some(([, k]) => k === "enter"), "no Enter with the cursor on credits");
});

test("toolkit#375 fila 11: with any other dialog, or just the limit line, nothing is typed", () => {
  for (const screen of [PERMISSION, PROMPT, "  ⎿  You've hit your weekly limit · resets Dec 3 at 11am (America/Lima)\n" + PROMPT]) {
    const { h } = fresh("other", screen);
    pass(h, lima("2026-12-09T12:00:00"));
    assert.deepEqual(typed(h), [], screen.slice(0, 30));
  }
});

test("toolkit#375 fila 11: a Claude that is working isn't even read", () => {
  const { h, t } = fresh("busy", FX, { state: "working", app: "claude-code" });
  pass(h, lima("2026-12-09T12:00:00"));
  assert.deepEqual(typed(h), []);
  assert.ok(!h.calls.some((c) => c[0] === "hc" && c[1] === "read" && c[2] === t));
});

test("toolkit#375 fila 11: if the screen comes back it doesn't insist before 30 min", () => {
  const { h, t } = fresh("again");
  pass(h, lima("2026-12-03T12:00:00"));
  h.screens[t] = FX; // the server hasn't let it go yet
  pass(h, lima("2026-12-03T12:10:00"));
  assert.equal(typed(h).length, 2);
  pass(h, lima("2026-12-03T12:31:00"));
  assert.equal(typed(h).length, 4);
});

test("toolkit#375 fila 11: if the screen doesn't close it types no reply and notifies", () => {
  const { h, t } = fresh("closed", FX.replace("❯ 1.", "  1.").replace("    2. Wait", "  ❯ 2. Wait"));
  h.digitConfirms = false;
  const log = pass(h, lima("2026-12-03T12:00:00"));
  assert.deepEqual(h.keys[0], [t, "1"]);
  assert.equal(h.forced.length, 0);
  assert.ok(!h.keys.some(([, k]) => k === "enter"), "the cursor isn't on «Stop and wait»: never Enter");
  assert.equal(h.notes.length, 1);
  assert.ok(log.some((l) => /still open/.test(l)));
});

test("toolkit#375 fila 11: when the reset passes (reset_limite)", () => {
  const cases = [
    ["Dec 3 at 11am", "America/Lima", lima("2026-12-01T07:42:00"), "2026-12-03T16:00:00.000Z"],
    ["Jan 2 at 3:30pm", "America/Lima", lima("2026-12-30T09:00:00"), "2027-01-02T20:30:00.000Z"],
    ["11am", "America/Lima", lima("2026-12-01T07:42:00"), "2026-12-01T16:00:00.000Z"],
    ["6am", "America/Lima", lima("2026-12-01T07:42:00"), "2026-12-02T11:00:00.000Z"],
    ["12pm", "Europe/London", lima("2026-12-01T07:30:00"), "2026-12-02T12:00:00.000Z"],
    ["9am", "America/New_York", new Date("2026-07-01T12:00:00Z"), "2026-07-01T13:00:00.000Z"], // summer time: 9am EDT is 13:00 UTC, later that same day
  ];
  for (const [when, tz, anchor, want] of cases) assert.equal(att.limitReset(when, tz, anchor)?.toISOString(), want, `${when} ${tz}`);
  assert.equal(att.limitReset("tomorrow-ish", "America/Lima", lima("2026-12-01T00:00:00")), null);
  assert.equal(att.limitReset("Feb 30 at 1am", "America/Lima", lima("2026-12-01T00:00:00")), null);
});

test("toolkit#375 fila 11: an unreadable reset is left alone and said once", () => {
  const { h } = fresh("odd", FX.replace("resets Dec 3 at 11am", "resets soon-ish"));
  const log = pass(h, lima("2026-12-03T12:00:00"));
  assert.deepEqual(typed(h), []);
  assert.ok(log.some((l) => /can't read/.test(l)));
  assert.ok(!pass(h, lima("2026-12-03T12:05:00")).some((l) => /can't read/.test(l)));
});

test("toolkit#375 fila 11: attend \"hires\" leaves another Claude at its limit screen alone; attend \"all\" resumes it", () => {
  const { h } = fresh("solo", PROMPT, "done");
  const other = h.other("tb-y", { status: { state: "blocked", app: "claude-code", msg: "input needed" }, turn: 9 });
  h.screens[other] = FX;
  pass(h, lima("2026-12-03T12:00:00"));
  assert.deepEqual(typed(h), []);
  store.saveConfig({ ...store.config(), attend: "all" });
  try {
    pass(h, lima("2026-12-03T12:01:00"));
    assert.deepEqual(typed(h), [["keys", other, "1"], ["send", other, "continue"]]);
  } finally { store.saveConfig({ ...store.config(), attend: "hires" }); }
});
