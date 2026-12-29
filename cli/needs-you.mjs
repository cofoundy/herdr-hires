// `hire needs-you on|off|status`: one "Needs you" list in Herdr's sidebar, with every session that waits for you and
// each hire's face (mods/needs-you). Off by default: it edits the look of your Herdr.
//
// It makes personal copies of the two Herdr mods that show it (`mod.clone`, Herdr's own command), changes a few exact
// lines in the copies and points your layout at them. No Herdr code ships here. Before touching anything it checks
// that every line is where it expects in the installed version; if not, your layout goes back to Herdr's own list.
// The daemon keeps it current when Herdr or this plugin change.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import * as store from "./store.mjs";
import { Oops } from "./oops.mjs";

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "mods", "needs-you");
const FILES = ["faces.js", "layer.js", "list.js", "rules.js"];
export const CLONES = { agents: "needs-you", "workspace-status": "needs-you-status" };
const HERDRS_OWN = ["main", "terminals", "win98"];
const TRIAL_MS = 12 * 3600_000; // installed from another folder (a branch being tried): the daemon leaves it alone this long

// [the exact text in Herdr's mod, what goes there]; each one has to be there once
export const PATCHES = {
  agents: [
    ['import { v_flex, h_flex } from "gpui-base";\n',
      'import { v_flex, h_flex } from "gpui-base";\nimport { NeedsYou } from "./list.js";\nimport { Faces } from "./faces.js";\n'],
    ["    this.folded = new Set();\n", "    this.folded = new Set();\n    this.faces = new Faces(cx);\n    this.needsYou = new NeedsYou(cx, this.faces);\n"],
    ["    const collapsed = narrow();\n", "    const collapsed = narrow();\n    this.faces.begin();\n"],
    ["    let list = agents();",
      "    const mine = new Map(this.needsYou.look().map((x) => [x.address, x]));\n"
      + "    const up = (a) => mine.has(a.address) && this.needsYou.listed(mine.get(a.address));\n"
      + "    let list = agents().filter((a) => !mine.has(a.address) || !this.needsYou.hidden(mine.get(a.address)))"
      + '.map((a) => (a.status === "blocked" && mine.has(a.address) && !up(a) ? { ...a, status: "done" } : a));'],
    // sorted by priority, what waits for you is at the top and isn't repeated below in a group of its own
    ["    const rest = list.filter((a) => !a.pinned);",
      "    const rest = list.filter((a) => !a.pinned && !(byPriority && up(a)));\n"
      + "    const above = byPriority ? list.filter((a) => !a.pinned && up(a)) : [];"],
    ["setAgentOrder(list.map((a) => a.address));", "setAgentOrder([...above, ...list].map((a) => a.address));"],
    ["...this.tree(all, a.address).map((s) => ", '...this.tree(all, a.address).filter((s) => kidStatus(s.t, this.listed) !== "blocked").map((s) => '],
    ['{ 4: "blocked", 3: "done"', '{ 3: "done"'],
    ['.child("Needs you");', '.child("Stopped");'],
    ["const pic = icon(a.program, 16, t.foreground);", "const pic = this.faces.of(a.address) ?? icon(a.program, 16, t.foreground);"],
    ['.mode("always").children(rows))', '.mode("always").children([...this.needsYou.rows(t, { narrow: collapsed }), ...rows]))'],
  ],
  "workspace-status": [
    ["theme, run, window, keys }", "theme, run, window, keys, shared }"],
    ['list.filter(a => a.status === "blocked").length', '(shared("needs-you.count") ?? 0)'],
  ],
};

class Mismatch extends Error {}

export function patch(mod, text) {
  for (const [old, now] of PATCHES[mod]) {
    const n = text.split(old).length - 1;
    if (n !== 1) throw new Mismatch(`${mod}: ${n} times ${JSON.stringify(old.trim())}`);
    text = text.replace(old, () => now);
  }
  return text;
}

/** Point a layout's blocks at the copies, or (`undo`) back at Herdr's. → how many changed. Herdr's look since 0.1.21
 * draws the agents list from a part of `sheet-side`: that block remembers it in its props, to go back. */
