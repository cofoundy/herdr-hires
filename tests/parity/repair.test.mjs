// Fila 12 de cofoundy/cofoundy-toolkit#375: each hire in its own space, nothing of it anywhere else.
// Reproduces sesiones.py reparar_lugares, mover_terminal, limpiar_huerfanos (K2) and tarjetas_reabrir.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeHerdr } from "../fake-herdr.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-repair-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const { repair, isCardTab } = await import("../../cli/repair.mjs");

const get = (n) => store.load().hires[n];
const flag = (args, name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };

/** The fake Herdr plus what repair needs and the shared fake doesn't do: park, label-to-adopt, tab.close, tab.new. */
function herdr() {
  const h = fakeHerdr();
  const exec = h.sys.exec;
  h.sys.exec = (cmd, args, o) => {
    if (cmd === "herdr-app" && args[0] === "do") {
      const rest = args.slice(2);
      if (args[1] === "terminal.park") {
        h.calls.push([cmd, ...args]);
        for (const [p, x] of Object.entries(h.panes)) if (x.terminal === flag(rest, "terminal")) delete h.panes[p];
        return { code: 0, stdout: "{}", stderr: "" };
      }
      if (args[1] === "tab.close") {
        h.calls.push([cmd, ...args]);
        const id = flag(rest, "id");
        for (const s of Object.values(h.spaces)) delete s.tabs[id];
        for (const [p, x] of Object.entries(h.panes)) if (x.tab === id) delete h.panes[p];
        return { code: 0, stdout: "{}", stderr: "" };
      }
      if (args[1] === "tab.new") {
        h.calls.push([cmd, ...args]);
        const space = flag(rest, "space") ?? Object.keys(h.spaces)[0];
        const tab = `tb${++h.n}`, pane = `p${h.n}`;
        h.spaces[space].tabs[tab] = { id: tab, name: flag(rest, "name") };
        h.panes[pane] = { pane, mod: flag(rest, "mod"), props: JSON.parse(flag(rest, "props")), space, tab };
        return { code: 0, stdout: JSON.stringify({ pane, tab }), stderr: "" };
      }
    }
    if (cmd === "hc" && args[0] === "label" && args.some((a) => a.startsWith("herdr.space="))) {
      h.calls.push([cmd, ...args]);
      const t = args[1];
      const space = args.find((a) => a.startsWith("herdr.space=")).split("=")[1];
      const tab = args.find((a) => a.startsWith("herdr.tab=")).split("=")[1];
      h.spaces[space].tabs[tab] ??= { id: tab, name: tab };
      h.panes[`p${++h.n}`] = { pane: `p${h.n}`, terminal: t, space, tab };
      return { code: 0, stdout: "{}", stderr: "" };
    }
    return exec(cmd, args, o);
  };
  return h;
}

/** scout asleep with its card in its own space, then woken by Herdr in a new space that the app named alone. */
function wokeFarFromHome(h, spaceName = "") {
  const f = A.create(h.sys, { name: "scout", dir: root });
  process.env.HIRE_NAME = "scout"; process.env.HC_TERMINAL_ID = f.terminal;
  A.sleepRequest(h.sys, {});
  delete process.env.HIRE_NAME; delete process.env.HC_TERMINAL_ID;
  Object.assign(h.terminals[f.terminal], { status: "idle", turn: 1 });
  A.tick(h.sys); A.tick(h.sys);
  const card = get("scout").card;
  assert.ok(card?.tab, "asleep with its card");
  const r = JSON.parse(h.sys.exec("hc", ["run", "--label", "herdr.space=spX", "--label", "herdr.tab=tbX", "--", "claude"]).stdout);
  h.spaces.spX.name = spaceName;
  store.update((d) => Object.assign(d.hires.scout, { state: "awake", terminal: r.address, card: null, tab: "tbX", wokeAt: new Date().toISOString() }));
  return { home: f.space, cardTab: card.tab, t: r.address };
}

const where = (h, t) => Object.values(h.panes).find((p) => p.terminal === t);

// toolkit#375 fila 12 · sesiones.py:reparar_lugares (paso 1) + mover_terminal
test("a hire that woke in a space the app made goes back to its own; its leftover card closes; its program is untouched", () => {
  const h = herdr();
  const { home, cardTab, t } = wokeFarFromHome(h);
  const lines = repair(h.sys);
  assert.equal(where(h, t).space, home, "its terminal is in its own space again");
  const tab = get("scout").tab;
  assert.equal(where(h, t).tab, tab);
  assert.equal(h.spaces[home].tabs[tab].name, "scout");
  assert.equal(get("scout").space, home);
  assert.ok(h.calls.some((c) => c[0] === "herdr-app" && c[2] === "terminal.park" && c.includes(t)));
  assert.ok(h.calls.some((c) => c[0] === "hc" && c[1] === "keep" && c[2] === t));
  assert.equal(h.spaces[home].tabs[cardTab], undefined, "the card of a hire that lives elsewhere closes");
  assert.ok(!h.calls.some((c) => c[0] === "hc" && ["kill", "rm", "send"].includes(c[1]) && c[2] === t), "never kills or types into it");
  assert.ok(lines.some((l) => /back in its space/.test(l)) && lines.some((l) => /closed its leftover card/.test(l)));
  assert.deepEqual(repair(h.sys), [], "already in order: nothing to do");
  A.forget(h.sys, "scout");
});

