// The Hires list left the sidebar in 0.5.0: an update takes it out of a box that had it, and touches nothing else.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fakeHerdr } from "./fake-herdr.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-drop-"));
const app = process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_HOME = path.join(root, "state");
process.env.HOME = path.join(root, "home"); // the command goes to ~/.local/bin: a test never writes the real one
process.env.HIRES_NO_DAEMON = "1";
const A = await import("../cli/actions.mjs");
const store = await import("../cli/store.mjs");

const write = (rel, text) => { const f = path.join(app, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const block = (id, mod) => ({ id, type: "block", content: { mod } });
const layout = (...lists) => ({ id: "root", type: "row", children: [{ id: "sidebar", type: "column", children: lists }, block("hires", "someone-elses")] });

test("setup takes the old Hires list out: layouts, mod, drawings and store; the rest stays as it was", () => {
  const mine = write("layouts/mine.json", JSON.stringify(layout(block("spaces", "spacebar"), block("hires", "hire-roster"), block("agents", "agents"))));
  const other = write("layouts/other.json", JSON.stringify(layout(block("agents", "agents"))));
  const broken = write("layouts/broken.json", "{ not json");
  const untouched = [other, broken].map((f) => fs.readFileSync(f, "utf8"));
  write("mods/hire-roster/main.js", "");
  const bright = write("data/hires/faces/scout-asleep-bright.svg", "<svg/>"), face = write("data/hires/faces/scout-asleep.svg", "<svg/>");
  store.update((d) => { d.sidebar = "on"; d.hires.scout = { name: "scout", state: "asleep", note: "kept", lastWake: { kind: "alarm" } }; });

  for (let run = 0; run < 2; run++) { // the second run finds nothing to do
    assert.equal(A.setup(fakeHerdr().sys, { quiet: true }), true);
    assert.deepEqual(JSON.parse(fs.readFileSync(mine, "utf8")), layout(block("spaces", "spacebar"), block("agents", "agents")));
    assert.deepEqual([other, broken].map((f) => fs.readFileSync(f, "utf8")), untouched);
    assert.equal(fs.existsSync(path.join(app, "mods", "hire-roster")), false);
    assert.deepEqual([fs.existsSync(bright), fs.existsSync(face)], [false, true]);
    assert.equal("sidebar" in store.load(), false);
    assert.deepEqual(store.load().hires.scout, { name: "scout", state: "asleep", note: "kept" });
    assert.equal(A.setupIntact(), true);
  }
});
