// #59 · A machine with the app is the screen of the core-only boxes it shows. A core-only box has no app to draw a
// card, so its sleeping hire shows a text terminal («💤 seo duerme. ⏎ para despertarlo») and its space keeps its
// folder's name. The app here puts the real card in that tab, closes it when the hire wakes, and names its tab and
// space, through `hire on <box> dress …` (the box's own record) and `herdr-app do` with the box's ids.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-screen-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
fs.mkdirSync(process.env.HERDR_APP_HOME, { recursive: true });
const SC = await import("../cli/screen.mjs");
const SG = await import("../cli/sign.mjs");

/** The app here showing `box`'s spaces, and `box` answering `hire dress …` with `hires` (its own record). */
function world({ hires, coreOnly = true, spaces }) {
  const calls = [], said = [];
  const box = { hires: structuredClone(hires) };
  const flag = (args, name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const ok = (o) => ({ code: 0, stdout: typeof o === "string" ? o : JSON.stringify(o), stderr: "" });
  let n = 0;
  const sys = {
    sleep() {},
    exec(cmd, args) {
      calls.push([cmd, ...args]);
      if (cmd === "herdr-app" && args[0] === "ls") return ok({ spaces });
      if (cmd === "herdr-app" && args[0] === "do") {
        const what = args[1], rest = args.slice(2);
        if (what === "pane.split") return ok({ pane: `box/pcard${++n}` });
        if (what === "tab.rename") for (const s of spaces) for (const t of s.tabs) if (t.id === flag(rest, "id")) t.name = flag(rest, "name");
        if (what === "space.rename") for (const s of spaces) if (s.id === flag(rest, "id")) s.name = flag(rest, "name");
        return ok({});
      }
      if (cmd === "hc" && args[0] === "exec") {
        const there = args.slice(args.indexOf("--") + 5); // after sh -c '…' hire
        said.push(there);
        if (there[0] !== "dress") return { code: 2, stdout: "", stderr: "no command" };
        if (there[1] === "--json") return ok(coreOnly ? { coreOnly: true, hires: box.hires } : { coreOnly: false });
        const f = box.hires.find((x) => x.name === there[1]);
        if (flag(there, "closed")) { f.card = null; return ok({ ok: true }); }
        f.card = { pane: flag(there, "card"), tab: flag(there, "tab"), screen: true };
        f.sign = SG.signFor(f, { cfg: { lang: "es" }, current: flag(there, "current") }); // what the box answers
        return ok({ sign: f.sign });
      }
      return { code: 127, stdout: "", stderr: `fake: no ${cmd}` };
    },
  };
  return { sys, calls, said, box, spaces };
}

const did = (w, what) => w.calls.filter((c) => c[0] === "herdr-app" && c[1] === "do" && c[2] === what).map((c) => c.slice(3));

test("a sleeping hire of a core-only box gets its real card in its tab, and its tab and space its name", () => {
  const w = world({
    hires: [{ name: "seo", state: "asleep", space: "sp1", tab: "tb1", card: { terminal: "t3n", tab: "tb1" }, claimed: true }],
    spaces: [{ id: "box/sp1", name: "leads", folder: "/home/x/leads", machine: "box",
      tabs: [{ id: "box/tb1", name: "3", terminals: [{ terminal: "box/t3n", pane: "box/p51" }] }] }],
  });
  const lines = SC.screen(w.sys);
  const split = did(w, "pane.split")[0];
  assert.ok(split, "the card goes in beside its text card");
  assert.deepEqual([split[split.indexOf("--pane") + 1], split[split.indexOf("--mod") + 1], split[split.indexOf("--props") + 1]], ["box/p51", "hire-card", '{"name":"seo"}']);
  const dress = w.said.find((s) => s[0] === "dress" && s[1] === "seo");
  assert.deepEqual([dress[dress.indexOf("--card") + 1], dress[dress.indexOf("--tab") + 1]], ["pcard1", "tb1"], "the box records its card by its own ids");
  assert.equal(w.spaces[0].tabs[0].name, "seo · 💤", "its tab wears its sign");
  assert.equal(w.spaces[0].name, "seo", "its space wears its name, not its folder's");
  assert.match(lines.join("\n"), /box\/seo: its card is drawn/);
});

test("a card another screen is putting in (not claimed for this one) is left alone; its space still gets its name", () => {
  const w = world({
    hires: [{ name: "seo", state: "asleep", space: "sp1", tab: "tb1", card: { terminal: "t3n", tab: "tb1" }, claimed: false }],
    spaces: [{ id: "box/sp1", name: "leads", folder: "/home/x/leads", machine: "box",
      tabs: [{ id: "box/tb1", name: "3", terminals: [{ terminal: "box/t3n", pane: "box/p51" }] }] }],
  });
  SC.screen(w.sys);
  assert.equal(did(w, "pane.split").length, 0);
  assert.equal(w.spaces[0].name, "seo");
});

test("woken, its card goes once its terminal is in the tab, the box hears it, and the tab loses its sign", () => {
  const spaces = [{ id: "box/sp1", name: "seo", folder: "/home/x/leads", machine: "box",
    tabs: [{ id: "box/tb1", name: "seo · 💤", terminals: [] }] }];
  const hires = [{ name: "seo", state: "waking", space: "sp1", tab: "tb1", terminal: "t9", card: { pane: "pcard1", tab: "tb1", screen: true } }];
  const w = world({ hires, spaces });
  SC.screen(w.sys);
  assert.equal(did(w, "pane.close").length, 0, "its terminal isn't in the tab yet: closing the card would empty it");
  spaces[0].tabs[0].terminals.push({ terminal: "box/t9", pane: "box/p9" });
  SC.screen(w.sys);
  assert.deepEqual(did(w, "pane.close")[0], ["--pane", "box/pcard1"]);
  assert.ok(w.said.some((s) => s[0] === "dress" && s[1] === "seo" && s.includes("--closed")), "the box forgets the card");
  assert.equal(spaces[0].tabs[0].name, "seo");
});

test("a shared space keeps its own name; a box with its own app and an older engine are left alone", () => {
  const shared = world({
    hires: [{ name: "seo", state: "asleep", space: "sp1", tab: "tb1", card: { pane: "pc", tab: "tb1", screen: true }, sign: "seo · 💤" }],
    spaces: [{ id: "box/sp1", name: "leads", folder: "/home/x/leads", machine: "box", tabs: [
      { id: "box/tb1", name: "seo · 💤", terminals: [] }, { id: "box/tb2", name: "shell", terminals: [{ terminal: "box/t2", pane: "box/p2" }] }] }],
  });
  SC.screen(shared.sys);
  assert.equal(shared.spaces[0].name, "leads");
  const own = world({ coreOnly: false, hires: [], spaces: [{ id: "box/sp1", name: "leads", machine: "box", tabs: [] }] });
  const state = {};
  SC.screen(own.sys, { state });
  SC.screen(own.sys, { state });
  assert.equal(own.said.length, 1, "a box with an app dresses its own hires; it isn't asked again every pass");
});

test("an awake hire of the box in a tab the app calls by its number gets its name; a tab a person named keeps it", () => {
  const spaces = [{ id: "box/sp1", name: "seo", folder: "/home/x/leads", machine: "box", tabs: [
    { id: "box/tb1", name: "2", terminals: [{ terminal: "box/t9", pane: "box/p9" }] }] },
  { id: "box/sp2", name: "pm", folder: "/home/x/pm", machine: "box", tabs: [
    { id: "box/tb2", name: "review", terminals: [{ terminal: "box/t8", pane: "box/p8" }] }] }];
  const w = world({ spaces, hires: [{ name: "seo", state: "awake", space: "sp1", tab: "tb1", terminal: "t9", card: null },
    { name: "pm", state: "awake", space: "sp2", tab: "tb2", terminal: "t8", card: null }] });
  SC.screen(w.sys);
  assert.equal(spaces[0].tabs[0].name, "seo");
  assert.equal(spaces[1].tabs[0].name, "review");
});

test("right after a wake from its card, the card goes as soon as its Claude is in the tab, not at the next pass", () => {
  const spaces = [{ id: "box/sp1", name: "seo", folder: "/home/x/leads", machine: "box",
    tabs: [{ id: "box/tb1", name: "seo · 💤", terminals: [] }] }];
  const w = world({ spaces, hires: [{ name: "seo", state: "waking", space: "sp1", tab: "tb1", terminal: "t9", card: { pane: "pcard1", tab: "tb1", screen: true } }] });
  let slept = 0;
  w.sys.sleep = () => { if (++slept === 2) spaces[0].tabs[0].terminals.push({ terminal: "box/t9", pane: "box/p9" }); }; // the app shows it 2 s later
  SC.afterWake(w.sys, "box");
  assert.deepEqual(did(w, "pane.close")[0], ["--pane", "box/pcard1"]);
  assert.equal(slept, 2, "it stops waiting once the card is closed");
  const told = world({ spaces: [{ id: "box/sp1", name: "seo", machine: "box", tabs: [{ id: "box/tb1", name: "seo", terminals: [{ terminal: "box/t9", pane: "box/p9" }] }] }],
    hires: [{ name: "seo", state: "awake", space: "sp1", tab: "tb1", terminal: "t9", card: null }] });
  let waited = 0;
  told.sys.sleep = () => { waited++; };
  SC.afterWake(told.sys, "box");
  assert.equal(waited, 0, "a tell to an awake hire waits for nothing");
});
