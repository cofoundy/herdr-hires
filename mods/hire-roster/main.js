// The sidebar's Hires list (herdr-hires): one card per hire, with its face, what it is doing or when it wakes next.
// A click shows its tab. The data comes from `hire roster --json`; the live status (working, needs you) from Herdr.
// Hires with a group (`hire adopt --group`) fold under one row with their count; with no groups the list is as before.
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, exec, appHome, agents, focused, run, readTextFile, watchFolder, nextCommand } from "herdr";

const REFRESH_MS = 30000;
const CARD_H = 66;
const FACE = 38;

/** The word under the name: the live agent status wins over what the store says. */
function statusOf(h, agent) {
  if (h.state === "asleep" || h.state === "waking" || h.state === "falling") return { word: h.word, tone: "asleep" };
  if (agent?.status === "blocked") return { word: "Needs you", tone: "blocked" };
  if (agent?.status === "working") return { word: "On the clock", tone: "working" };
  return { word: h.word, tone: "awake" };
}

/** Its place in «Priority», as in the Agents list: needs you, working, awake (or with messages waiting), then asleep. */
function rankOf(v) {
  if (v.st.tone === "blocked" || v.h.needs) return 0;
  if (v.st.tone === "working") return 1;
  if (v.st.tone === "awake" || v.h.waiting) return 2;
  return 3;
}
const ms = (iso) => (iso ? Date.parse(iso) || 0 : 0);

/** Priority order: by rank; awake ones by the latest change first; asleep ones by the next alarm, then the latest nap. */
export function byPriority(views) {
  return [...views].sort((a, b) => {
    const ra = rankOf(a), rb = rankOf(b);
    if (ra !== rb) return ra - rb;
    if (ra === 3) {
      const na = ms(a.h.nextAt) || Infinity, nb = ms(b.h.nextAt) || Infinity;
      if (na !== nb) return na - nb;
    }
    return ms(b.h.since) - ms(a.h.since) || a.h.name.localeCompare(b.h.name);
  });
}

