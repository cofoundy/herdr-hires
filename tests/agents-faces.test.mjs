// data/hires/agents.json: each hire's face by its terminal, on every machine, for the Agents list and "Needs you".
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { freshHome } from "./parity/herdr-plus.mjs";

freshHome();
const AG = await import("../cli/agents.mjs");
const M = await import("../cli/motion.mjs");
const store = await import("../cli/store.mjs");
const abs = (p) => path.resolve(process.env.HERDR_APP_HOME, p);
const read = () => Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(AG.agentsFile(), "utf8")).faces)
  .map(([k, f]) => [k, { ...f, icon: abs(f.icon), ...(f.frames ? { frames: f.frames.map(abs) } : {}) }]));
const live = (status) => ({ state: "live", agent: "claude-code", status });
const db = { hires: {
  pm: { name: "pm", state: "awake", terminal: "t1", session: "s-pm" },
  cfo: { name: "cfo", state: "asleep", terminal: null, session: "s-cfo" },
  bot: { name: "bot", state: "awake", external: {}, session: "s-bot" },
} };

test("awake by its terminal and moving, asleep by its session and still, an external one not at all", () => {
  AG.paint(db, { ls: { t1: live("working") }, cfg: {}, away: [] });
  const f = read();
  assert.deepEqual(Object.keys(f).sort(), ["session:s-cfo", "t1"]);
  assert.ok(f.t1.frames.length > 10 && new Set(f.t1.frames).size > 3 && f.t1.every);
  assert.equal(f["session:s-cfo"].frames, undefined);
  assert.ok([f.t1.icon, ...f.t1.frames].every((x) => fs.existsSync(x)));
  assert.equal(AG.paint(db, { ls: { t1: live("working") }, cfg: {}, away: [] }).wrote, false, "nothing changed: nothing written");
});

test("a turn that ended asking shows as needs you, though Herdr says blocked; a dialog, as blocked", () => {
  const asks = (needsYou) => { AG.paint({ hires: { pm: { ...db.hires.pm, needsYou } } }, { ls: { t1: live("blocked") }, cfg: {}, away: [] }); return JSON.parse(fs.readFileSync(AG.agentsFile(), "utf8")).states.pm; };
  assert.equal(asks({ question: "which?" }), "needs_you");
  assert.equal(asks(undefined), "blocked");
});

test("a hire of another machine goes by that machine's address, in the state its terminal has here", () => {
  const away = [{ machine: "box", name: "ops", state: "awake", terminal: "t9", session: "s9" }, { machine: "box", name: "zed", state: "asleep", session: "s8" }];
  AG.paint(db, { ls: { t1: live("idle"), "box/t9": live("working") }, cfg: {}, away });
  const f = read();
  assert.deepEqual(f["box/t9"].frames, AGframes("ops", "working"));
  assert.ok(f["session:s8"]);
});
function AGframes(name, state) { AG.paint({ hires: { x: { name, state: "awake", terminal: "tz", session: "q" } } }, { ls: { tz: live(state) }, cfg: {}, away: [] }); return read().tz.frames; }

test("face_cmd draws every state in one run; meanwhile the cube, and a new command draws again", () => {
  const cfg = { face_cmd: "draw-1" }, ls = { t1: live("working") };
  let runs = 0;
  const svg = (x) => `<svg id="${x}"/>`;
  const sys = { exec: (_c, args) => { runs++; const n = args[0].split("=")[1];
    return { code: 0, stdout: JSON.stringify({ states: { working: { svg: svg(`${n}-w`), frames: [svg(1), svg(2)], every: 90 }, asleep: { svg: svg(`${n}-z`) } } }), stderr: "" }; } };
  assert.equal(AG.paint(db, { ls, cfg, away: [] }).missing, 2);
  assert.match(fs.readFileSync(read().t1.icon, "utf8"), /polygon/);
  AG.draw(sys, db, { cfg, away: [] });
  assert.equal(runs, 2, "one per hire");
  assert.equal(AG.paint(db, { ls, cfg, away: [] }).missing, 0);
  assert.equal(fs.readFileSync(read().t1.icon, "utf8"), svg("pm-w"));
  assert.equal(read().t1.every, 90);
  assert.equal(AG.paint(db, { ls, cfg: { face_cmd: "draw-2" }, away: [] }).missing, 2);
  assert.equal(fs.readFileSync(read().t1.icon, "utf8"), svg("pm-w"), "the old drawing stays until the new one is there");
});

test("a face_cmd that fails leaves the cube and isn't asked again every pass", () => {
  const cfg = { face_cmd: "broken" }, only = { hires: { solo: { name: "solo", state: "awake", terminal: "t5", session: "s5" } } }, ls = { t5: live("idle") };
  AG.paint(only, { ls, cfg, away: [] });
  AG.draw({ exec: () => ({ code: 1, stdout: "", stderr: "no" }) }, only, { cfg, away: [] });
  assert.equal(AG.paint(only, { ls, cfg, away: [] }).missing, 0);
  assert.match(fs.readFileSync(read().t5.icon, "utf8"), /polygon/);
});

test("the other machines' hires; one that stops answering keeps its last answer", () => {
  let up = true;
  const sys = { exec: (_c, a) => (a[0] === "machine" ? { code: 0, stdout: JSON.stringify({ machines: [{ name: "box", state: "connected" }] }) }
    : up ? { code: 0, stdout: JSON.stringify({ hires: [{ name: "ops", session: "s9", state: "awake", terminal: "t9", flags: ["--secret"] }] }) } : { code: 1, stdout: "" }) };
  AG.readRemotes(sys);
  assert.deepEqual(AG.remotes(), [{ machine: "box", name: "ops", session: "s9", state: "awake", terminal: "t9" }]);
  up = false;
  AG.readRemotes(sys);
  assert.equal(AG.remotes().length, 1);
  assert.equal(AG.remotes(Date.now() + 3600_000).length, 0, "an hour later it no longer counts");
});

test("asleep and stopped hold still; a round starts and ends at rest", () => {
  for (const s of ["asleep", "stopped", "blocked"]) assert.deepEqual(M.frames("pm", s), []);
  const f = M.frames("pm", "needs_you");
  assert.equal(f[0], f.at(-1));
});