export function point(node, undo = false) {
  let n = 0;
  const c = node?.content;
  if (c?.mod && !undo) {
    if (c.mod === "sheet-side" && c.props?.part === "agents") { node.content = { mod: CLONES.agents, props: { was: "sheet-side" } }; n++; }
    else if (c.mod in CLONES) { c.mod = CLONES[c.mod]; n++; }
  } else if (c?.mod) {
    const own = Object.keys(CLONES).find((k) => CLONES[k] === c.mod);
    if (own && c.props?.was === "sheet-side") { node.content = { mod: "sheet-side", props: { part: "agents" } }; n++; }
    else if (own) { c.mod = own; n++; }
  }
  for (const k of [...(node?.children ?? []), ...(node?.floating ?? [])]) n += point(k, undo);
  return n;
}

const app = (...p) => path.join(store.appHome(), ...p);
const sealFile = () => app("mods", CLONES.agents, "hires.seal");
const read = (f) => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };

/** The files a layer puts beside the list (`needs_you_layer`: a folder with a main.js that exports `Layer`). */
function layerFiles(cfg = store.config()) {
  const dir = cfg.needs_you_layer;
  if (!dir || !fs.existsSync(path.join(dir, "main.js"))) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith(".js")).sort().map((f) => path.join(dir, f));
}

/** What the installed copies were made from: Herdr's mods, these files and the layer's. */
function seal() {
  const h = crypto.createHash("sha256");
  for (const f of [...Object.keys(CLONES).map((m) => app("mods", m, "main.js")), ...FILES.map((f) => path.join(SRC, f)), fileURLToPath(import.meta.url), ...layerFiles()]) h.update(read(f) ?? "").update("\0");
  return h.digest("hex");
}

function layoutFile() {
  let name = "main";
  try { name = JSON.parse(read(app("shared.json"))).layout ?? "main"; } catch { /* never chosen */ }
  if (HERDRS_OWN.includes(name)) throw new Oops(`hire: the layout "${name}" is Herdr's own: make a personal copy first (herdr-app do layout.clone --name ${name}), then hire needs-you on`);
  return app("layouts", `${name}.json`);
}

function repoint(file, undo = false) {
  const text = read(file), layout = JSON.parse(text);
  if (!point(layout, undo)) return 0;
  const bak = `${file}.before-needs-you`;
  if (!fs.existsSync(bak)) fs.writeFileSync(bak, text);
  store.writeAtomic(file, JSON.stringify(layout, null, 2) + "\n");
  return 1;
}

/** → {state: "current" | "stale" | "off", detail} */
export function status() {
  const s = JSON.parse(read(sealFile()) ?? "null");
  if (!s) return { state: "off" };
  const layout = JSON.parse(read(layoutFile()) ?? "{}");
  return { state: s.seal === seal() && point(layout, true) >= 1 ? "current" : "stale", from: s.from, at: s.at };
}

export function off() {
  repoint(layoutFile(), true);
  fs.rmSync(sealFile(), { force: true });
}

