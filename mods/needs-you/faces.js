// Each hire's face, moving, in the Agents list instead of Claude Code's icon. The daemon writes who has which face in
// data/hires/agents.json (cli/agents.mjs): { lang, faces: { <terminal address> | "session:<id>": { icon, frames?, every? } } };
// an asleep hire has no terminal and goes by its session, still. Anyone not there keeps their own icon.
//
// Each face is its own view: turning a frame redraws only it. Redrawing the whole list ten times a second lost clicks
// (herdr-spacebar 7b2439b).
import { View, div, image } from "gpui-kit";
import { appHome, exec, readTextFile } from "herdr";

const FILE = "data/hires/agents.json";
const READ_MS = 1000;
const STILL_MS = 60000;
const BOX = 16; // the icon it replaces: names stay aligned
const FACE = 22; // a face draws its own outline, over the box by the same on every side

// the system's "reduce motion": macOS, or GNOME's animations
const REDUCED = `
v=$(defaults read com.apple.universalaccess reduceMotion 2>/dev/null) && { [ "$v" = 1 ] && echo yes; exit 0; }
v=$(gsettings get org.gnome.desktop.interface enable-animations 2>/dev/null) && [ "$v" = false ] && echo yes
exit 0`;

const picture = (f) => image(f).absolute().left((BOX - FACE) / 2).top((BOX - FACE) / 2).size(FACE).flex_none();
const box = () => div().relative().size(BOX).flex_none();

class Face extends View {
  init(p, cx) {
    this.p = p;
    this.at = this.due();
    cx.timer.every(p.every, (cx) => {
      const i = this.due();
      if (this.p.frames[i] !== this.p.frames[this.at]) cx.notify();
      this.at = i;
    });
  }

  update(p) {
    this.p = p;
    this.at = this.due();
  }

  // each face starts at its own frame, so the list doesn't move all at once
  due() {
    const { frames, every, shift } = this.p;
    return (Math.floor(Date.now() / every) + shift) % frames.length;
  }

  render() {
    const { frames } = this.p;
    const now = frames[this.at];
    // the next different picture goes in too, unseen: a picture loads when drawn and, cold, it blinks
    let next = null;
    for (let k = 1; k < frames.length && !next; k++) {
      const f = frames[(this.at + k) % frames.length];
      if (f !== now) next = f;
    }
    return box().child(picture(now)).when(Boolean(next), (el) => el.child(picture(next).opacity(0)));
  }
}

export class Faces {
  constructor(cx) {
    this.text = null;
    this.lang = "en";
    this.reduced = false;
    this.used = new Set(); // the views already mounted in this draw
    this.views = new Map(); // key → { still, sign }, and { view, every } if it moves
    cx.spawn(async (cx) => { await this.motion(); await this.read(cx); });
    cx.timer.every(READ_MS, (cx) => cx.spawn(async (cx) => this.read(cx)));
    cx.timer.every(STILL_MS, (cx) => cx.spawn(async () => this.motion()));
  }

  of(address, session) {
    const c = this.views.get(address) ?? (session ? this.views.get(`session:${session}`) : null);
    if (!c) return null;
    if (!c.view || this.used.has(c)) return box().child(picture(c.still));
    this.used.add(c);
    return c.view;
  }

  /** At the start of each draw. Herdr doesn't mount one view twice in a draw (the list freezes): repeats go still. */
  begin() { this.used.clear(); }

  async motion() {
    const r = await exec("sh", ["-c", REDUCED]).catch(() => null);
    const reduced = r?.stdout?.trim() === "yes";
    if (reduced !== this.reduced) this.text = null; // made again on the next read
    this.reduced = reduced;
  }

  async read(cx) {
    const text = await readTextFile(`${appHome()}/${FILE}`).catch(() => null);
    if (text === this.text) return;
    let d;
    try { d = JSON.parse(text ?? "{}"); } catch { return; } // half written: the last good one stays
    this.text = text;
    this.lang = d.lang ?? "en";
    const faces = d.faces ?? {}, inApp = (p) => (p.startsWith(`${appHome()}/`) ? p.slice(appHome().length + 1) : p);
    let changed = false;
    for (const [key, e] of Object.entries(faces)) {
      if (!e?.icon) continue;
      const frames = (!this.reduced && e.frames?.length ? e.frames : [e.icon]).map(inApp);
      const every = Math.max(40, e.every || 1000);
      const sign = JSON.stringify([frames, every]);
      const had = this.views.get(key);
      if (had?.sign === sign) continue;
      changed = true;
      if (new Set(frames).size === 1) { // nothing to move spends no clock
        had?.view?.release();
        this.views.set(key, { still: frames[0], sign });
        continue;
      }
      const shift = [...key].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 997, 7);
      const keep = had?.view && had.every === every; // a view's clock is set when it's made
      if (keep) had.view.set_props({ frames, every, shift });
      else had?.view?.release();
      this.views.set(key, { view: keep ? had.view : cx.new(Face, { frames, every, shift }), still: frames[0], sign, every });
    }
    for (const [key, v] of this.views) {
      if (faces[key]?.icon) continue;
      v.view?.release();
      this.views.delete(key);
      changed = true;
    }
    if (changed) cx.notify();
  }
}