export default class HireRoster extends View {
  init(_p, cx) {
    this.hires = null;
    this.error = null;
    // hiring from the list: a name and what it does; it works in the folder of the space you're looking at
    this.form = false;
    this.busy = false;
    this.nameIn = InputState.new({ placeholder: "name, like scout" });
    this.aboutIn = InputState.new({ placeholder: "what it does, like: watches CI and fixes what breaks" });
    this.nameIn.on("submit", (_e, cx) => this.aboutIn.focus());
    this.aboutIn.on("submit", (_e, cx) => this.hireNew(cx));
    this.open = new Set(); // groups unfolded by a click
    this.sort = "priority"; // "priority": one list, who needs you first (as the Agents list); "grouped": by group
    cx.spawn(async (cx) => {
      try { this.cli = JSON.parse((await readTextFile(`${appHome()}/data/hires/cli.json`)) ?? "null"); } catch { this.cli = null; }
      await this.read(cx);
      if (this.cli?.home) for (;;) { await watchFolder(this.cli.home); await this.read(cx); }
    });
    cx.timer.every(REFRESH_MS, (cx) => cx.spawn(async (cx) => this.read(cx)));
    // "hire-roster:new" in keys.json (or `herdr-app do hire-roster.new`) opens the hire form from the keyboard
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "new") { this.form = true; this.nameIn.focus(); cx.notify(); }
      }
    });
  }

  /** The folder a new hire works in: the focused terminal's, else the folder of the hire whose tab you're in. */
  folder() {
    const f = focused();
    return f?.cwd ?? (this.hires ?? []).find((h) => h.tab && h.tab === f?.tab)?.dir ?? null;
  }

  async read(cx) {
    if (!this.cli) { this.error = "run `hire setup`"; cx.notify(); return; }
    try {
      const r = await exec(this.cli.node, [this.cli.cli, "roster"], { timeout: 30000 });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout || "hire roster failed").trim().split("\n").pop());
      this.hires = JSON.parse(r.stdout).hires;
      this.error = null;
    } catch (e) { this.error = String(e?.message ?? e); }
    cx.notify();
  }

  hireNew(cx) {
    const name = this.nameIn.value().trim().toLowerCase(), about = this.aboutIn.value().trim();
    if (!name || this.busy || !this.cli) return;
    this.busy = true; this.formError = null; cx.notify();
    const dir = this.folder();
    cx.spawn(async (cx) => {
      try {
        const r = await exec(this.cli.node, [this.cli.cli, "new", name, "--about", about, ...(dir ? ["--dir", dir] : [])], { timeout: 90000 });
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "couldn't hire it").trim().split("\n").pop());
        this.form = false; this.nameIn.set_value(""); this.aboutIn.set_value(""); // the form closes: its boxes go with it (InputState has no blur)
        await this.read(cx);
        const h = (this.hires ?? []).find((x) => x.name === name);
        if (h) this.show(h); // you watch it say hello
      } catch (e) { this.formError = String(e?.message ?? e).replace(/^hire: /, ""); }
      this.busy = false; cx.notify();
    });
  }

  show(h) {
    if (h.space) run("space.select", { id: h.space });
    if (h.tab) run("tab.select", { id: h.tab });
  }

  render(cx) {
    const t = theme();
    const list = this.hires ?? [];
    const byTab = new Map(agents().map((a) => [a.tab, a]));
    const shownTab = focused()?.tab; // the tab on screen: a sleeping hire has no agent, only its card
    const views = byPriority(list.map((h) => ({ h, st: statusOf(h, byTab.get(h.tab)) })));
    const working = views.filter((v) => v.st.tone === "working" || v.st.tone === "blocked").length;
    const toneColor = { asleep: t.dim, awake: t.muted, working: t.working, blocked: t.blocked };

    const header = h_flex().px(16).pt(10).h(32).flex_none().items_center().gap(8)
      .child(div().text_size(12.5).text_color(t.muted).child("Hires"))
      .child(div().flex_1().text_size(11.5).text_color(t.dim).child(list.length ? `${list.length}${working ? ` · ${working} working` : ""}` : ""))
      .child(div().id("hire-sort").px(6).h(22).flex().items_center().rounded(6).cursor_pointer().text_size(11.5).text_color(t.dim)
        .hover((x) => x.bg(t.hover)).on_click((_e, cx) => { this.sort = this.sort === "priority" ? "grouped" : "priority"; cx.notify(); })
        .child(this.sort === "priority" ? "Priority" : "Grouped"))
      .child(div().id("hire-new").px(8).h(22).flex().items_center().rounded(6).cursor_pointer().text_size(12).text_color(t.foreground)
        .bg(this.form ? t.selected : t.background + "00").hover((x) => x.bg(t.hover))
        .on_click((_e, cx) => { this.form = !this.form; if (this.form) this.nameIn.focus(); cx.notify(); }).child(this.form ? "Cancel" : "+ Hire"));
    const field = (st) => Input.new(st).w_full().h(30).px(10).rounded(7).border_1().border_color(t.border).bg(t.background).text_size(12.5).text_color(t.foreground);
    const form = v_flex().mx(8).my(3).p(10).gap(7).rounded(10).border(1).border_color(t.input).bg(t.hover)
      .child(field(this.nameIn)).child(field(this.aboutIn))
      .child(h_flex().gap(8).items_center()
        .child(div().id("hire-go").px(12).h(28).flex().items_center().rounded(7).cursor_pointer().bg(t.accent).text_color(t.background).text_size(12.5).font_semibold()
          .on_click((_e, cx) => this.hireNew(cx)).child(this.busy ? "Hiring…" : "Hire"))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(this.formError ? t.blocked : t.dim)
          .child(this.formError ?? (this.form ? `Works in ${(this.folder() ?? "~").replace(/^.*\/(?=[^/]+$)/, "")}. It says hello, then sleeps.` : ""))));

    const card = ({ h, st }) => {
      const asleep = st.tone === "asleep";
      const face = (asleep ? h.face?.brightRel ?? h.face?.asleepRel : h.face?.awakeRel) ?? h.face?.awakeRel;
      const selected = Boolean(h.tab) && h.tab === shownTab;
      const busy = st.tone === "working" || st.tone === "blocked";
      const title = byTab.get(h.tab)?.title;
      // while you were away: what woke it and where it left off, until a day has passed
      const away = !busy && h.away;
      const second = away ? `Woke ${away.when} · ${away.why}` : h.about || "—";
      const third = busy ? (title && title !== h.name ? title : "Working on what woke it")
        : away ? away.did || h.next || "" : h.next ?? (h.why || "Wakes when someone writes to it");
      const alarmLine = !busy && !away && Boolean(h.next);
      return h_flex().id(`hire-${h.name}`).mx(8).my(3).h(CARD_H).flex_none().px(10).gap(11).items_center()
        .rounded(10).border(1).border_color(selected ? h.color + "88" : t.border)
        .bg(selected ? h.color + "1f" : t.background + "00")
        .cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click(() => this.show(h))
        .child(div().relative().size(FACE).flex_none()
          .child(face ? image(face).size(FACE) : div().size(FACE))
          .when(asleep, (el) => el.child(div().absolute().right(-6).top(-9).text_size(13).font_semibold().text_color(h.color)
            .loop("opacity", { from: 0.35, to: 1, period: 2400 }).child("z")))
          .when(st.tone === "blocked", (el) => el.child(div().absolute().right(-3).top(-3).size(10).rounded_full().bg(t.blocked)
            .loop("opacity", { from: 0.35, to: 1, period: 700 }))))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(h_flex().min_w(0).gap(7).items_center()
            .child(div().flex_none().truncate().text_size(13.5).font_semibold().text_color(t.foreground).child(h.name))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(toneColor[st.tone] ?? t.dim).child(st.word))
            .child(div().flex_none().text_size(11).text_color(t.dim).child(h.ago || "")))
          .child(div().min_w(0).truncate().text_size(12).text_color(away ? h.color : t.muted).child(second))
          .child(h_flex().min_w(0).gap(5).items_center()
            .when(alarmLine, (el) => el.child(svg("mods/hire-card/alarm.svg").size(12).flex_none().text_color(h.color)))
            .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(third))));
    };

    const groupRow = (g, vs) => {
      const open = this.open.has(g);
      const busy = vs.filter((v) => v.st.tone === "working").length, needs = vs.filter((v) => v.st.tone === "blocked").length;
      const bits = [String(vs.length), busy ? `${busy} working` : "", needs ? `${needs} need you` : ""].filter(Boolean).join(" · ");
      return h_flex().id(`hire-group-${g}`).mx(8).my(3).h(30).flex_none().px(10).gap(8).items_center()
        .rounded(8).border(1).border_color(t.border).cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { if (open) this.open.delete(g); else this.open.add(g); cx.notify(); })
        .child(div().flex_none().text_size(11).text_color(t.dim).child(open ? "▾" : "▸"))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(t.foreground).child(g))
        .child(div().flex_none().text_size(11.5).text_color(needs ? t.blocked : t.dim).child(bits));
    };

    const root = v_flex().id("hire-roster").size_full().overflow_y_scrollbar().pb(6).child(header).when(this.form, (el) => el.child(form));
    if (this.error && !this.hires) return root.child(div().px(16).text_size(12).text_color(t.dim).child(this.error));
    if (this.hires && !list.length && !this.form) return root.child(div().px(16).text_size(12).text_color(t.dim).child("No hires yet. + Hire makes your first one."));
    const groups = new Map();
    for (const v of views) if (v.h.group) (groups.get(v.h.group) ?? groups.set(v.h.group, []).get(v.h.group)).push(v);
    if (!groups.size || this.sort === "priority") return root.children(views.map(card));
    const rows = views.filter((v) => !v.h.group).map(card);
    for (const [g, vs] of groups) {
      rows.push(groupRow(g, vs));
      if (this.open.has(g)) rows.push(...vs.map(card));
    }
    return root.children(rows);
  }
}
