// The card of a sleeping hire (herdr-hires). It takes the hire's tab while it sleeps: no process,
// just who it is, what it waits for, what wakes it and where it left off. Its message box has the keyboard as soon as you
// open the tab: Enter sends what you wrote and wakes it (empty: just wakes it), ↑ shows its last screen. The data comes from `hire card <name> --json`.
// In a space of another machine (the app shows every machine it reaches) its hire lives in that machine's store: the
// card finds which machine and runs `hire on <machine> …` there (#50).
// An external hire (one that runs outside Herdr, `hire attach --external`) keeps this card as its whole tab: where it
// runs, whether it runs, what it is doing and its last words, with Start (Enter), Stop (s) and its conversation (h).
import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { theme, exec, appHome, props, nextCommand, readTextFile, watchFolder, run, settings, panes, machines, focused } from "herdr";
import { keyAction } from "./keys.js";
import { locate, hireArgs, splitArgv, inFocus } from "./where.js";

const REFRESH_MS = 20000;
const SETTLE_MS = 1500; // a change in the store: read once it settles (the daemon writes every tick; one read per change was 5 a second per card)
const ASK_MS = 30000; // a `hire tell` or `hire wake` that hasn't answered by then failed (#38)
const HERE_MS = 300; // how often it looks whether you left its pane or came back
const WAKE_MS = 60000; // the tell went in and this card is still here: by then the hire should be waking (#38)

