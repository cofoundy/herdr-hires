// Getting waiting messages to a hire: deliver to a live one when it is idle (a busy one gets them when its turn ends),
// wake a sleeping one, all of a burst in one go, at most one delivery per hire per pass. Ported from cofoundy-toolkit
// sesiones.py (entregar, Herdr.puntero, the pending/burst/"on screen" part of `ciclo`: DEBOUNCE_S, VISTA_S).
//   debounce  a sleeping hire waits this many seconds after the first message, so a burst is one wake (per hire
//             `debounce`, else config `debounce_s`; 0 = wake at once, as before). An urgent message skips it.
//   hold      `tell --hold-if-focused S`: if the hire's tab is on screen, the person may be answering already: first a
//             notification, and the message is typed in S seconds later.
//   before_deliver  a command that sees the queue right before it is typed: it drops what the hire already read and
//             joins letters that are about the same thing (batch.mjs).
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as H from "./herdr.mjs";
import * as RD from "./ready.mjs";
import * as AL from "./alarms.mjs";
import { notify } from "./service.mjs";
import * as attention from "./attention.mjs";
import * as A from "./actions.mjs";
import { Oops } from "./oops.mjs";
import * as X from "./external.mjs";
import * as B from "./batch.mjs";

export function debounceOf(f, cfg = store.config()) {
  const v = Number(f.debounce ?? cfg.debounce_s ?? 0);
  return Number.isFinite(v) && v > 0 ? v : 0;
}

/** What is typed into the hire. A plain hire gets the texts as they are (its layer wrote them); a hire gets letters
 * signed with who sent them and, on a wake, why it slept and where it left off. */
export const MAX_TYPED = 4000; // one delivery types this much at most; what doesn't fit goes in the next one

export function compose(f, msgs, { wake = false, now = new Date(), cfg = store.config(), max = MAX_TYPED } = {}) {
  const note = msgs.some((m) => m.kind === "alarm") ? AL.stillSet(f, { now, cfg, plain: f.plain }) : "";
  if (f.plain) {
    const parts = [];
    if (wake && f.note) parts.push(R.oneLine(f.note, 1200));
    for (const m of msgs) parts.push(`${R.oneLine(m.text)}${m.file ? ` (full text: ${m.file})` : ""}`);
    if (note) parts.push(note);
    return R.oneLine(parts.join("\n"), max);
  }
  const text = wake ? R.wakePrompt(f, msgs) : msgs.map(R.letter).join("\n");
  return R.oneLine([text, note].filter(Boolean).join(" "), max);
}

/** Type the messages into the hire's terminal. → true if they arrived (then they move to sent/ with where they went),
 * "read" if it had read them all and there was nothing to type, false to try again in the next pass */
export function deliverNow(sys, f, all, { wake = false, reported = true, turn = null, now = new Date() } = {}) {
  const dialog = () => { // asked before the hook too: a dialog left open all day must not run it on every pass
    const screen = RD.readScreen(sys, f.terminal);
    if (screen == null || !RD.DIALOG.test(screen.slice(-3000))) return false;
    A.log(`${f.name}: a dialog is open, not typing over it`);
    return true;
  };
  const hooked = all.length > 0 && Boolean(B.beforeDeliverCmd(f));
  if (hooked && dialog()) return false;
  const { letters, read } = B.plan(sys, f, all, { now });
  B.dropRead(f, read);
  if (all.length && !letters.length) return "read";
  if (!wake && read.length && !B.anyDue(letters.flatMap((l) => l.of), now)) return false; // what's left waits for its opening
  // a burst longer than one delivery is never cut and marked delivered: the first ones go now, the rest stay waiting
  let go = letters;
  const typed = (max) => compose(f, go.map((l) => l.msg), { wake, now, max });
  while (go.length > 1 && typed(Infinity).length > MAX_TYPED) go = go.slice(0, -1);
  const msgs = go.flatMap((l) => l.of);
  const text = typed(MAX_TYPED);
  if (text) {
    if (dialog()) return false;
    // `--if idle` when hc reports the status: a turn that started since we looked is never cut. hc's `--if` knows only
    // idle and working, so a turn that ended unseen ("done", just as quiet) goes without: with `--if idle` hc refused it
    // on every pass (measured 2026-12-04, t1qd). A mute terminal has no status to compare: its screen said ready.
    let guard = [];
    if (reported) {
      const g = H.hcGet(sys, f.terminal);
      const st = typeof g?.status === "string" ? g.status : g?.status?.state;
      const bg = st === "working" && attention.onlyBackground(g, f.session);
      if ((st === "working" && !bg) || st === "blocked") { A.log(`${f.name}: it started a turn (${st}); next pass`); return false; }
      if (st !== "done" && !bg) guard = ["--if", "idle"]; // hc's `--if idle` refuses a «working» with only background left
    }
    const r = sys.exec("hc", ["send", f.terminal, text, ...guard], { timeout: 90_000, env: H.asEngine() });
    if (r.code !== 0) { A.log(`${f.name}: hc send failed: ${(r.stderr || r.stdout || "").trim()}`); return false; }
  }
  store.done(msgs, { terminal: f.terminal, seq: turn });
  A.log(`${f.name}: delivered ${msgs.length} message(s) to ${f.terminal}`);
  return true;
}

