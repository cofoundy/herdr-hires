// #50 · `hire on <machine> …`: what a card in a space of another machine runs. The command goes to that machine's
// `hire` through herdr-core (`hc exec --on`); a card comes back with its room's picture kept here, where the app draws it.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const app = fs.mkdtempSync(path.join(os.tmpdir(), "hire-on-app-"));
process.env.HERDR_APP_HOME = app;
const ON = await import("../cli/remote.mjs");

function sys(answer) {
  const calls = [];
  return { calls, exec(cmd, args) { calls.push([cmd, ...args]); return answer(args); } };
}
const run = (s, machine, args) => {
  let out = "", err = "";
  const code = ON.onCmd(s, machine, args, { print: (x) => { out += x; }, printErr: (x) => { err += x; } });
  return { code, out, err };
};

test("a card is read with --inline over hc exec on that machine, and its room is kept here", () => {
  const svg = "<svg>room</svg>";
  const s = sys(() => ({ code: 0, stdout: JSON.stringify({ name: "pm", state: "asleep", face: "data/hires/faces/pm-asleep.svg", scene: { rel: "data/hires/scenes/pm-1.svg", ratio: 1.2, head: [0.5, 0.5], svg } }), stderr: "" }));
  const r = run(s, "box", ["card", "pm"]);
  assert.equal(r.code, 0);
  const call = s.calls[0];
  assert.deepEqual(call.slice(0, 4), ["hc", "exec", "--on", "box"]);
  assert.deepEqual(call.slice(call.indexOf("--") + 1), [...ON.THERE, "card", "pm", "--inline"]);
  const card = JSON.parse(r.out);
  assert.equal(card.on, "box");
  assert.equal(card.face, null, "the face path was the other machine's");
  assert.equal(card.scene.svg, undefined);
  assert.match(card.scene.rel, /^data\/hires\/scenes\/on\/box\/pm-[0-9a-f]{8}\.svg$/);
  assert.equal(fs.readFileSync(path.join(app, card.scene.rel), "utf8"), svg);
});

test("an engine there too old to send its picture: the card goes without its room, never with a path from there", () => {
  const s = sys(() => ({ code: 0, stdout: JSON.stringify({ name: "pm", scene: { rel: "data/hires/scenes/pm-1.svg", ratio: 1, head: [0, 0] } }), stderr: "" }));
  assert.equal(JSON.parse(run(s, "box", ["card", "pm"]).out).scene, null);
});

test("a hire that machine doesn't have comes back missing", () => {
  const s = sys(() => ({ code: 0, stdout: JSON.stringify({ missing: true, name: "pm" }), stderr: "" }));
  assert.deepEqual(JSON.parse(run(s, "box", ["card", "pm"]).out), { missing: true, name: "pm" });
});

test("tell and wake go as given; a machine that doesn't answer says so, with hc's reason", () => {
  const s = sys(() => ({ code: 0, stdout: "pm is waking up\n", stderr: "" }));
  const r = run(s, "box", ["tell", "pm", "--not-an-option", "hola"]);
  assert.equal(r.out, "pm is waking up\n");
  assert.deepEqual(s.calls[0].slice(s.calls[0].indexOf("--") + 1), [...ON.THERE, "tell", "pm", "--not-an-option", "hola"]);
  const down = run(sys(() => ({ code: 1, stdout: "", stderr: "machine box is unreachable\n" })), "box", ["wake", "pm"]);
  assert.equal(down.code, 1);
  assert.match(down.err, /^box isn't answering: machine box is unreachable/);
});
