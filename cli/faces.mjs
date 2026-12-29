// Faces in herdr-spacebar's sidebar: each hire's space shows its face in the state it is in now — needs you, blocked,
// working, awake, waking, falling asleep, asleep, stopped — with spacebar's badge, motion and label for that state.
// The drawing comes from the layer's `face_cmd` when there is one (`sh -c`, with HIRE_NAME_OF, HIRE_SESSION_OF and HIRE_STATE; it
// prints a path or an svg), else from the engine's cubes. A space another program already paints is left alone, and
// live.json is written only when it changes.
// Ported from cofoundy-toolkit herdr-app/sesiones/avatares.py (estado_de, vistas, entrada, publicar, _publicar_live,
// nuestro, publicados; toolkit#375 row 18). The drawing (caras.py, cuadros.py) stays in the layer.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as H from "./herdr.mjs";

// most urgent first: two hires in one space show the one that needs the person most
export const STATES = ["needs_you", "blocked", "working", "waking", "awake", "falling", "asleep", "stopped"];

// how each state looks (avatares.py MOVIMIENTO, BADGE, CHIP, ETIQUETA): only "needs you" and "blocked" ask for
// attention; "working" moves a little, "needs you" clearly, a sleeping one holds still: a row of breathing faces
// reads as blinking. Labels ≤ 16 chars.
const LOOK = {
  needs_you: { motion: "bounce", badge: "?", alert: true, tone: "attention" },
  blocked: { badge: "!", alert: true, tone: "warning" },
  working: { motion: "look", tone: "info" },
  waking: { tone: "info" },
  awake: {},
  falling: { tone: "quiet" },
  asleep: { tone: "quiet" },
  stopped: { tone: "quiet" },
};
export const WORDS = {
  en: { needs_you: "needs you", blocked: "blocked", working: "working", waking: "waking up", awake: "awake", falling: "falling asleep", asleep: "asleep", stopped: "stopped" },
  es: { needs_you: "te toca", blocked: "bloqueada", working: "trabajando", waking: "despertando", awake: "despierta", falling: "durmiéndose", asleep: "zzz", stopped: "sin sesión" },
};
const NO_LABEL = new Set(["awake"]); // an awake hire's row shows its branch like any space (no chip)

/** The state its face shows (estado_de). `entry` is its terminal in `hc ls` this pass, or undefined when not read:
 * then an awake hire keeps what it showed last (`last`). Working or blocked is never "needs you". */
export function liveState(f, entry, last) {
  if (f.state === "asleep" || f.state === "falling" || f.state === "waking" || f.state === "stopped") return f.state;
  if (f.external) return f.activity === "working" ? "working" : "awake"; // no terminal: its transcript says (external.mjs)
  const st = entry === undefined ? (last === "working" || last === "blocked" ? last : "idle") : R.terminalState(entry);
  if (st === "working") return "working";
  if (st === "blocked") return "blocked";
  return f.needsYou ? "needs_you" : "awake";
}

/** The live.json entry for a hire's space (entrada). */
export function entry(f, state, icon, lang = "en") {
  const words = WORDS[lang] ?? WORDS.en;
  const why = state === "asleep" && f.why ? ` · ${R.oneLine(f.why, 160)}` : "";
  const e = { icon, shape: "silhouette", tooltip: R.oneLine(`${f.name} · ${words[state] ?? state}${why}`, 240), ...LOOK[state] };
  if (!NO_LABEL.has(state)) e.label = words[state] ?? state;
  if (!e.tone) delete e.tone;
  return e;
}

const facesDir = () => path.join(store.appHome(), "data", "hires", "faces");

/** Is this icon path one of ours (the engine's or face_cmd's output we stored)? (nuestro) */
export function ours(icon) {
  return typeof icon === "string" && path.dirname(icon) === facesDir();
}

/** What `face_cmd` gives for a hire in a state: { path }, or { states: { [state]: { svg, frames?, every? } } } (it may
 * draw them all at once), or { error }. */