/** Ask before_deliver ahead of a wake or a notice: what it had read leaves the queue. → false when nothing is left to
 * take to it now. */
function unread(sys, f, msgs, now) {
  if (!B.beforeDeliverCmd(f)) return true;
  const { letters, read } = B.plan(sys, f, msgs, { now });
  B.dropRead(f, read);
  return !read.length || B.anyDue(letters.flatMap((l) => l.of), now);
}

/** Get the waiting messages to a hire now if it can take them: deliver, wake, or leave them for the next pass. */
export function reachHire(sys, name, now = new Date()) {
  const db = store.load();
  const f = db.hires[name];
  if (!f) throw new Oops(`hire: nobody is called "${name}"`);
  const msgs = store.waiting(name, { now });
  if (!msgs.length) return { name, did: "nothing" };
  if (f.external) return X.reach(sys, name, now); // runs outside Herdr: through its tell command, never a terminal
  if (f.state === "waking") {
    // an opening wake owns the hire until its Claude is ready (the daemon's opening step delivers); a claim with no
    // terminal yet that is older than WAKING_S crashed, and may be taken over
    const stale = !f.opening && now - Date.parse(f.wakingSince ?? 0) >= A.WAKING_S * 1000;
    if (!stale) return { name, did: "queued", state: "waking" };
  }
  const ls = H.hcLs(sys);
  let st = f.terminal && ls ? R.terminalState(ls[f.terminal]) : "gone";
  if (st === "blocked" && attention.yieldMark(sys, f.terminal)) st = "idle"; // only the "needs you" mark: it steps aside
  let look = null;
  if (f.terminal && ls && (st === "gone" || st === "shell" || st === "idle")) {
    look = RD.liveState(sys, f.terminal, f.session); // hc's row can't tell a mute Claude from a shell, nor a fresh one
    st = look.state === "starting" ? "working" : look.state;
  }
  // its turn closed and only background work is left (hc ls has no records: hc get has)
  if (st === "working" && f.terminal && ls && attention.onlyBackground(H.hcGet(sys, f.terminal), f.session)) st = "idle";
  if (f.state === "waking" || f.state === "asleep" || f.state === "stopped" || (ls && (st === "gone" || st === "shell"))) {
    const first = Date.parse(msgs[0].at);
    const wait = debounceOf(f);
    if (wait && !msgs.some((m) => m.urgent) && now - first < wait * 1000) return { name, did: "queued", state: "debounce" };
    if (!unread(sys, f, msgs, now)) return { name, did: "nothing" }; // it had read it all: no wake for that
    if (!A.claimWake(name, now.getTime())) return { name, did: "queued", state: "waking" };
    try {
      return { name, did: "woke", terminal: A.wake(sys, name, { claimed: true }) };
    } catch (e) {
      if (e?.elsewhere) return { name, did: "queued", state: "elsewhere" };
      throw e;
    }
  }
  if (f.state === "falling") store.update((d) => { d.hires[name].state = "awake"; }); // a message cancels the nap
  if (st !== "idle") return { name, did: "queued", state: st };
  const held = msgs.filter((m) => Number(m.hold) > 0);
  if (held.length) {
    const noticed = held.filter((m) => m.noticedAt);
    if (!noticed.length && f.tab && H.tabInFront(sys, f.tab)) {
      if (!unread(sys, f, msgs, now)) return { name, did: "nothing" };
      notify(sys, `💬 ${f.name} · ${R.oneLine(held[0].text, 160)}`);
      store.mark(held, { noticedAt: now.toISOString() });
      A.log(`${f.name}: on screen, a notice first; delivered in ${Math.max(...held.map((m) => Number(m.hold)))} s`);
      return { name, did: "queued", state: "held" };
    }
    if (noticed.some((m) => now - Date.parse(m.noticedAt) < Number(m.hold) * 1000)) return { name, did: "queued", state: "held" };
  }
  const ok = deliverNow(sys, f, msgs, { reported: look ? look.reported : true, turn: look?.turn ?? ls?.[f.terminal]?.turn ?? null, now });
  if (ok === "read") return { name, did: "nothing" };
  return ok ? { name, did: "delivered", terminal: f.terminal } : { name, did: "queued", state: "retry" };
}
