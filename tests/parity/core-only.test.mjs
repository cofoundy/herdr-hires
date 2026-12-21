// toolkit#375 · A box with Herdr's core and no app (a server whose terminals show in another machine's app): `hire
// setup` installs the command without mods, and a hire sleeps with its terminal closed (no card to leave) and wakes by
// its session. Before 0.4.13 setup refused, and a sleep there marked it asleep with its Claude still running.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { freshHome, herdrPlus } from "./herdr-plus.mjs";

const root = freshHome();
fs.rmSync(process.env.HERDR_APP_HOME, { recursive: true, force: true });
process.env.HOME = path.join(root, "home"); // the command goes to ~/.local/bin: a test never writes the real one
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const get = (n) => store.load().hires[n];

function coreBox({ appAnswers = false } = {}) {
  const h = herdrPlus();
  const inner = h.sys.exec;
  h.sys.exec = (cmd, args, opts) => (cmd === "herdr-app" && !appAnswers ? { code: 127, stdout: "", stderr: "spawnSync herdr-app ENOENT" } : inner(cmd, args, opts));
  return h;
}

function ask(h, name, opts) {
  const f = get(name);
  process.env.HIRE_NAME = name; process.env.HC_TERMINAL_ID = f.terminal;
  try { return A.sleepRequest(h.sys, opts); } finally { delete process.env.HIRE_NAME; delete process.env.HC_TERMINAL_ID; }
}

test("setup on a core-only box installs the command and records itself in the store, without making an app folder", () => {
  const h = coreBox();
  assert.equal(A.coreOnly(), true);
  assert.equal(A.setup(h.sys, { quiet: true }), true);
  assert.ok(fs.existsSync(path.join(process.env.HOME, ".local", "bin", "hire")));
  assert.equal(A.installedVersion().version, A.version());
  assert.equal(A.installedVersion().coreOnly, true);
  assert.equal(A.setupIntact(), true);
  assert.equal(fs.existsSync(process.env.HERDR_APP_HOME), false, "no app folder: it would make the box look like it has the app");
});

test("a hire there sleeps with its terminal closed (no card to leave) and wakes by its session", () => {
  const h = coreBox();
  const f = A.create(h.sys, { name: "seo", dir: root });
  ask(h, "seo", { now: true });
  h.idle(f.terminal, 1);
  A.tick(h.sys);
  const s = get("seo");
  assert.equal(s.state, "asleep");
  assert.equal(s.terminal, null);
  assert.equal(h.terminals[f.terminal], undefined, "its Claude does not keep running");
  assert.equal(fs.readFileSync(path.join(process.env.HIRES_HOME, "screens", "seo.txt"), "utf8"), "the last screen\n");
  assert.equal(fs.existsSync(process.env.HERDR_APP_HOME), false);

  const r = A.tell(h.sys, "seo", "hola", { from: "ana" });
  assert.equal(r.did, "woke");
  const w = get("seo");
  assert.ok(h.terminals[w.terminal].argv.includes("--resume") && h.terminals[w.terminal].argv.includes(f.session));
  A.forget(h.sys, "seo");
});

test("with an app that doesn't answer, it stays awake and keeps its terminal (the next tick tries again)", () => {
  fs.mkdirSync(process.env.HERDR_APP_HOME, { recursive: true });
  try {
    const h = coreBox();
    const f = A.create(h.sys, { name: "pm", dir: root });
    ask(h, "pm", { now: true });
    h.idle(f.terminal, 1);
    A.tick(h.sys);
    assert.equal(get("pm").state, "awake");
    assert.ok(h.terminals[f.terminal], "not killed while the app is down");
    A.forget(h.sys, "pm");
  } finally { fs.rmSync(process.env.HERDR_APP_HOME, { recursive: true, force: true }); }
});