export function askFace(sys, cmd, f, state, timeout = 20_000) {
  const r = sys.exec("env", [`HIRE_NAME_OF=${f.name}`, `HIRE_SESSION_OF=${f.session ?? ""}`, `HIRE_STATE=${state}`, "/bin/sh", "-c", cmd], { timeout });
  const out = (r.stdout ?? "").trim();
  const no = (why) => ({ error: `face_cmd gave no face for ${state} (${why}): the cube instead` });
  if (r.code !== 0) return no(`exit ${r.code}`);
  if (/^(<\?xml|<svg)/i.test(out)) return { states: { [state]: { svg: out } } };
  if (out.startsWith("{")) {
    let d;
    try { d = JSON.parse(out); } catch { return no("broken JSON"); }
    const states = Object.fromEntries(Object.entries(d.states ?? { [state]: d }).filter(([k, x]) => STATES.includes(k) && typeof x?.svg === "string"));
    return states[state] ? { states } : no("no svg for it");
  }
  const p = out.split("\n").map((x) => x.trim()).find(Boolean);
  return p && fs.existsSync(path.resolve(p)) ? { path: path.resolve(p) } : no("no svg or file");
}

/** The face for a hire in a state: face_cmd's (a path it prints, or its svg stored by content), else the cube. */
export function faceFor(sys, f, state, cubes, cfg = store.config()) {
  const cube = state === "asleep" || state === "falling" || state === "stopped" ? cubes.asleep : cubes.awake;
  if (!cfg.face_cmd) return { icon: cube };
  const r = askFace(sys, cfg.face_cmd, f, state);
  if (r.path) return { icon: r.path };
  if (!r.states) return { icon: cube, error: r.error };
  const { svg } = r.states[state];
  const file = path.join(facesDir(), `${f.name}-${state}-${crypto.createHash("sha1").update(svg).digest("hex").slice(0, 8)}.svg`);
  if (!fs.existsSync(file)) store.writeAtomic(file, svg + "\n"); // a new drawing gets a new name: Herdr keeps pictures by path
  return { icon: file };
}

/** A layer paints one face per space. In a space shared by several hires (one tab each) that face is nobody's own:
 * keep a hire's layer face only when it is alone in its space; the others keep the engine's face. Mutates `layer`. */
export function soleSpace(layer, hires = {}) {
  const count = {};
  for (const f of Object.values(hires)) if (f.space) count[f.space] = (count[f.space] ?? 0) + 1;
  for (const name of Object.keys(layer)) if ((count[hires[name]?.space] ?? 0) > 1) delete layer[name];
  return layer;
}

/** The faces a layer gives hire by hire, in data/hires/layer-faces.json ({hire: icon path}): its own face for each one
 * of a space shared by several, where the sidebar has room for one. No file, or not JSON: none. */
export function layerFile(hires = {}) {
  let given = null;
  try { given = JSON.parse(fs.readFileSync(path.join(store.appHome(), "data", "hires", "layer-faces.json"), "utf8")); } catch { /* no layer file */ }
  return Object.fromEntries(Object.entries(given ?? {}).filter(([n, icon]) => hires[n] && typeof icon === "string" && fs.existsSync(icon)));
}

/** Paint every hire's space. `ls` = `hc ls` of this pass (undefined: not read; awake hires keep their last state).
 * `cubes(name)` draws the engine's faces. → true if spacebar is installed. */
