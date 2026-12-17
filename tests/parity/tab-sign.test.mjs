// toolkit#375 fila 8 · The tab's sign: a sleeping hire's tab says it sleeps and when it wakes next
// ("💤 scout · wakes today 21:00"); the format is config (template and language; Cofoundy's layer shows
// «PM · 💤 · despierta hoy 21:00»); the "❓ " at the start of a name is never touched; waking gives the tab its own
// name back. Reproduces cofoundy-toolkit sesiones.py nombre_despierta, plan_en_letrero, _sin_letrero.
import test from "node:test";
import assert from "node:assert/strict";
import { freshHome, herdrPlus, putToSleep } from "./herdr-plus.mjs";

const root = freshHome();
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const SG = await import("../../cli/sign.mjs");
const get = (n) => store.load().hires[n];
const tabOf = (h, f) => Object.values(h.spaces).flatMap((s) => Object.values(s.tabs)).find((t) => t.id === f.tab)?.name;

test("asleep with an alarm: 💤 <name> · wakes <when>; without one: 💤 <name>", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "sg1", dir: root });
  const at = new Date(Date.now() + 5 * 60e3);
  const f = putToSleep(A, store, h, "sg1", { until: at.toISOString() });
  assert.match(SG.whenText(at), /^(today|tomorrow) \d\d:\d\d$/);
  assert.equal(tabOf(h, f), `💤 sg1 · wakes ${SG.whenText(at)}`);
  A.create(h.sys, { name: "sg2", dir: root });
  assert.equal(tabOf(h, putToSleep(A, store, h, "sg2")), "💤 sg2");
  A.forget(h.sys, "sg1"); A.forget(h.sys, "sg2");
});

test("Spanish, the layer's format: the tab's own name first and «despierta …»", () => {
  const now = new Date("2026-12-04T19:00:00");
  const cfg = { lang: "es" };
  assert.equal(SG.signFor({ name: "x", alarms: [{ at: "2026-12-04T21:00:00" }] }, { cfg, now, current: "PM" }), "PM · 💤 · despierta hoy 21:00");
  assert.equal(SG.signFor({ name: "x", alarms: [{ at: "2026-12-05T07:00:00" }] }, { cfg, now, current: "PM" }), "PM · 💤 · despierta sáb 07:00");
  assert.equal(SG.signFor({ name: "x", alarms: [{ at: "2026-12-20T09:30:00" }] }, { cfg, now, current: "PM" }), "PM · 💤 · despierta dom 20-12 09:30");
  assert.equal(SG.signFor({ name: "x", alarms: [] }, { cfg, now, current: "PM · 💤 · despierta hoy 18:00" }), "PM · 💤", "an old sign is not kept as the name");
  assert.equal(SG.signFor({ name: "x", alarms: [] }, { cfg: { template: "zz {name}{wakes}" }, now }), "zz x");
  // a tab the app calls by its number has no name of its own: the hire's goes on its sign (17-dic, «1 · 💤» on a Mac)
  assert.equal(SG.signFor({ name: "pm", alarms: [] }, { cfg, now, current: "1" }), "pm · 💤");
  assert.equal(SG.signFor({ name: "pm", alarms: [] }, { cfg, now, current: "❓ 3 · 💤" }), "❓ pm · 💤");
  assert.equal(SG.awakeName({ name: "pm" }, "12"), "pm");
});

test("the ❓ mark at the start is kept through sleep and wake", () => {
  const h = herdrPlus();
  store.saveConfig({ sign: { lang: "es" } });
  const f0 = A.create(h.sys, { name: "ask", dir: root });
  h.spaces[f0.space].tabs[f0.tab].name = "❓ Cliente";
  const f = putToSleep(A, store, h, "ask");
  assert.equal(tabOf(h, f), "❓ Cliente · 💤");
  A.tell(h.sys, "ask", "hi", { from: "x" });
  assert.equal(tabOf(h, get("ask")), "❓ Cliente", "awake: its own name back, the mark untouched");
  store.saveConfig({});
  A.forget(h.sys, "ask");
});

test("the sign follows its alarms while it sleeps", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "sg3", dir: root });
  const f = putToSleep(A, store, h, "sg3");
  assert.equal(tabOf(h, f), "💤 sg3");
  const at = new Date(Date.now() + 7 * 60e3);
  A.alarm("sg3", at.toISOString(), "later");
  A.tick(h.sys);
  assert.equal(tabOf(h, f), `💤 sg3 · wakes ${SG.whenText(at)}`);
  A.forget(h.sys, "sg3");
});

test("baseName and awakeName", () => {
  assert.equal(SG.baseName("💤 scout · wakes today 21:00"), "");
  assert.equal(SG.baseName("❓ PM · 💤 · despierta hoy 21:00"), "PM");
  assert.equal(SG.awakeName({ name: "scout" }, "💤 scout · wakes today 21:00"), "scout");
  assert.equal(SG.awakeName({ name: "scout" }, "❓ PM · 💤"), "❓ PM");
});
