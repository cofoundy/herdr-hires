// "Needs you": every session that waits for the person, one line each, with its face. `hire needs-you on` puts it into
// a personal copy of Herdr's agents list (cli/needs-you.mjs).
//
// A layer can add its own items, or say more about a session, with a class (`needs_you_layer`, layer.js):
//   new Layer(cx, { stops() })
//   items()       [{ key, address?, session?, text, tip, right?, urgent?, due? (ms), open(cx) }]   before the sessions
//   describe(s)   a stopped session → fields to change ({ text, tip, right, urgent, due }), or nothing
//   skip(t)       true: this terminal isn't news here (it is an item already)
//   hide(t)       true: this terminal isn't listed at all
//   notes()       [{ key, text, open?(cx) }]   small lines under the list, not counted
import { div, image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { terminals, run, setShared, shared } from "herdr";
import { reason, stop, order, words } from "./rules.js";
import { Layer } from "./layer.js";

export const COUNT = "needs-you.count"; // the status bar shows the same number
const COUNT_MS = 2000; // a session that stops changes no file

// who has no face of its own shows its program's icon, as in the list below
const icon = (p, color) => (p?.icon ? (p.tint ? svg(p.icon).size(16).flex_none().text_color(color) : image(p.icon).w(16).h(16).flex_none()) : null);

export class NeedsYou {
  constructor(cx, faces) {
    this.faces = faces;
    this.layer = Layer ? new Layer(cx, { stops: () => this.stops() }) : null;
    cx.timer.every(COUNT_MS, () => this.count());
  }

  /** Herdr cuts a slow draw, and asking for its terminals costs: once per draw, not once per row. */
  look() {
    if (this.seen && Date.now() - this.seen.at < 500) return this.seen.live;
    const live = terminals().filter((t) => t.state === "live").map((t) => ({ address: t.address, state: t.state, status: t.status, report: t.report,
      name: t.name, labels: t.labels, where: t.labels?.where ?? t.where, agent: Boolean(t.program?.agent), program: t.program }));
    this.seen = { at: Date.now(), live };
    return live;
  }

  hidden(t) { return Boolean(this.layer?.hide?.(t)); }
  /** Does this terminal go up here instead of in the list below? */
  listed(t) { return Boolean(reason(t)) && !this.layer?.skip?.(t); }

  stops() {
    return this.look().filter((t) => !this.hidden(t) && this.listed(t)).map(stop).filter(Boolean).map((s) => ({ ...s, ...this.layer?.describe?.(s) }))
      .sort((a, b) => (a.due ?? Infinity) - (b.due ?? Infinity) || a.why.localeCompare(b.why));
  }

  items() { return this.layer?.items?.() ?? []; }

  count() {
    this.seen = null;
    const n = this.items().length + this.stops().length;
    if (shared(COUNT) !== n) setShared(COUNT, n);
  }

  rows(t, { narrow }) {
    const w = words(this.faces.lang), now = Date.now();
    const sessions = this.stops().map((s) => ({ ...s, key: s.address, text: s.text || s.who || w[s.why],
      tip: s.tip ?? [[w[s.why], s.who].filter(Boolean).join(" · "), s.text].filter(Boolean).join("\n"),
      open: () => run("pane.focus", { terminal: s.address }) }));
    const all = order([...this.items(), ...sessions], now), n = all.length, color = n ? t.blocked : t.dim;
    if (narrow) return n ? [h_flex().id("ny-n").h(26).flex_none().items_center().justify_center().font_bold().text_color(color).child(String(n))] : [];
    const head = h_flex().id("ny-head").px(8).pt(8).h(30).flex_none().gap(6).items_center().text_size(11).font_medium()
      .child(div().text_color(color).child(w.title)).child(div().text_color(t.dim).child(String(n)));
    // one line per row, like the ones under Done: what it asks and, at the right, when it is due
    const row = (x) => h_flex().id(`ny-${x.key}`).px(8).h(30).flex_none().rounded(8).gap(9).items_center().cursor_pointer()
      .hover((e) => e.bg(t.hover)).tooltip(x.tip || x.text).on_click((_e, cx) => x.open(cx))
      .child(this.faces.of(x.address, x.session) ?? icon(x.program, t.foreground) ?? div().w(16).flex_none().text_center().text_color(x.urgent ? t.blocked : t.dim).child("◆"))
      .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.text))
      .when(Boolean(x.right), (el) => el.child(div().flex_none().text_size(11).text_color(x.urgent ? t.blocked : t.dim).child(x.right)));
    const note = (x) => h_flex().id(`ny-note-${x.key}`).px(8).py(3).flex_none().text_size(11).text_color(t.dim)
      .when(Boolean(x.open), (el) => el.cursor_pointer().hover((e) => e.bg(t.hover)).on_click((_e, cx) => x.open(cx)))
      .child(div().min_w(0).truncate().child(x.text));
    return [head, ...all.map(row), ...(this.layer?.notes?.() ?? []).map(note)];
  }
}