export default class HireCard extends View {
  init(p, cx) {
    this.name = (p ?? props() ?? {}).name;
    this.data = null;
    this.error = null;
    this.waking = false;
    this.on = undefined; // the machine its hire lives on: null this one, a name another one, undefined not known yet
    this.askMs = ASK_MS;
    this.wakeMs = WAKE_MS;
    this.h = cx.focus_handle();
    // the message box: what you write wakes it with your message, and it answers you right here in its tab
    this.input = InputState.new({ placeholder: `Write to ${this.name ?? "it"}…` });
    this.input.on("submit", (_e, cx) => this.send(cx));
    this.input.on("change", (_e, cx) => cx.notify()); // its button says what Enter does now: wake it, or send
    this.input.on("focus", () => { this.typing = true; });
    this.input.on("blur", () => { this.typing = false; });
    cx.spawn(async (cx) => {
      this.cli = await this.findCli();
      await this.read(cx);
      // this machine's store changed: news for a hire of this machine (one of another machine is read on the timer)
      if (this.cli?.home) for (;;) { await watchFolder(this.cli.home); await cx.sleep(SETTLE_MS); if (!this.on) await this.read(cx); }
    });
    cx.timer.every(HERE_MS, () => this.arrive());
    cx.timer.every(REFRESH_MS, (cx) => cx.spawn(async (cx) => this.read(cx)));
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if (c === "focus") this.takeKeyboard();
        else if (c === "wake") this.wake(cx);
        cx.notify();
      }
    });
  }

  /** Its pane has the keyboard: you are in its message box, so typing writes to it and Enter wakes it. */
  takeKeyboard() {
    const x = this.data?.external;
    if (x && !x.canTell) this.h.focus(); // an external hire with no way to get messages has no box
    else this.input.focus();
  }

  /** Herdr sends "focus" when `pane.go` moves onto a mod pane, not when you open its tab with a click: the card looks
   * for itself. Only on arriving: whoever takes the keyboard while you stay here (search, Asks) keeps it. */
  arrive() {
    const here = Boolean(this.data?.tab) && inFocus(this.on, this.data.tab, { focused: focused(), panes: panes() });
    if (here && !this.here) this.takeKeyboard();
    this.here = here;
  }

  async findCli() {
    try { return JSON.parse((await readTextFile(`${appHome()}/data/hires/cli.json`)) ?? "null"); } catch { return null; }
  }

  async hire(args) {
    if (!this.cli) throw new Error("hire isn't set up: run `hire setup`");
    return exec(this.cli.node, hireArgs(this.cli, this.on, args), { timeout: 60000 });
  }

  /** `hire tell|wake`, with a deadline of its own: an exec that never settles must not leave «Waking up…» for ever. */
  async ask(cx, args) {
    if (!this.cli) throw new Error("hire isn't set up: run `hire setup`");
    const late = cx.sleep(this.askMs).then(() => null, () => null);
    const r = await Promise.race([exec(this.cli.node, hireArgs(this.cli, this.on, args), { timeout: this.askMs }), late]);
    if (!r) throw new Error(`hire ${args[0]} didn't answer in ${Math.round(this.askMs / 1000)} s`);
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || `hire ${args[0]} failed`).trim().split("\n").pop());
    return r;
  }

  async read(cx) {
    if (!this.name) { this.error = "no hire name in this card's props"; cx.notify(); return; }
    try {
      if (this.on === undefined) await this.find();
      else {
        const d = await this.cardOn(this.on);
        if (d.missing && this.on) { this.on = undefined; await this.find(); } // gone from that machine: look again
        else { this.data = d; this.error = null; }
      }
    } catch (e) { this.error = String(e?.message ?? e); }
    cx.notify();
  }

  /** Its card as `on` (null: this machine) has it; throws when that machine doesn't answer. */
  async cardOn(on) {
    if (!this.cli) throw new Error("hire isn't set up: run `hire setup`");
    const r = await exec(this.cli.node, hireArgs(this.cli, on, ["card", this.name]), { timeout: 60000 });
    if (r.code !== 0) throw new Error((r.stderr || r.stdout || "hire card failed").trim().split("\n").pop());
    return JSON.parse(r.stdout);
  }

  /** Which machine its hire lives on: this one first, then those showing a hire card. Nobody has it: forgotten,
   * unless a machine didn't answer (then it isn't known yet, and the next read looks again). */
  async find() {
    const names = machines().map((m) => m.name).filter(Boolean);
    const r = await locate(this.name, { panes: panes(), names, card: (on) => this.cardOn(on) });
    if (r.data) { this.on = r.on; this.data = r.data; this.error = null; return; }
    const down = r.down.filter((d) => d.on);
    if (down.length) {
      this.error = `${down.map((d) => d.on).join(", ")} isn't answering, so ${this.name} isn't found yet; this card looks again by itself (${down[0].error})`;
      return;
    }
    if (r.down.length) throw new Error(r.down[0].error); // this machine's own hire failed: say why, as before
    this.on = undefined;
    this.data = { missing: true, name: this.name };
    this.error = null;
  }

  wake(cx) {
    this.act(cx, ["wake", this.name]);
  }

  send(cx) {
    const text = this.input.value().trim();
    if (!text) { this.wake(cx); return; } // Enter in an empty box wakes it by hand
    this.act(cx, ["tell", this.name, text], text);
  }

  // Send and wake. «Waking up…» lasts until the hire's terminal takes this pane (the motor closes the card). Every
  // other way out ends in a visible error, with what you wrote back in the box when it didn't go in (#38).
  act(cx, args, text = "") {
    if (this.waking || this.data?.missing) return;
    this.waking = true;
    this.failed = null; // its own field: every read of the store clears `error`
    const fail = (e, back = true) => {
      this.failed = String(e?.message ?? e);
      this.waking = false;
      if (text && back) this.input.set_value(text);
    };
    try {
      if (text) { this.input.set_value(""); this.h.focus(); } // the keyboard leaves the box (InputState has no blur)
      cx.spawn(async (cx) => {
        try {
          const r = await this.ask(cx, args);
          if (this.data?.external) { this.waking = false; await this.read(cx); } // it went through its tell / start command
          else {
            cx.notify();
            await cx.sleep(this.wakeMs);
            if (!this.waking) return;
            await this.read(cx); // still here: the hire's terminal didn't take this pane
            // asleep with the message still waiting (a wake by hand: just asleep); delivered and asleep again is fine
            const d = this.data ?? {};
            if (this.waking && !["waking", "awake", "falling"].includes(d.state) && (!text || d.waiting > 0)) {
              const said = (r.stdout || "").trim().split("\n").pop();
              fail(new Error(`${this.name} is still asleep after ${Math.round(this.wakeMs / 1000)} s${said ? ` (hire said: ${said})` : ""}`), false);
            } else this.waking = false;
          }
        } catch (e) { fail(e); }
        try { cx.notify(); } catch { /* the hire's terminal took this pane: the card is gone */ }
      });
    } catch (e) { fail(e); }
    cx.notify();
  }

  stop(cx) {
    if (!this.data?.external?.canStop || this.stopping) return;
    this.stopping = true;
    this.error = null;
    cx.spawn(async (cx) => {
      try {
        const r = await this.hire(["stop", this.name]);
        if (r.code !== 0) throw new Error((r.stderr || r.stdout || "couldn't stop it").trim().split("\n").pop());
        await this.read(cx);
      } catch (e) { this.error = String(e?.message ?? e); }
      this.stopping = false;
      cx.notify();
    });
  }

  history() {
    if (!this.cli) return;
    run("pane.split", { direction: "down", argv: splitArgv(this.cli, this.on, ["history", this.name, "--turns", "30"]) });
  }

  screen() {
    if (!this.cli) return;
    run("pane.split", { direction: "down", argv: splitArgv(this.cli, this.on, ["screen", this.name]) });
  }

  key(e, cx) {
    const x = this.data?.external;
    if (!x && e?.keystroke === "up" && !this.input.value()) { this.screen(); return; } // like a shell: up, what it did before
    if (this.typing) return; // the box has the keyboard: its own keys, Enter included, are its
    const a = keyAction(e, { external: Boolean(x) });
    if (a === "wake") this.wake(cx);
    else if (a === "type") { this.input.focus(); this.input.replace(e.key_char); }
    else if (a === "stop") this.stop(cx);
    else if (a === "history") this.history();
    cx.notify();
  }

  render(cx) {
    const t = theme();
    const d = this.data;
    // on_size_change reports window px; what we draw is in zoomed px, so a zoomed-in Herdr (1.3 on André's Mac) needs the division
    const zoom = Number(settings()?.zoom) || 1;
    const W = (this.size?.width ?? 0) / zoom, H = (this.size?.height ?? 0) / zoom;
    const root = div().id("hire-card").size_full().overflow_y_scrollbar().bg(t.background).text_color(t.foreground)
      .on_size_change((size, cx) => {
        if (Math.abs((this.size?.height ?? 0) - size.height) > 4 || Math.abs((this.size?.width ?? 0) - size.width) > 4) { this.size = size; cx.notify(); }
      })
      .track_focus(this.h).on_key_down((e, cx) => this.key(e, cx));
    const text = (s, c, size = 13) => div().text_size(size).text_color(c ?? t.foreground).child(s);
    if (!d) return root.child(div().p(24).child(text(this.error ?? "…", this.error ? t.blocked : t.dim)));
    if (d.missing) return root.child(div().p(24).child(text(`${this.name} was forgotten. Close this pane whenever you like.`, t.dim)));

    const color = d.color ?? t.accent;
    const wide = W >= 860;
    const label = (s) => div().text_size(10.5).font_semibold().text_color(t.dim).child(s);
    const section = (title, body) => v_flex().gap(7).child(label(title)).child(body);
    const icon = (file, c) => div().size(24).flex_none().rounded(6).bg(t.hover).flex().items_center().justify_center()
      .child(svg(`mods/hire-card/${file}.svg`).size(14).text_color(c));
    const chip = (file, body, strong) => h_flex().gap(10).items_center().min_w(0).px(10).py(6).rounded(9).border(1)
      .border_color(t.border).bg(t.background + "00")
      .child(icon(file, strong ? color : t.muted)).child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(t.foreground).child(body));
    const button = (id, s, key, primary, on) => h_flex().id(id).h(34).px(14).gap(8).items_center().rounded(9).cursor_pointer()
      .when(primary, (el) => el.bg(color).text_color("#0B1A2E").font_semibold())
      .when(!primary, (el) => el.bg(t.background + "00").border(1).border_color(t.border).text_color(t.foreground).hover((x) => x.bg(t.hover)))
      .on_click((_e, cx) => { on(cx); cx.notify(); })
      .child(div().text_size(13).child(s)).when(Boolean(key), (el) => el.child(div().text_size(11).opacity(0.65).child(key)));

    // the room: its picture, and the Zzz rising from the hire's head
    const sc = d.scene;
    // the room is the picture: as big as the pane lets it be, the details a narrow column beside it
    const infoW = wide ? Math.min(420, Math.max(320, W * 0.34)) : Math.max(200, Math.min(500, W - 40));
    // narrow (a split pane, a phone-sized window): who it is and the message box first, then a room that leaves them room
    const sceneW = sc ? (wide ? Math.max(260, Math.min(W - infoW - 96, (H - 32) * sc.ratio, 820))
      : Math.max(160, Math.min(W - 40, 420, Math.max(180, H * 0.4) * sc.ratio))) : 0;
    const sceneH = sc ? sceneW / sc.ratio : 0;
    const z = (dx, size, period, rise) => div().absolute().left(dx).top(0).text_size(size).font_semibold().text_color(color)
      .loop("top", { from: 0, to: -rise, period, easing: "ease-in-out" }).loop("opacity", { from: 0.15, to: 1, period: period / 2 }).child("z");
    const x = d.external; // runs outside Herdr: no Zzz while it runs
    const room = sc && div().relative().w(sceneW).h(sceneH).flex_none()
      .child(image(sc.rel).absolute().left(0).top(0).w(sceneW).h(sceneH))
      .when(!this.waking && !["waking", "awake", "stopped"].includes(d.state) && !(x && x.running !== false), (el) => el.child(div().absolute().left(sc.head[0] * sceneW).top(sc.head[1] * sceneH).w(0).h(0)
        .child(z(0, 18, 2600, 12)).child(z(16, 25, 3200, 16)).child(z(36, 33, 3800, 22))));

    const status = x ? (this.waking ? "Starting…" : this.stopping ? "Stopping…" : x.status)
      : this.waking || d.state === "waking" ? "Waking up…" : d.state === "awake" ? "Awake" : d.state === "stopped" ? "Stopped · Enter resumes it" : d.since ? `Asleep since ${d.since}` : "Asleep";
    const alarms = d.alarms ?? [];
    const lines = d.lines ?? [];
    const head = v_flex().w(infoW).flex_none().gap(14)
      .child(v_flex().gap(8)
        .child(h_flex().flex_wrap().gap(12).items_center()
          .child(div().text_size(26).font_semibold().child(d.name))
          .child(div().px(10).py(3).rounded(999).bg(color + "24").border(1).border_color(color + "55").text_size(12).text_color(t.foreground).child(status)))
        .when(Boolean(d.about), (el) => el.child(text(d.about, t.muted, 13.5)))
        .when(Boolean(this.on), (el) => el.child(text(`Lives on ${this.on}: it wakes and answers there`, t.dim, 12))))
      // a message box: for an external hire only when it has a way to get messages (its tell command)
      .when(!x || x.canTell, (el) => el.child(h_flex().gap(8).items_center()
        .child(Input.new(this.input).flex_1().min_w(0).h(40).px(12).rounded(10).border_1().border_color(color + "88").bg(color + "10").text_size(13.5).text_color(t.foreground))
        .child(button("hire-send", x || this.input.value().trim() ? "Send" : d.state === "stopped" ? "Resume" : "Wake", "⏎", true, (cx) => this.send(cx)))));
    const rest = v_flex().w(infoW).flex_none().gap(14)
      .when(Boolean(x), (el) => el.child(section("RUNS OUTSIDE HERDR", v_flex().gap(6)
        .child(text(x.where, t.foreground, 13.5))
        .when(Boolean(x.twin), (y) => y.child(text(`Also open in Herdr (${x.twin}): two copies of one agent. Close one.`, t.blocked, 12.5)))
        .when(Boolean(x.lastError), (y) => y.child(text(x.lastError, t.blocked, 12.5))))))
      .when(Boolean(x?.said), (el) => el.child(section(`LAST SAID${x.saidAt ? ` · ${x.saidAt}` : ""}`,
        div().px(12).py(9).rounded(8).bg(color + "10").border(1).border_color(color + "40").text_size(12.5).text_color(t.muted).child(x.said))))
      .when(!x && (Boolean(d.why) || lines.length > 0), (el) => el.child(section("WAITING FOR", v_flex().gap(4)
        .when(Boolean(d.why), (x) => x.child(text(d.why, t.foreground, 13.5)))
        // lines a layer above leaves in card/<name>.txt (who it listens to, on which channel, what is pending)
        .children(lines.map((l) => text(l, t.muted, 12.5)))
        .when(d.moreLines > 0, (x) => x.child(text(`and ${d.moreLines} more`, t.dim, 12))))))
      .when(Boolean(x) && lines.length > 0, (el) => el.child(section("LISTENS TO", v_flex().gap(4)
        .children(lines.map((l) => text(l, t.muted, 12.5))))))
      .when(!x || alarms.length > 0 || x.canTell, (el) => el.child(section(x ? "REACHES IT" : "WAKES WHEN", v_flex().gap(6)
        .children(alarms.map((a) => chip("alarm", `${a.at}${a.text ? ` · ${a.text}` : ""}`, true)))
        .when(!x || x.canTell, (y) => y.child(chip("mail", x ? "Someone writes to it, here or with hire tell" : "Someone writes to it, here or from another hire", false)))
        .when(Boolean(d.webhook), (y) => y.child(chip("bolt", `A webhook hits · POST ${d.webhook}`, false))))))
      .when(!x && Boolean(d.note), (el) => el.child(section("LEFT OFF AT",
        div().px(12).py(9).rounded(8).bg(color + "10").border(1).border_color(color + "40").text_size(12.5).text_color(t.muted).child(d.note))))
      .when(!x && d.waiting > 0, (el) => el.child(text(`${d.waiting} message${d.waiting === 1 ? "" : "s"} waiting: waking up…`, t.working)))
      .when(Boolean(x) && d.waiting > 0, (el) => el.child(text(`${d.waiting} message${d.waiting === 1 ? "" : "s"} not taken by its tell command yet`, t.working)))
      .when(Boolean(this.failed), (el) => el.child(text(this.failed, t.blocked)))
      .when(Boolean(this.error), (el) => el.child(text(this.error, t.blocked)))
      .when(!x, (el) => el.child(h_flex().gap(10)
        .child(button("hire-screen", "See its last screen", "↑", false, () => this.screen())))
        .child(text("Asleep: no process, zero tokens. Its whole conversation comes back when it wakes.", t.dim, 11.5)))
      .when(Boolean(x), (el) => el.child(h_flex().gap(10)
        .when(x.canStart && x.running !== true, (y) => y.child(button("hire-start", "Start", x.canTell ? "" : "⏎", !x.canTell, (cx) => this.wake(cx))))
        .when(x.canStop && x.running !== false, (y) => y.child(button("hire-stop", "Stop", "s", false, (cx) => this.stop(cx))))
        .child(button("hire-history", "Read its conversation", "h", false, () => this.history())))
        .child(text("It runs in its own harness: Herdr shows it and never opens a second copy of it.", t.dim, 11.5)));

    const body = wide
      // the room stays centered in the pane; the text beside it scrolls when the pane is short
      ? h_flex().w_full().min_h(H).items_center().justify_center().gap(40).px(28).py(24).when(Boolean(room), (el) => el.child(room))
        .child(v_flex().w(infoW).flex_none().gap(14).child(head).child(rest))
      : v_flex().w_full().items_center().gap(16).px(20).py(18).child(head).when(Boolean(room), (el) => el.child(room)).child(rest);
    return root.child(body);
  }
}