// cofoundy-toolkit#567 · the passing space got on record as its own, so nothing said where home was
test("the space the app made is the one on record: it goes back to where its card stayed, not while a question is open", () => {
  const h = herdr();
  const { home, cardTab, t } = wokeFarFromHome(h, "work");
  Object.assign(h.spaces.spX, { folder: "/x/work" });
  h.spaces[home].name = "Collections";
  h.spaces[home].tabs[cardTab].name = "scout · 💤"; // the sign in Spanish
  const ls = h.sys.exec; // the fake's `ls` has no folder
  h.sys.exec = (cmd, args, o) => {
    const r = ls(cmd, args, o);
    if (cmd !== "herdr-app" || args[0] !== "ls") return r;
    const d = JSON.parse(r.stdout);
    for (const s of d.spaces) s.folder = h.spaces[s.id].folder;
    return { ...r, stdout: JSON.stringify(d) };
  };
  store.update((d) => { d.hires.scout.space = "spX"; });
  h.terminals[t].status = "blocked";
  assert.deepEqual(repair(h.sys), [], "a question open: nothing moves, and its card stays as the way home");
  assert.ok(h.spaces[home].tabs[cardTab]);
  h.terminals[t].status = "idle";
  repair(h.sys);
  assert.equal(where(h, t).space, home);
  assert.equal(get("scout").space, home);
  assert.equal(h.spaces[home].tabs[cardTab], undefined);
  A.forget(h.sys, "scout");
});

// toolkit#375 fila 12 · sesiones.py:reparar_lugares (_nombre_auto: el nombre que André le puso a un espacio es suyo)
test("a space the person named, or one with other tabs, keeps the hire where it is", () => {
  const h = herdr();
  const { home, t } = wokeFarFromHome(h, "Work");
  repair(h.sys);
  assert.equal(where(h, t).space, "spX", "a space someone named is theirs: nothing moves");
  h.spaces.spX.name = "";
  h.spaces.spX.tabs.other = { id: "other", name: "other" };
  h.panes.pOther = { pane: "pOther", terminal: "tOther", space: "spX", tab: "other" };
  repair(h.sys);
  assert.equal(where(h, t).space, "spX", "a shared space isn't emptied");
  assert.notEqual(where(h, t).space, home);
  A.forget(h.sys, "scout");
});

// toolkit#375 fila 12 · sesiones.py:limpiar_huerfanos (K2) — test_s4_la_huerfana_y_la_de_despues_de_reiniciar_muestran_la_tarjeta
test("a hire whose Claude ended and left a shell (or was revived as one after a restart) shows its card again", () => {
  const h = herdr();
  const f = A.create(h.sys, { name: "scout", dir: root });
  Object.assign(h.terminals[f.terminal], { agent: null, status: null, foreground: { argv: ["-zsh"] } });
  store.update((d) => { d.hires.scout.state = "stopped"; });
  const lines = repair(h.sys);
  const g = get("scout");
  assert.equal(g.state, "asleep");
  assert.equal(h.panes[g.card.pane].mod, "hire-card");
  assert.equal(h.terminals[f.terminal], undefined, "the bare shell goes");
  assert.equal(h.spaces[f.space].tabs[f.tab].name, "💤 scout");
  assert.ok(lines.some((l) => /left a shell; its tab shows its card/.test(l)));
  A.forget(h.sys, "scout");
});

// toolkit#375 fila 12 · sesiones.py:tarjetas_reabrir (a mano y una vez)
test("by hand, the card of a sleeping hire whose tab is gone opens again in its space, once", () => {
  const h = herdr();
  const f = A.create(h.sys, { name: "scout", dir: root });
  process.env.HIRE_NAME = "scout"; process.env.HC_TERMINAL_ID = f.terminal;
  A.sleepRequest(h.sys, {});
  delete process.env.HIRE_NAME; delete process.env.HC_TERMINAL_ID;
  Object.assign(h.terminals[f.terminal], { status: "idle", turn: 1 });
  A.tick(h.sys); A.tick(h.sys);
  const { tab } = get("scout").card;
  h.spaces[f.space].tabs.keep = { id: "keep", name: "notes" }; // the space stays: it has another tab
  delete h.spaces[f.space].tabs[tab];
  assert.deepEqual(repair(h.sys), [], "the daemon pass never opens tabs on its own");
  const lines = repair(h.sys, { cards: true });
  const opened = h.calls.find((c) => c[2] === "tab.new");
  assert.equal(flag(opened, "mod"), "hire-card");
  assert.equal(flag(opened, "space"), f.space);
  assert.equal(flag(opened, "name"), "💤 scout");
  assert.equal(h.panes[get("scout").card.pane].mod, "hire-card");
  assert.ok(lines.some((l) => /card is open again/.test(l)));
  assert.deepEqual(repair(h.sys, { cards: true }), [], "once");
  A.forget(h.sys, "scout");
});

// toolkit#375 fila 12 · sesiones.py:reparar_lugares (el letrero tras « · » no cambia qué pestaña es la tarjeta)
test("a card tab is «💤 <name>» with or without its sign; repair can be turned off", () => {
  assert.ok(isCardTab("💤 scout", "scout") && isCardTab("💤 scout · wakes 09:00", "scout"));
  assert.ok(isCardTab("scout · 💤", "scout") && isCardTab("scout · 💤 · despierta 09:00", "scout") && !isCardTab("scouting · 💤", "scout"));
  assert.ok(!isCardTab("💤 scouting", "scout") && !isCardTab("scout", "scout"));
  const h = herdr();
  wokeFarFromHome(h);
  store.saveConfig({ repair: false });
  assert.deepEqual(repair(h.sys), []);
  store.saveConfig({});
  A.forget(h.sys, "scout");
});
