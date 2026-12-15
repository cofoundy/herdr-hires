// #48: an awake hire's card never stays beside its terminal (it squeezed it to 10 columns), and its room is awake.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeHerdr } from "./fake-herdr.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-card-awake-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
fs.mkdirSync(path.join(process.env.HERDR_APP_HOME, "mods", "spacebar"), { recursive: true });
const A = await import("../cli/actions.mjs");
const store = await import("../cli/store.mjs");
const { repair } = await import("../cli/repair.mjs");
const { scene } = await import("../cli/scene.mjs");

const get = (n) => store.load().hires[n];

/** scout asleep with its card pane beside where its terminal was. */
function asleep(h) {
  const f = A.create(h.sys, { name: "scout", dir: root });
  process.env.HIRE_NAME = "scout"; process.env.HC_TERMINAL_ID = f.terminal;
  A.sleepRequest(h.sys, {});
  delete process.env.HIRE_NAME; delete process.env.HC_TERMINAL_ID;
  Object.assign(h.terminals[f.terminal], { status: "idle", turn: 1 });
  for (let i = 0; i < 4 && get("scout").state !== "asleep"; i++) A.tick(h.sys); // idle twice → asleep
  const card = get("scout").card;
  assert.ok(card?.pane && h.panes[card.pane].mod === "hire-card", "asleep with its card");
  return card;
}

/** The fake Herdr, with `pane.close` refusing the first `fails` times (the close that didn't take). */
function herdr(fails) {
  const h = fakeHerdr();
  const exec = h.sys.exec;
  h.sys.exec = (cmd, args, o) => {
    if (cmd === "herdr-app" && args[0] === "do" && args[1] === "pane.close" && fails > 0) {
      fails--;
      h.calls.push([cmd, ...args]);
      return { code: 1, stdout: "", stderr: "busy" };
    }
    return exec(cmd, args, o);
  };
  return h;
}

test("a card whose close didn't take on wake stays on record, and repair closes it once the hire is awake", () => {
  const h = herdr(1);
  const card = asleep(h);
  A.tell(h.sys, "scout", "ping", { from: "ana" });
  const waking = get("scout");
  assert.equal(waking.state, "waking");
  assert.ok(h.panes[card.pane], "the close didn't take: the card is still beside the terminal");
  assert.equal(waking.card?.pane, card.pane, "so the store still knows it");
  Object.assign(h.terminals[waking.terminal], { status: "idle" });
  A.tick(h.sys);
  assert.equal(get("scout").state, "awake");
  const lines = repair(h.sys);
  assert.equal(h.panes[card.pane], undefined, "repair closed the card pane");
  assert.equal(get("scout").card, null);
  assert.ok(lines.some((l) => /closed its card beside its terminal/.test(l)));
  assert.ok(h.terminals[waking.terminal], "its terminal is untouched");
  assert.deepEqual(repair(h.sys), [], "in order: nothing more to do");
  A.forget(h.sys, "scout");
});

test("a close that keeps failing is reported once, and the card stays on record for the next pass", () => {
  const h = herdr(3);
  const card = asleep(h);
  A.tell(h.sys, "scout", "ping", { from: "ana" });
  Object.assign(h.terminals[get("scout").terminal], { status: "idle" });
  A.tick(h.sys);
  assert.ok(repair(h.sys).some((l) => /couldn't close its card/.test(l)));
  assert.deepEqual(repair(h.sys), [], "the same error isn't repeated");
  assert.equal(get("scout").card?.pane, card.pane);
  repair(h.sys);
  assert.equal(h.panes[card.pane], undefined, "it closes once Herdr lets it");
  assert.equal(get("scout").card, null);
  A.forget(h.sys, "scout");
});

test("a wake whose close takes leaves no card on record (as before)", () => {
  const h = herdr(0);
  const card = asleep(h);
  A.tell(h.sys, "scout", "ping", { from: "ana" });
  assert.equal(h.panes[card.pane], undefined);
  assert.equal(get("scout").card, null);
  Object.assign(h.terminals[get("scout").terminal], { status: "idle" });
  A.tick(h.sys);
  assert.equal(get("scout").state, "awake");
  A.forget(h.sys, "scout");
});

test("the card's room is lit with the awake face when the hire is awake, and at night asleep", () => {
  const h = fakeHerdr();
  asleep(h);
  const read = () => fs.readFileSync(path.join(process.env.HERDR_APP_HOME, A.scenes("scout").rel), "utf8");
  assert.equal(read(), scene("scout", { night: true }).svg, "asleep: the night room");
  store.update((d) => { d.hires.scout.state = "awake"; });
  assert.equal(read(), scene("scout", { night: false }).svg, "awake: the lit room, its face awake");
  assert.notEqual(scene("scout", { night: false }).svg, scene("scout", { night: true }).svg);
  assert.ok(A.cardAwake({ state: "awake" }) && A.cardAwake({ state: "waking", external: true }));
  assert.ok(!A.cardAwake({ state: "asleep" }) && !A.cardAwake({ state: "waking" }) && !A.cardAwake({ state: "asleep", external: true }));
  A.forget(h.sys, "scout");
});
