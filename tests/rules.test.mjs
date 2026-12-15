import test from "node:test";
import assert from "node:assert/strict";
import * as R from "../cli/rules.mjs";

const now = new Date("2026-12-03T21:30:00");

test("parseWhen reads relative times, a clock time and ISO dates", () => {
  assert.equal(R.parseWhen("+30m", now).getTime(), now.getTime() + 30 * 60e3);
  assert.equal(R.parseWhen("+2h", now).getTime(), now.getTime() + 2 * 3600e3);
  assert.equal(R.parseWhen("+1d", now).getTime(), now.getTime() + 86400e3);
  const later = R.parseWhen("22:15", now);
  assert.equal(later.getDate(), 3); assert.equal(later.getHours(), 22);
  const tomorrow = R.parseWhen("09:00", now); // already past today: tomorrow
  assert.equal(tomorrow.getDate(), 4); assert.equal(tomorrow.getHours(), 9);
  assert.equal(R.parseWhen("2026-12-25T10:00:00Z").toISOString(), "2026-12-25T10:00:00.000Z");
  assert.equal(R.parseWhen("someday"), null);
  assert.equal(R.parseWhen("25:00", now), null);
  assert.equal(R.parseWhen(""), null);
});

test("names are short, lowercase and start with a letter", () => {
  for (const ok of ["scout", "pr-buddy", "ci2"]) assert.ok(R.validName(ok), ok);
  for (const bad of ["", "Scout", "2fast", "a b", "x".repeat(33), "../etc"]) assert.ok(!R.validName(bad), bad);
});

test("a message stays one line for Claude's prompt", () => {
  assert.equal(R.oneLine("a\nb\r\n\nc"), "a ⏎ b ⏎ c");
  assert.equal(R.oneLine("x".repeat(3000)).length, R.MAX_LINE);
});

test("letters say who sent them and point to the full text when it was long", () => {
  assert.equal(R.letter({ from: "andre", text: "hi" }), "📨 andre: hi");
  assert.equal(R.letter({ from: "alarm", kind: "alarm", text: "standup" }), "⏰ alarm: standup");
  assert.match(R.letter({ from: "ci", kind: "webhook", text: "x", file: "/tmp/l.txt" }), /^🪝 ci: x \(full text: \/tmp\/l.txt\)$/);
});

test("the wake prompt carries the messages, why it slept and where it left off", () => {
  const p = R.wakePrompt({ why: "the review", note: "fix the test first" }, [{ from: "ana", text: "LGTM with one nit" }]);
  assert.equal(p, "📨 ana: LGTM with one nit You went to sleep because: the review. You left off at: fix the test first.");
  assert.match(R.wakePrompt({}), /woken up by hand/);
});

test("the identity prompt names the hire and how to sleep, alarm and talk", () => {
  const p = R.identityPrompt({ name: "scout", about: "watches CI" }, "hire");
  for (const bit of ["You are scout", "watches CI", "hire sleep", "hire alarm scout", "hire tell <name>"]) assert.ok(p.includes(bit), bit);
});

test("terminal states from hc rows and from hc get", () => {
  assert.equal(R.terminalState(undefined), "gone");
  assert.equal(R.terminalState({ state: "finished" }), "gone");
  assert.equal(R.terminalState({ state: "live", agent: "zsh" }), "shell");
  assert.equal(R.terminalState({ state: "live", agent: "claude-code", status: "working" }), "working");
  assert.equal(R.terminalState({ state: "live", agent: "claude-code", status: "blocked" }), "blocked");
  assert.equal(R.terminalState({ state: "live", agent: "claude-code", status: "done" }), "idle");
  assert.equal(R.terminalState({ state: "live", status: { app: "claude-code", state: "idle" } }), "idle");
});

test("due alarms split from the later ones; the next one is the earliest", () => {
  const f = { alarms: [{ at: "2026-12-04T09:00:00.000Z" }, { at: "2026-12-03T10:00:00.000Z" }] };
  const { due, later } = R.splitDue(f, new Date("2026-12-03T12:00:00Z"));
  assert.equal(due.length, 1); assert.equal(later.length, 1);
  assert.equal(R.nextAlarm(f).at, "2026-12-03T10:00:00.000Z");
});

