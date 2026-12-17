// A hire whose Claude ended keeps its place: Herdr removes a space left empty, so a stopped hire whose terminal is
// gone gets its card there («Stopped · Enter resumes it»), in a space made again if its own already went.
// Reported 2026-12-17 (a hire stopped on 8 Dec had no space left on the Mac: «ningún agente que exista se queda sin panel»).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeHerdr } from "./fake-herdr.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-stopped-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
fs.mkdirSync(path.join(process.env.HERDR_APP_HOME, "mods", "spacebar"), { recursive: true });
const A = await import("../cli/actions.mjs");
const P = await import("../cli/plug.mjs");
const store = await import("../cli/store.mjs");
const { repair } = await import("../cli/repair.mjs");

const get = (n) => store.load().hires[n];
const later = (s) => new Date(Date.now() + s * 1000);

test("its pane closed, a hire stops and its card makes its space again, once; Enter there resumes it", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "protolab", dir: root });
  const before = h.spaces[f.space].name;
  h.closePane(f.terminal);
  assert.equal(h.spaces[f.space], undefined, "Herdr took the empty space away");
  const lines = A.tick(h.sys, later(120));
  const g = get("protolab");
  assert.equal(g.state, "stopped", "stopped, not asleep: its Claude ended on its own");
  assert.ok(g.card?.pane && h.panes[g.card.pane].mod === "hire-card", "its card is open");
  assert.equal(h.panes[g.card.pane].props.name, "protolab");
  const sp = h.spaces[g.space];
  assert.ok(sp, "its space exists again");
  assert.equal(sp.name, before);
  assert.deepEqual(Object.values(h.panes).filter((p) => p.space === g.space).map((p) => p.pane), [g.card.pane],
    "the card is all there is: the shell space.new starts with went");
  assert.ok(lines.some((l) => /protolab: stopped; its card keeps its place .*made again/.test(l)), lines.join("\n"));
  const n = Object.keys(h.spaces).length;
  A.tick(h.sys, later(130)); A.tick(h.sys, later(300));
  assert.equal(Object.keys(h.spaces).length, n, "a card in place is left alone");
  const r = A.wake(h.sys, "protolab");
  assert.ok(r);
  const w = get("protolab");
  assert.equal(w.state, "waking");
  assert.equal(h.panes[g.card.pane], undefined, "waking, its card goes");
  assert.equal(h.panes[Object.keys(h.panes).find((p) => h.panes[p].terminal === w.terminal)].tab, g.card.tab, "it wakes in its card's tab");
  A.forget(h.sys, "protolab");
});

test("a stopped hire whose space still has other tabs gets its card in that space, no new space", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "shared", dir: root });
  h.spaces[f.space].tabs.other = { id: "other", name: "other" };
  h.panes.pOther = { pane: "pOther", terminal: "tOther", space: f.space, tab: "other" };
  h.closePane(f.terminal);
  const n = Object.keys(h.spaces).length;
  A.tick(h.sys, later(120));
  const g = get("shared");
  assert.equal(g.space, f.space);
  assert.equal(Object.keys(h.spaces).length, n);
  assert.ok(h.spaces[f.space].tabs[g.card.tab]);
  A.forget(h.sys, "shared");
});

test("adopted from a terminal whose Claude left a shell, a session is stopped and repair puts its card beside it", () => {
  const h = fakeHerdr();
  const f = A.create(h.sys, { name: "base", dir: root });
  A.forget(h.sys, "base");
  Object.assign(h.terminals[f.terminal], { agent: null, status: null, foreground: { argv: ["-zsh"] } });
  P.adoptSession(h.sys, { name: "orphan", session: f.session, dir: root, terminal: f.terminal });
  assert.equal(get("orphan").state, "stopped");
  repair(h.sys);
  const g = get("orphan");
  assert.equal(g.state, "asleep");
  assert.equal(h.panes[g.card.pane].mod, "hire-card");
  assert.equal(h.terminals[f.terminal], undefined, "the bare shell goes");
  A.forget(h.sys, "orphan");
});