const MAKING_MS = 120_000; // a lock older than this belongs to someone who died halfway
/** One at a time: the command and the daemon would make the same copies at once. → false if someone else is on it */
function alone(fn) {
  const lock = app("data", "hires", "needs-you.lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  try { if (Date.now() - fs.statSync(lock).mtimeMs > MAKING_MS) fs.rmdirSync(lock); } catch { /* free */ }
  try { fs.mkdirSync(lock); } catch (e) { if (e.code === "EEXIST") return false; throw e; }
  try { fn(); } finally { fs.rmdirSync(lock); }
  return true;
}

export function on(sys) {
  for (let i = 0; !alone(() => make(sys)); i++) {
    if (i >= 60) throw new Oops("hire: another process is making the list right now; try again in a minute");
    sys.sleep(500);
  }
}

/** Only an open Herdr makes copies. Closed, nothing is touched: the daemon puts the list in when it opens. */
const closed = (sys) => sys.exec("herdr-app", ["status"], { timeout: 15_000 }).code !== 0;

function make(sys) {
  const file = layoutFile();
  const texts = {};
  try {
    for (const m of Object.keys(CLONES)) texts[m] = patch(m, read(app("mods", m, "main.js")) ?? "");
  } catch (e) {
    if (!(e instanceof Mismatch)) throw e;
    off();
    throw new Oops(`hire: this version of Herdr has a list "Needs you" can't go into yet, so you keep Herdr's own (${e.message})`);
  }
  repoint(file, true); // while the copies are made again, and if something fails halfway, Herdr uses its own
  for (const [mod, clone] of Object.entries(CLONES)) {
    const dir = app("mods", clone);
    fs.rmSync(dir, { recursive: true, force: true });
    const r = sys.exec("herdr-app", ["do", "mod.clone", JSON.stringify({ name: mod, as: clone })], { timeout: 60_000 });
    if (r.code !== 0) throw new Oops(`hire: herdr-app mod.clone: ${(r.stderr || r.stdout).trim()}`);
    for (let i = 0; i < 50 && !fs.existsSync(path.join(dir, "main.js")); i++) sys.sleep(100);
    fs.writeFileSync(path.join(dir, "main.js"), patch(mod, read(path.join(dir, "main.js")) ?? "")); // the copy has its own asset paths
    if (mod === "agents") {
      for (const f of FILES) fs.copyFileSync(path.join(SRC, f), path.join(dir, f));
      const layer = layerFiles();
      if (layer.length) {
        fs.mkdirSync(path.join(dir, "layer"), { recursive: true });
        for (const f of layer) fs.copyFileSync(f, path.join(dir, "layer", path.basename(f)));
        fs.writeFileSync(path.join(dir, "layer.js"), 'export { Layer } from "./layer/main.js";\n');
      }
    }
    const c = sys.exec("herdr-app", ["check", dir], { timeout: 60_000 });
    if (c.code !== 0) throw new Oops(`hire: ${clone} doesn't load in Herdr, so you keep Herdr's own list: ${(c.stderr || c.stdout).trim()}`);
  }
  if (!repoint(file)) throw new Oops(`hire: ${path.basename(file)} shows no agents list to put "Needs you" in`);
  store.writeAtomic(sealFile(), JSON.stringify({ seal: seal(), from: SRC, at: Date.now() }));
}

let looked = 0;
/** The daemon, once a minute: made again if Herdr, this plugin or the layer changed. → log lines */
export function keep(sys, { now = Date.now(), everyMs = 60_000 } = {}) {
  if (!store.config().needs_you || now - looked < everyMs) return [];
  looked = now;
  try {
    const s = status();
    if (s.state === "current") return [];
    if (s.from && s.from !== SRC && fs.existsSync(s.from) && now - s.at < TRIAL_MS) return [];
    if (closed(sys)) return [];
    const tried = seal();
    if (s.state === "off" && read(app("data", "hires", "needs-you.tried")) === tried) return []; // it didn't fit this version: wait for another
    store.writeAtomic(app("data", "hires", "needs-you.tried"), tried);
    if (!alone(() => make(sys))) return []; // the command is on it
    return ["needs-you: the list is made again (Herdr, hires or its layer changed)"];
  } catch (e) { return [`needs-you: ${e.message}`]; }
}

export function cmd(sys, what) {
  if (what === "on") {
    const later = closed(sys);
    if (!later) on(sys);
    store.withLock(() => store.saveConfig({ ...store.config(), needs_you: true }));
    if (later) return "Herdr is closed: the «Needs you» list goes in when you open it.";
    return "One «Needs you» list in the sidebar, with every session that waits for you. Back to Herdr's: hire needs-you off";
  }
  if (what === "off") { off(); store.withLock(() => { const { needs_you: _n, ...c } = store.config(); store.saveConfig(c); }); return "Herdr's own list is back."; }
  if (what === undefined || what === "status") return status().state;
  throw new Oops("hire needs-you on|off|status");
}