test("the card lists alarms first, then 'someone writes to it', then the webhook", () => {
  const v = R.cardView({ name: "scout", state: "asleep", why: "CI", note: "n", sleptAt: "2026-12-03T21:00:00", alarms: [{ at: "2026-12-04T09:00:00", text: "check deploy" }] }, { webhook: "http://127.0.0.1:7717", waiting: 2 }, now);
  assert.equal(v.wakes[0], "⏰ tomorrow 9:00 · check deploy");
  assert.match(v.wakes[1], /someone writes to it/);
  assert.equal(v.wakes[2], "a webhook: POST http://127.0.0.1:7717/tell/scout");
  assert.equal(v.since, "today 21:00");
  assert.equal(v.waiting, 2);
});

test("faces are the isologo cube: pill eyes awake, a dimmed thin line asleep, no outlines", () => {
  const awake = R.faceSvg("scout"), asleep = R.faceSvg("scout", "asleep");
  assert.match(awake, /^<svg [^>]*viewBox="-11 -14 122 122">.*<\/svg>$/);
  assert.equal((awake.match(/<polygon/g) || []).length, 3, "three faces of a cube");
  assert.match(awake, /height="17.6"/);
  assert.ok(asleep.includes('opacity="0.7"') && asleep.includes('height="2.9"') && !awake.includes("opacity"));
  for (const m of awake.matchAll(/fill="(#[0-9A-F]+)" stroke="(#[0-9A-F]+)"/gi)) assert.equal(m[1], m[2], "a stroke only rounds corners, same color as its fill");
  assert.equal(R.colorOf("scout"), R.colorOf("scout"));
});

test("spacebar entries use only fields spacebar knows", () => {
  const known = new Set(["icon", "motion", "badge", "alert", "tooltip", "label", "tone", "until", "frames", "every", "shape"]);
  for (const state of ["asleep", "falling", "awake", "stopped"]) {
    const e = R.liveEntry({ name: "s", state, why: "w", about: "a" }, { awake: "/a.svg", asleep: "/b.svg" });
    for (const k of Object.keys(e)) assert.ok(known.has(k), `${state}: ${k}`);
    if (e.label) assert.ok(e.label.length <= 16);
  }
});

test("eyes stay visible: dark on light faces, ivory on the rest; no alert colors", () => {
  assert.equal(R.eyeColor("#FACC15"), "#0B1A2E");
  assert.equal(R.eyeColor("#22D3EE"), "#0B1A2E");
  assert.equal(R.eyeColor("#A78BFA"), "#F4F5EE");
  for (const name of ["a", "scout", "medic", "weekly", "deploy", "reviewer", "ci", "oncall", "pager", "x9"])
    assert.ok(!["#FB923C", "#FDA4AF", "#F96A53", "#F59E0B"].includes(R.colorOf(name)));
});

test("the sidebar lists a hire with its next alarm once, and how long it has slept", () => {
  const now = new Date("2026-12-04T15:00:00");
  const f = { name: "weekly", about: "Writes the Friday report", state: "asleep", sleptAt: "2026-12-04T13:00:00", tab: "tb1", space: "sp1",
    alarms: [{ at: "2026-12-11T17:00:00.000", text: "short" }, { at: "2026-12-11T17:00:30.000", text: "the longer one wins" }] };
  assert.equal(R.alarmsOf(f).length, 1);
  assert.equal(R.alarmsOf(f)[0].text, "the longer one wins");
  const v = R.rosterView(f, {}, now);
  assert.equal(v.word, "Asleep");
  assert.equal(v.ago, "2h");
  assert.match(v.next, /^Dec 11 17:00 · the longer one wins$/);
  assert.equal(v.color, R.colorOf("weekly"));
});