export function paint(db, { sys = H.realSys, ls, cubes, cfg = store.config(), log = () => {} } = {}) {
  const app = store.appHome();
  if (!fs.existsSync(path.join(app, "mods", "spacebar"))) return false;
  const file = path.join(app, "data", "spacebar", "live.json");
  let raw = null, live = {};
  try { raw = fs.readFileSync(file, "utf8"); live = JSON.parse(raw); } catch (e) {
    if (raw !== null) { log(`faces: ${file} is not JSON; not touching it`); return true; } // someone else's broken file
  }
  if (!live || typeof live !== "object" || Array.isArray(live)) live = {};
  const before = JSON.stringify(live);
  const mine = new Set(db.liveKeys ?? []);
  if (cfg.faces === false) { // `hire set --global faces=false`: a layer owns the spaces bar; the engine paints nothing
    for (const k of mine) if (live[k] && ours(live[k].icon)) delete live[k];
    if (JSON.stringify(live) !== before) store.writeAtomic(file, JSON.stringify(live, null, 2));
    // the list and the card still show the face the layer paints for each hire's space (by id or by its name)
    const names = new Map((H.appLs(sys)?.spaces ?? []).filter((s) => !s.machine).map((s) => [s.id, s.name]));
    const layer = {};
    for (const f of Object.values(db.hires)) {
      const e = f.space ? live[f.space] ?? live[names.get(f.space)] : null;
      if (e?.icon && !ours(e.icon)) layer[f.name] = e.icon;
    }
    soleSpace(layer, db.hires);
    Object.assign(layer, layerFile(db.hires));
    if (mine.size || Object.keys(db.faces ?? {}).length || JSON.stringify(layer) !== JSON.stringify(db.layerFaces ?? {})) {
      store.update((d) => { d.liveKeys = []; d.faces = {}; d.layerFaces = layer; });
    }
    return true;
  }
  const lang = cfg.sign?.lang === "es" ? "es" : "en";
  const shown = db.faces ?? {};
  const view = {}; // space → {f, state}
  for (const f of Object.values(db.hires)) {
    if (!f.space) continue;
    const state = liveState(f, ls ? (f.terminal ? ls[f.terminal] ?? null : null) : undefined, shown[f.name]?.state);
    const v = view[f.space];
    if (!v || STATES.indexOf(state) < STATES.indexOf(v.state)) view[f.space] = { f, state };
  }
  const faces = {}, keys = [], layer = {}; // layer: hire → the face another program shows for its space
  // spacebar also takes an entry keyed by the space's name: a layer that paints by name (Cofoundy's faces, with their
  // frames) keeps that space, and an entry of ours by id, which spacebar would show over it, goes
  let names = null;
  const nameOf = (space) => {
    if (names === null) names = new Map((H.appLs(sys)?.spaces ?? []).filter((s) => !s.machine).map((s) => [s.id, s.name]));
    return names.get(space);
  };
  for (const [space, { f, state }] of Object.entries(view)) {
    const prev = live[space];
    if (prev && !mine.has(space) && !ours(prev.icon)) { if (prev.icon) layer[f.name] = prev.icon; continue; } // another program (or the person) paints this space
    const byName = nameOf(space);
    if (byName && byName !== space && live[byName] && !ours(live[byName].icon)) { if (live[byName].icon) layer[f.name] = live[byName].icon; continue; } // painted by its name
    const had = shown[f.name];
    let icon = had?.state === state && had.cmd === (cfg.face_cmd ?? null) && had.icon && fs.existsSync(had.icon) ? had.icon : null;
    if (!icon) {
      const got = faceFor(sys, f, state, cubes(f.name), cfg);
      if (got.error) log(`${f.name}: ${got.error}`);
      icon = got.icon;
    }
    faces[f.name] = { state, icon, cmd: cfg.face_cmd ?? null };
    live[space] = entry(f, state, icon, lang);
    keys.push(space);
  }
  for (const k of mine) if (!keys.includes(k) && live[k] && (ours(live[k].icon) || !live[k].icon)) delete live[k]; // it left that space
  if (JSON.stringify(live) !== before) store.writeAtomic(file, JSON.stringify(live, null, 2));
  const changed = JSON.stringify(keys) !== JSON.stringify(db.liveKeys ?? []) || JSON.stringify(faces) !== JSON.stringify(Object.fromEntries(Object.entries(shown).filter(([n]) => faces[n])));
  soleSpace(layer, db.hires);
  const layerChanged = JSON.stringify(layer) !== JSON.stringify(db.layerFaces ?? {});
  if (changed || layerChanged) store.update((d) => { d.liveKeys = keys; d.faces = faces; d.layerFaces = layer; });
  return true;
}
