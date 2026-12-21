// #69 · A machine that has the app, with the app closed (it restarted and nobody opened it; its person looks at its
// spaces from another machine's app). A sleeping hire woke in a new tab and its card stayed for ever in the old one:
// the split beside the card needs the app, and the other machine left the card alone because this one «has an app».
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeHerdr } from "./fake-herdr.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-app-closed-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
fs.mkdirSync(path.join(process.env.HERDR_APP_HOME, "mods", "spacebar"), { recursive: true });
const A = await import("../cli/actions.mjs");
const store = await import("../cli/store.mjs");
const SC = await import("../cli/screen.mjs");
const { repair } = await import("../cli/repair.mjs");

const get = (n) => store.load().hires[n];
const CLOSED = { code: 2, stdout: "", stderr: "herdr-app: no Herdr window at /x/herdr-app.sock: Connection refused (os error 111)" };

/** The fake Herdr; `h.fail(args)` may answer for herdr-app. */
function herdr() {
  const h = fakeHerdr();
  const exec = h.sys.exec;
  h.fail = () => null;
  h.sys.exec = (cmd, args, o) => (cmd === "herdr-app" && h.fail(args)) || exec(cmd, args, o);
  return h;
}

function asleep(h) {
  const f = A.create(h.sys, { name: "scout", dir: root });
  process.env.HIRE_NAME = "scout"; process.env.HC_TERMINAL_ID = f.terminal;
  A.sleepRequest(h.sys, {});
  delete process.env.HIRE_NAME; delete process.env.HC_TERMINAL_ID;
  Object.assign(h.terminals[f.terminal], { status: "idle", turn: 1 });
  for (let i = 0; i < 4 && get("scout").state !== "asleep"; i++) A.tick(h.sys);
  const { card, space } = get("scout");
  assert.ok(card?.pane && card.tab, "asleep with its card");
  return { ...card, space };
}

const tabOf = (h, t) => Object.values(h.panes).find((p) => p.terminal === t)?.tab;

function wakeIt(h) {
  const t = A.wake(h.sys, "scout");
  Object.assign(h.terminals[t], { status: "idle" });
  A.tick(h.sys);
  assert.equal(get("scout").state, "awake");
  return t;
}

/** This machine as another one's app shows it (`box/<id>`), and `hire on box …` answered by this very store. */
function otherMachine(h) {
  const app = { spaces: Object.values(h.spaces).map((s) => ({ id: `box/${s.id}`, name: s.name, machine: "box",
    tabs: Object.values(s.tabs).map((tb) => ({ id: `box/${tb.id}`, name: tb.name,
      terminals: Object.values(h.panes).filter((p) => p.tab === tb.id && p.terminal).map((p) => ({ terminal: `box/${p.terminal}`, pane: `box/${p.pane}` })) })) })) };
  const did = [];
  const sys = { sleep() {}, exec(cmd, args) {
    const ok = (o) => ({ code: 0, stdout: JSON.stringify(o), stderr: "" });
    if (cmd === "herdr-app" && args[0] === "ls") return ok(app);
    if (cmd === "herdr-app") {
      did.push(args.slice(1));
      const pane = args[1] === "pane.close" ? args[3] : null; // what Herdr answers for a pane it doesn't have
      return pane && !h.panes[pane.slice(4)] ? { code: 1, stdout: JSON.stringify({ error: 'no pane "' + pane + '"' }), stderr: "" } : ok({});
    }
    const there = args.slice(args.indexOf("--") + 5);
    if (there[1] === "--json") return ok(SC.boxView(h.sys, { by: "mac" }));
    return ok(SC.boxDressed(h.sys, there[1], { closed: there[there.indexOf("--closed") + 1] }));
  } };
  return { sys, did };
}

test("app closed: it wakes in its card's tab, and the machine showing it closes the card and takes the sign off", () => {
  const h = herdr();
  const card = asleep(h);
  h.fail = () => CLOSED;
  const t = wakeIt(h);
  assert.equal(tabOf(h, t), card.tab, "its Claude is in the tab its card is in");
  assert.deepEqual([get("scout").tab, get("scout").space], [card.tab, card.space]);
  const m = otherMachine(h);
  SC.screen(m.sys);
  assert.deepEqual(m.did.find((d) => d[0] === "pane.close"), ["pane.close", "--pane", `box/${card.pane}`]);
  assert.ok(m.did.some((d) => d[0] === "tab.rename" && d.includes(`box/${card.tab}`) && !d.at(-1).includes("💤")), "no sleeping sign left");
  assert.equal(get("scout").card, null);
  h.fail = () => null;
  A.forget(h.sys, "scout");
});

test("already awake in another tab with its card left behind (what #69 left): the machine showing it closes the card", () => {
  const h = herdr();
  const card = asleep(h);
  h.fail = () => CLOSED;
  const t = wakeIt(h);
  const tab = "tbelse";
  h.spaces[card.space].tabs[tab] = { id: tab, name: "3" };
  Object.values(h.panes).find((p) => p.terminal === t).tab = tab;
  store.update((d) => { d.hires.scout.tab = tab; });
  const m = otherMachine(h);
  SC.screen(m.sys);
  assert.ok(m.did.some((d) => d[0] === "pane.close" && d.includes(`box/${card.pane}`)));
  assert.equal(get("scout").card, null);
  h.fail = () => null;
  A.forget(h.sys, "scout");
});

test("app open but the split fails: it still wakes in its card's tab, and repair closes the card", () => {
  const h = herdr();
  const card = asleep(h);
  h.fail = (a) => (a[1] === "pane.split" ? { code: 1, stdout: "", stderr: "busy" } : null);
  const t = wakeIt(h);
  assert.equal(tabOf(h, t), card.tab);
  h.fail = () => null;
  repair(h.sys);
  assert.equal(h.panes[card.pane], undefined);
  assert.equal(get("scout").card, null);
  A.forget(h.sys, "scout");
});

test("its card's tab is really gone (the app says so): a new tab in its space, as before", () => {
  const h = herdr();
  const card = asleep(h);
  delete h.panes[card.pane];
  delete h.spaces[card.space].tabs[card.tab];
  const t = wakeIt(h);
  assert.notEqual(tabOf(h, t), card.tab);
  A.forget(h.sys, "scout");
});

test("awake with a card on record whose tab is gone: it is forgotten, not asked to close for ever", () => {
  const h = herdr();
  const card = asleep(h);
  delete h.panes[card.pane];
  delete h.spaces[card.space].tabs[card.tab];
  h.fail = () => CLOSED;
  wakeIt(h); // herdr-core makes its tab again
  store.update((d) => { d.hires.scout.card = { pane: card.pane, tab: "tbgone" }; });
  assert.deepEqual(SC.screen(otherMachine(h).sys).filter((l) => /couldn't/.test(l)), []);
  assert.equal(get("scout").card, null);
  h.fail = () => null;
  A.forget(h.sys, "scout");
});

test("only a closed app hands its hires to another screen: one that is open, or just slow, keeps them", () => {
  const h = herdr();
  assert.equal(SC.boxView(h.sys, { by: "mac" }).coreOnly, false);
  h.fail = () => ({ code: 127, stdout: "", stderr: "herdr-app: timed out after 15 s" });
  assert.equal(SC.boxView(h.sys, { by: "mac" }).coreOnly, false);
  h.fail = () => CLOSED;
  assert.equal(SC.boxView(h.sys, { by: "mac" }).coreOnly, true);
});
