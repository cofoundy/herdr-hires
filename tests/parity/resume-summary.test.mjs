// Waking a long session: `claude --resume` asks «Resume from summary (instant, recommended) / Resume full session
// as-is / Don't ask again». Nobody is at a woken tab, so the wake picks the summary once (by its text, never «Don't ask
// again», which changes the person's settings) and delivers when Claude is ready; if the question stays, it is named as
// the reason at once. The fixture is the real screen of 2026-12-08 (contador woken by its WhatsApp group).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { freshHome, herdrPlus, putToSleep } from "./herdr-plus.mjs";

const root = freshHome();
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const W = await import("../../cli/wake.mjs");
const get = (n) => store.load().hires[n];
const FX = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "resume-summary.txt"), "utf8");

/** herdrPlus with `hc keys` recorded; `onKey` decides what the screen shows after each key. */
function withKeys(h, onKey) {
  const inner = h.sys.exec;
  h.keys = [];
  h.sys.exec = (cmd, args, opts) => {
    if (cmd === "hc" && args[0] === "keys") { h.keys.push([args[1], args[2]]); onKey?.(args[1], args[2]); return { code: 0, stdout: "", stderr: "" }; }
    return inner(cmd, args, opts);
  };
  return h;
}

test("the real screen is recognized; option found by its text; anything else is not it", () => {
  assert.deepEqual(W.resumeScreen(FX), { option: "1", cursor: true });
  assert.equal(W.resumeScreen("❯ \n"), null);
  assert.equal(W.resumeScreen(FX + "\n❯ hola"), null, "something after «Enter to confirm»: not the open question");
  const moved = FX.replace("❯ 1. Resume from summary", "  1. Resume from summary").replace("    2. Resume full", "  ❯ 2. Resume full");
  assert.deepEqual(W.resumeScreen(moved), { option: "1", cursor: false });
});

test("the screen of 2026-12-10, its footer in lowercase («enter to confirm · esc to cancel»), is the same question", () => {
  const fx2 = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "resume-summary-2.txt"), "utf8");
  assert.deepEqual(W.resumeScreen(fx2), { option: "1", cursor: true }); // cfo stayed 6 h at this question, unanswered
  assert.equal(W.resumeScreen(fx2 + "\n❯ hola"), null);
});

test("waking into the question: the summary is chosen once, then the message is delivered", () => {
  const h = withKeys(herdrPlus(), (t) => { h.screens[t] = "❯ \n"; h.idle(t, 4); });
  A.create(h.sys, { name: "rs1", dir: root });
  putToSleep(A, store, h, "rs1");
  A.tell(h.sys, "rs1", "1 mensaje nuevo", { from: "wsp" });
  const t = get("rs1").terminal;
  Object.assign(h.terminals[t], { status: "blocked" });
  h.screens[t] = FX;
  const lines = A.tick(h.sys);
  assert.deepEqual(h.keys, [[t, "1"]], "only the summary's number; never «Don't ask again»");
  assert.ok(lines.some((l) => /Resume from summary/.test(l)));
  assert.ok(!h.sent.some(([to]) => to === t), "the message waits for Claude to be ready");
  A.tick(h.sys);
  assert.equal(get("rs1").state, "awake");
  assert.equal(store.waiting("rs1").length, 0);
  A.forget(h.sys, "rs1");
});

test("if the question stays after choosing, it is not typed again and becomes the reason at once", () => {
  const h = withKeys(herdrPlus());
  A.create(h.sys, { name: "rs2", dir: root });
  putToSleep(A, store, h, "rs2");
  A.tell(h.sys, "rs2", "hola", { from: "wsp" });
  const t = get("rs2").terminal;
  Object.assign(h.terminals[t], { status: "blocked" });
  h.screens[t] = FX;
  A.tick(h.sys);
  assert.deepEqual(h.keys, [[t, "1"], [t, "enter"]], "the digit only moved the cursor: Enter on that option");
  A.tick(h.sys);
  assert.equal(h.keys.length, 2, "chosen once per opening");
  assert.equal(get("rs2").opening.problem, W.RESUME_REASON);
  assert.equal(store.waiting("rs2").length, 1);
  A.forget(h.sys, "rs2");
});