test("on a core-only box its place stays: a card terminal takes its tab while it sleeps, and its Claude takes it back", () => {
  // André, 15-dic: «xq los q estan dormidos desaparecen de mi barra?». The app that shows this box drops an empty space.
  const h = coreBox();
  const f = A.create(h.sys, { name: "exia", dir: root });
  ask(h, "exia", { now: true });
  h.idle(f.terminal, 1);
  A.tick(h.sys);
  const s = get("exia");
  assert.equal(s.state, "asleep");
  const card = s.card?.terminal;
  assert.ok(card && h.terminals[card], "a card terminal keeps its place");
  assert.equal(h.labels[card]["herdr.tab"], f.tab);
  assert.equal(h.labels[card]["hire.card"], "exia");
  assert.equal(h.labels[card]["hire.session"], undefined, "it never passes for the hire's Claude");
  assert.equal(h.terminals[f.terminal], undefined, "its Claude does not keep running");

  A.tell(h.sys, "exia", "hola", { from: "ana" });
  const w = get("exia");
  assert.equal(h.labels[w.terminal]["herdr.tab"], f.tab, "it wakes in the same tab");
  assert.equal(h.terminals[card], undefined, "the card goes");
  assert.equal(w.card, null);
  A.forget(h.sys, "exia");
});

test("a screen draws its card: the box records it, ends its text card, wakes in that tab and keeps it on record until the screen closes it", async () => {
  // André, 17-dic: «xq hq sigue mal con respecto a las cards y los names de los spaces». The app of a machine that
  // shows this box draws the real card (screen.mjs); the box answers `hire dress`.
  const SC = await import("../../cli/screen.mjs");
  const h = coreBox();
  const f = A.create(h.sys, { name: "radar", dir: root });
  ask(h, "radar", { now: true });
  h.idle(f.terminal, 1);
  A.tick(h.sys);
  const text = get("radar").card.terminal;

  const one = SC.boxView(h.sys, { by: "mac" }).hires.find((x) => x.name === "radar");
  assert.equal(one.claimed, true, "the first screen that asks draws it");
  assert.equal(SC.boxView(h.sys, { by: "arch" }).hires.find((x) => x.name === "radar").claimed, false, "a second screen doesn't, for a minute");
  assert.equal(SC.boxView(h.sys, { by: "mac" }).hires.find((x) => x.name === "radar").claimed, true);

  const r = SC.boxDressed(h.sys, "radar", { card: "pc1", tab: f.tab, current: "3" });
  assert.equal(r.sign, "💤 radar");
  assert.deepEqual(get("radar").card, { pane: "pc1", tab: f.tab, screen: true });
  assert.equal(h.terminals[text], undefined, "its text card ends");
  assert.equal(SC.boxView(h.sys, { by: "arch" }).hires.find((x) => x.name === "radar").claimed, false, "drawn: nobody draws it again");

  A.tell(h.sys, "radar", "hola", { from: "ana" });
  const w = get("radar");
  assert.equal(h.labels[w.terminal]["herdr.tab"], f.tab, "it wakes in its card's tab");
  assert.deepEqual(w.card, { pane: "pc1", tab: f.tab, screen: true }, "the card is the screen's to close");
  assert.deepEqual(SC.boxDressed(h.sys, "radar", { card: "pc2", tab: f.tab }), { closeIt: true }, "a card drawn as it woke goes back");

  // it falls asleep again before the screen closed its card: the card is still in its tab, no text card beside it
  h.idle(w.terminal, 1);
  for (let i = 0; i < 4 && get("radar").state !== "awake"; i++) A.tick(h.sys); // ready: awake
  assert.equal(get("radar").state, "awake");
  ask(h, "radar", { now: true });
  h.idle(w.terminal, 2);
  for (let i = 0; i < 4 && get("radar").state !== "asleep"; i++) A.tick(h.sys);
  const again = get("radar");
  assert.equal(again.state, "asleep");
  assert.deepEqual(again.card, { pane: "pc1", tab: f.tab, screen: true });
  assert.equal(Object.entries(h.labels).filter(([t, l]) => l["hire.card"] === "radar" && h.terminals[t]).length, 0, "no text card");

  A.tell(h.sys, "radar", "otra vez", { from: "ana" });
  SC.boxDressed(h.sys, "radar", { closed: "pc1" });
  assert.equal(get("radar").card, null, "closed by the screen: off the record");
  A.forget(h.sys, "radar");
});
