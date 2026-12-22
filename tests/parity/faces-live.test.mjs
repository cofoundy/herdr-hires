// toolkit#375 fila 18 · Faces published to spacebar: each hire's space shows its face in the state it is in now —
// needs you, blocked, working, awake, asleep — with spacebar's badge, motion and label; the drawing comes from the
// layer's face_cmd (HIRE_NAME_OF, HIRE_STATE → a path or an svg) or else the engine's cubes; the most urgent hire of a
// space wins; a space someone else paints is left alone; live.json is written only when it changes.
// Reproduces cofoundy-toolkit herdr-app/sesiones/avatares.py estado_de, vistas, entrada, publicar, _publicar_live,
// nuestro and publicados (tests it mirrors: tests/test_avatares.py).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { freshHome, herdrPlus, putToSleep } from "./herdr-plus.mjs";

const root = freshHome();
const A = await import("../../cli/actions.mjs");
const FX = await import("../../cli/faces.mjs");
const store = await import("../../cli/store.mjs");
const liveFile = path.join(process.env.HERDR_APP_HOME, "data", "spacebar", "live.json");
const live = () => JSON.parse(fs.readFileSync(liveFile, "utf8"));

/** herdrPlus, plus `env …` (face_cmd) run for real and counted. */
function herdr() {
  const h = herdrPlus();
  const inner = h.sys.exec;
  h.faceRuns = 0;
  h.sys.exec = (cmd, args, opts) => {
    if (cmd === "env") { h.faceRuns++; const r = spawnSync(cmd, args, { encoding: "utf8" }); return { code: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" }; }
    return inner(cmd, args, opts);
  };
  return h;
}

test.afterEach(() => {
  store.saveConfig({});
  for (const n of Object.keys(store.load().hires)) A.forget(herdr().sys, n);
});

test("its space shows what it is doing now: working, awake, needs you, blocked, asleep", () => {
  const h = herdr();
  const f = A.create(h.sys, { name: "pm", dir: root }); // the fake starts it working
  A.tick(h.sys);
  let e = live()[f.space];
  assert.equal(e.label, "working");
  assert.equal(e.motion, "look");
  assert.equal(e.alert, undefined);
  assert.equal(e.icon, path.join(process.env.HERDR_APP_HOME, "data", "hires", "faces", "pm-awake.svg"), "no face_cmd: the engine's cube");

  h.idle(f.terminal, 1);
  A.tick(h.sys);
  e = live()[f.space];
  assert.equal(e.label, undefined, "awake shows no chip");
  assert.equal(e.tooltip, "pm · awake");

  store.update((d) => { d.hires.pm.needsYou = "approve the quote"; });
  A.tick(h.sys);
  e = live()[f.space];
  assert.deepEqual([e.label, e.badge, e.alert, e.motion, e.tone], ["needs you", "?", true, "bounce", "attention"]);

  Object.assign(h.terminals[f.terminal], { status: "working" });
  A.tick(h.sys);
  assert.equal(live()[f.space].label, "working", "working is never needs you");
  Object.assign(h.terminals[f.terminal], { status: "blocked" });
  A.tick(h.sys);
  assert.deepEqual([live()[f.space].badge, live()[f.space].tone], ["!", "warning"]);

  store.update((d) => { d.hires.pm.needsYou = null; });
  putToSleep(A, store, h, "pm", { why: "the client" });
  e = live()[f.space];
  assert.deepEqual([e.label, e.motion, e.tone], ["asleep", undefined, "quiet"], "asleep holds still: no motion");
  assert.match(e.tooltip, /pm · asleep · the client/);
  assert.ok(e.icon.endsWith("pm-asleep.svg"));
});

test("face_cmd draws it: an svg on stdout is stored by content, a path is used as it is; a failure falls back to the cube", () => {
  const h = herdr();
  const pic = path.join(root, "pm-face.svg");
  fs.writeFileSync(pic, "<svg/>");
  store.saveConfig({ face_cmd: `if [ "$HIRE_STATE" = working ]; then echo "<svg data-name='$HIRE_NAME_OF' data-state='$HIRE_STATE'/>"; elif [ "$HIRE_STATE" = awake ]; then echo "${pic}"; else exit 4; fi` });
  const f = A.create(h.sys, { name: "pm", dir: root });
  A.tick(h.sys);
  const icon = live()[f.space].icon;
  assert.match(path.basename(icon), /^pm-working-[0-9a-f]{8}\.svg$/);
  assert.equal(fs.readFileSync(icon, "utf8").trim(), "<svg data-name='pm' data-state='working'/>");
  const runs = h.faceRuns;
  A.tick(h.sys); A.tick(h.sys);
  assert.equal(h.faceRuns, runs, "same state: face_cmd is not asked again");
  h.idle(f.terminal, 1);
  A.tick(h.sys);
  assert.equal(live()[f.space].icon, pic);
  store.update((d) => { d.hires.pm.needsYou = "?"; });
  A.tick(h.sys);
  assert.ok(live()[f.space].icon.endsWith("pm-awake.svg"), "face_cmd failed: the cube");
});

test("two hires in one space: the one that needs the person most; someone else's space is left alone; gone, it lets go", () => {
  const h = herdr();
  const a = A.create(h.sys, { name: "front", dir: root });
  const b = A.create(h.sys, { name: "back", dir: root });
  store.update((d) => { d.hires.back.space = a.space; d.hires.back.needsYou = "sign this"; });
  h.idle(a.terminal, 1); h.idle(b.terminal, 1);
  const theirs = { icon: "/elsewhere/icon.svg", label: "mine" };
  fs.writeFileSync(liveFile, JSON.stringify({ ...live(), spOther: theirs }));
  store.update((d) => { d.hires.front.space = a.space; });
  A.tick(h.sys);
  assert.equal(live()[a.space].label, "needs you");
  assert.match(live()[a.space].tooltip, /^back/);
  assert.deepEqual(live().spOther, theirs);

  fs.writeFileSync(liveFile, JSON.stringify({ ...live(), [b.space]: theirs })); // the person painted the old space of back
  A.tick(h.sys);
  assert.deepEqual(live()[b.space], theirs, "not ours: untouched");

  A.forget(h.sys, "back");
  A.forget(h.sys, "front");
  assert.equal(live()[a.space], undefined, "nobody lives there: its entry goes");
  assert.deepEqual(live().spOther, theirs);
});

test("live.json is written only when something changed", () => {
  const h = herdr();
  const f = A.create(h.sys, { name: "calm", dir: root });
  h.idle(f.terminal, 1);
  A.tick(h.sys);
  const ino = fs.statSync(liveFile).ino;
  A.tick(h.sys); A.tick(h.sys);
  assert.equal(fs.statSync(liveFile).ino, ino);
  Object.assign(h.terminals[f.terminal], { status: "working" });
  A.tick(h.sys);
  assert.notEqual(fs.statSync(liveFile).ino, ino);
});

test("the words follow sign.lang: Spanish for a layer that speaks it", () => {
  assert.equal(FX.entry({ name: "pm" }, "needs_you", "/x.svg", "es").label, "te toca");
  assert.equal(FX.entry({ name: "pm" }, "working", "/x.svg", "es").label, "trabajando");
  assert.equal(FX.entry({ name: "pm" }, "asleep", "/x.svg", "es").label, "zzz");
  const known = new Set(["icon", "motion", "badge", "alert", "tooltip", "label", "tone", "until", "frames", "every", "shape"]);
  for (const st of FX.STATES) for (const lang of ["en", "es"]) {
    const e = FX.entry({ name: "pm", why: "w" }, st, "/x.svg", lang);
    for (const k of Object.keys(e)) assert.ok(known.has(k), `${st}: ${k}`);
    if (e.label) assert.ok(e.label.length <= 16, e.label);
  }
});

test("a space the layer paints by its name keeps the layer's face; the engine's entry by id goes", () => {
  // Mac, 8-dic: copiloto, evolucion, cfo and secretario moved to the engine and spacebar showed the engine's cubes
  // (keyed by space id) over Cofoundy's faces (keyed by the space's name, with their frames)
  const h = herdr();
  const f = A.create(h.sys, { name: "copiloto", dir: root });
  A.tick(h.sys);
  assert.ok(live()[f.space], "painted by id while nobody paints it by name");
  const name = h.spaces[f.space].name;
  const theirs = { icon: "/elsewhere/cofoundy/avatares/copiloto-despierta.svg", frames: ["/elsewhere/a.svg", "/elsewhere/b.svg"], every: 400 };
  fs.writeFileSync(liveFile, JSON.stringify({ ...live(), [name]: theirs }));
  A.tick(h.sys);
  assert.equal(live()[f.space], undefined, "the engine's entry by id is gone");
  assert.deepEqual(live()[name], theirs, "the layer's entry is untouched");
});

test("the list and the card show the face the layer paints for its space", () => {
  const h = herdr();
  const f = A.create(h.sys, { name: "secretario", dir: root });
  A.tick(h.sys);
  assert.match(A.shownFaces("secretario").awakeRel, /data\/hires\/faces\/secretario-awake\.svg$/, "nobody else paints it: its own face");
  const icon = path.join(process.env.HERDR_APP_HOME, "cofoundy", "avatares", "secretario-dormida.svg");
  fs.mkdirSync(path.dirname(icon), { recursive: true });
  fs.writeFileSync(icon, "<svg/>");
  fs.writeFileSync(liveFile, JSON.stringify({ ...live(), [h.spaces[f.space].name]: { icon } }));
  A.tick(h.sys);
  const got = A.shownFaces("secretario");
  assert.equal(got.brightRel, path.join("cofoundy", "avatares", "secretario-dormida.svg"));
  assert.equal(got.awakeRel, got.asleepRel);
});

test("faces=false: the engine paints no space and takes its entries away; the list keeps the layer's face", () => {
  const h = herdr();
  const f = A.create(h.sys, { name: "pets", dir: root });
  A.tick(h.sys);
  assert.ok(live()[f.space], "painted while faces is on");
  store.saveConfig({ faces: false });
  A.tick(h.sys);
  assert.equal(live()[f.space], undefined, "its entry is gone");
  const icon = path.join(process.env.HERDR_APP_HOME, "cofoundy", "avatares", "pets-despierta.svg");
  fs.mkdirSync(path.dirname(icon), { recursive: true });
  fs.writeFileSync(icon, "<svg/>");
  fs.writeFileSync(liveFile, JSON.stringify({ [h.spaces[f.space].name]: { icon } }));
  A.tick(h.sys);
  assert.equal(A.shownFaces("pets").awakeRel, path.join("cofoundy", "avatares", "pets-despierta.svg"));
  assert.deepEqual(Object.keys(live()), [h.spaces[f.space].name], "nothing of the engine's");
});


test("faces=false: a layer's file gives each hire of a shared space its own face", () => {
  const h = herdr();
  const a = A.create(h.sys, { name: "ana", dir: root });
  A.create(h.sys, { name: "beto", dir: root });
  store.update((d) => { d.hires.beto.space = a.space; });
  store.saveConfig({ faces: false });
  const app = process.env.HERDR_APP_HOME;
  const pic = (n) => path.join(app, "cofoundy", "avatares", `${n}.svg`);
  fs.mkdirSync(path.dirname(pic("x")), { recursive: true });
  for (const n of ["ana", "beto"]) fs.writeFileSync(pic(n), "<svg/>");
  fs.writeFileSync(liveFile, JSON.stringify({ [a.space]: { icon: pic("ana") } }));
  A.tick(h.sys);
  assert.ok(!A.shownFaces("beto").layer, "one face for the space is nobody's own");
  const file = path.join(app, "data", "hires", "layer-faces.json");
  fs.writeFileSync(file, JSON.stringify({ ana: pic("ana"), beto: pic("beto"), gone: pic("ana"), broken: 3 }));
  A.tick(h.sys);
  assert.equal(A.shownFaces("ana").awakeRel, path.relative(app, pic("ana")));
  assert.equal(A.shownFaces("beto").awakeRel, path.relative(app, pic("beto")));
  assert.deepEqual(Object.keys(store.load().layerFaces).sort(), ["ana", "beto"]);
  fs.writeFileSync(file, "{broken");
  A.tick(h.sys);
  assert.ok(!A.shownFaces("beto").layer, "a broken file gives no face");
  fs.rmSync(file);
});
