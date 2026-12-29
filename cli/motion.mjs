// How the engine's own cube moves in each state, as frames: Herdr draws pictures, so a moving face is a list of them that
// the mod turns (mods/needs-you/faces.js). Pure. Only a hire that is up moves: asleep and stopped hold still.
import { faceSvg } from "./rules.mjs";

export const EVERY = 100; // ms per frame: enough to see a 200 ms blink
const wave = (t, a, b) => (t <= a || t >= b ? 0 : Math.sin(((t - a) / (b - a)) * Math.PI)); // 0 → 1 → 0 between a and b

// state → { s: seconds of one round, rest included; at(t): the pose at second t }
const MOVES = {
  working: { s: 3.2, at: (t) => ({ look: 5 * (wave(t, 0.2, 1.4) - wave(t, 1.6, 2.8)) }) }, // reads side to side
  needs_you: { s: 2.4, at: (t) => ({ lift: 9 * wave(t, 0.2, 0.6) + 4 * wave(t, 0.6, 0.9) }) }, // hops, then waits
  awake: { s: 4.2, at: (t) => ({ blink: wave(t, 3.8, 4.1) }) },
  waking: { s: 2.4, at: (t) => ({ blink: Math.max(wave(t, 0, 0.8), wave(t, 1.2, 1.6)) }) },
};

/** The frames of `name`'s cube in `state`, or [] if it holds still there. */
export function frames(name, state) {
  const m = MOVES[state];
  if (!m) return [];
  return Array.from({ length: Math.round((m.s * 1000) / EVERY) }, (_, i) => faceSvg(name, "awake", undefined, m.at((i * EVERY) / 1000)));
}