test("the Hires block goes right above the agents list once, and comes out again", () => {
  const tree = { id: "root", type: "row", children: [{ id: "sidebar", type: "column", children: [
    { id: "spaces", type: "block", content: { mod: "spacebar" } }, { id: "agents", type: "block", content: { mod: "agents" } }] }] };
  assert.equal(R.addRoster(tree, "hire-roster"), true);
  assert.deepEqual(tree.children[0].children.map((k) => k.id), ["spaces", "hires", "agents"]);
  assert.equal(R.addRoster(tree, "hire-roster"), false);
  assert.equal(R.removeRoster(tree), true);
  assert.deepEqual(tree.children[0].children.map((k) => k.id), ["spaces", "agents"]);
  assert.equal(R.addRoster({ id: "root", type: "column", children: [{ id: "main", type: "block" }] }, "hire-roster"), false);
});

test("a hire's room holds what it does, and the Zzz sit over its head", async () => {
  const { roleOf, scene } = await import("../cli/scene.mjs");
  assert.equal(roleOf("Watches the shop API deploys and rolls back what breaks"), "rack");
  assert.equal(roleOf("Writes the Friday report from the week's commits"), "papers");
  assert.equal(roleOf("Knows the liquid-glass app inside out"), "shelf");
  const sc = scene("scout", { about: "Knows the app" });
  assert.match(sc.svg, /^<svg [^>]*viewBox=/);
  assert.ok(sc.ratio > 0.8 && sc.ratio < 1.4);
  assert.ok(sc.head.every((v) => v > 0.3 && v < 0.8));
  assert.notEqual(scene("medic", { about: "deploys" }).svg, scene("medic", { about: "writes docs" }).svg);
});

test("while you were away: what woke it and where it left off, for a day", () => {
  const now = new Date("2026-12-05T08:00:00");
  const f = { name: "medic", state: "asleep", sleptAt: "2026-12-05T03:20:00", note: "Rolled back the 03:02 deploy; checkout is green.",
    lastWake: { at: "2026-12-05T03:12:00", kind: "webhook", from: "ci" } };
  assert.deepEqual(R.awayOf(f, now), { when: "3:12", why: "ci pinged it", did: "Rolled back the 03:02 deploy; checkout is green." });
  assert.equal(R.wokeBy({ kind: "alarm" }), "its alarm rang");
  assert.equal(R.wokeBy({ kind: "message", from: "sam" }), "sam wrote");
  assert.equal(R.awayOf({ ...f, state: "awake" }, now), null);
  assert.equal(R.awayOf(f, new Date("2026-12-06T09:00:00")), null);
  assert.equal(R.rosterView(f, {}, now).away.why, "ci pinged it");
});

test("the list knows who needs you, since when, and the next alarm (for its Priority order)", () => {
  const v = R.rosterView({ name: "pm", state: "awake", needsYou: "approve the WhatsApp", wokeAt: "2026-12-08T10:00:00", alarms: [] });
  assert.equal(v.needs, true);
  assert.equal(v.since, "2026-12-08T10:00:00");
  const s = R.rosterView({ name: "cfo", state: "asleep", sleptAt: "2026-12-08T09:00:00", alarms: [{ at: "2026-12-09T09:00:00", text: "x" }] });
  assert.deepEqual([s.needs, s.since, s.nextAt], [false, "2026-12-08T09:00:00", "2026-12-09T09:00:00"]);
});

test("the room shows the face a layer paints for the hire, in its color, not the engine's cube", async () => {
  const { scene, faceColor } = await import("../cli/scene.mjs");
  const layer = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-11 -18 122 122" width="64" height="64"><g class="cuerpo" opacity="0.7">'
    + '<polygon points="40,27 70,45 40,62 9,45" fill="#71E0B8"/><polygon points="9,45 40,62 40,96 9,78" fill="#218667"/>'
    + '<polygon points="40,62 70,45 70,78 40,96" fill="#34D399"/></g></svg>';
  assert.equal(faceColor(layer), "#34D399");
  const own = scene("evolucion").svg, with_ = scene("evolucion", { face: layer }).svg;
  assert.ok(with_.includes('class="cuerpo"') && with_.includes("#34D399"), "the layer's face and its color");
  assert.ok(!with_.includes('opacity="0.7"'), "not dimmed in the room");
  assert.ok(!/<svg [^>]*width="64"/.test(with_), "placed at the room's size");
  assert.notEqual(own, with_);
  assert.equal(scene("evolucion", { face: null }).svg, own, "no layer: the engine's cube, as before");
});
