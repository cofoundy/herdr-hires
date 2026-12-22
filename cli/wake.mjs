// Waking a hire. Ported from cofoundy-toolkit sesiones.py (hc_reabrir, reusar, en_tarjeta, and the `abriendo` part of
// `ciclo`). Three rules:
//   1. One process per session (orch#237): if a terminal already runs it, nothing is opened; the hire is delivered there.
//   2. Claude is resumed with NO message in its argv. The messages stay in the inbox until the woken Claude is ready
//      (idle for hc, or for a mute terminal: its prompt on screen and its session file), and only then are typed in
//      and marked delivered: a `--resume` that dies loses nothing.
//   3. Where: beside its card (same tab); else in the tab its Claude left a shell in; else in its card's tab without
//      the app (closed or busy, #69); else, with no card, in its own tab if it is still there (a session adopted
//      asleep, its card closed by the layer); else in the space `place_cmd`
//      names (found by name, or made with that name); else its own space; else a new one. Never focused.
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as H from "./herdr.mjs";
import * as RD from "./ready.mjs";
import * as TW from "./twin.mjs";
import * as SG from "./sign.mjs";
import * as DL from "./deliver.mjs";
import * as A from "./actions.mjs";
import { Oops } from "./oops.mjs";
import * as ID from "./identity.mjs";
import * as CP from "./copies.mjs";
import * as AT from "./attention.mjs";

export const ABRIR_S = 180; // a woken Claude not ready after this long: its reason goes on `opening.problem` (the
// message waiting that long is attention's "stuck", which tells the person: one owner for that notice)
export const REOPEN_MAX = 3; // its Claude ended this many times while opening: no more reopening by itself

export class Elsewhere extends Oops {
  constructor(msg) { super(msg); this.elsewhere = true; }
}

const need = (name) => {
  const f = store.load().hires[name];
  if (!f) throw new Oops(`hire: nobody is called "${name}"`);
  return f;
};

/** The space name the layer's `place_cmd` gives for this hire, or null. */
export function placeName(sys, f, cfg = store.config()) {
  if (!cfg.place_cmd) return null;
  const r = sys.exec("/bin/sh", ["-c", `${cfg.place_cmd} "$1"`, "sh", f.name], { timeout: 10_000 });
  const name = r.code === 0 ? r.stdout.split("\n").map((s) => s.trim()).find(Boolean) : null;
  if (!name) A.log(`${f.name}: place_cmd gave no space (${(r.stderr || "").trim().slice(0, 120)})`);
  return name || null;
}

function renameTab(sys, tab, name) {
  if (tab && name) H.appDo(sys, "tab.rename", { id: tab, name });
}

/** Open the hire's Claude (or find the one already running it). → the terminal. Throws Elsewhere if its session runs
 * outside Herdr. The hire is left "waking" with `opening` until the daemon's opening step sees it ready. */
export function wakeHire(sys, name, now = new Date()) {
  const f = need(name);
  const tw = TW.twinOf(sys, f.session);
  if (tw?.pid) {
    store.update((d) => { if (d.hires[name]) d.hires[name].lastError = `its session runs outside Herdr (pid ${tw.pid}): not opening a second one`; });
    throw new Elsewhere(`hire: ${name}'s session already runs outside Herdr (pid ${tw.pid}); not opening a second one`);
  }
  if (tw?.live && tw.terminal === f.terminal && f.prevState === "awake") { // `hire wake` on one that is awake: nothing to do
    store.update((d) => { if (d.hires[name]) d.hires[name].state = "awake"; });
    return f.terminal;
  }
  if (tw?.live) return adoptTwin(sys, f, tw.terminal, now);

  const letters = store.waiting(name);
  const env = Object.assign({}, ...letters.map((m) => m.env ?? {}));
  const argv = H.claudeArgv(f, { resume: true, system: R.identityPrompt(f, A.cliRef()), env });
  let t = null, tab = f.tab, space = f.space, fresh = false;
  // its card pane stays on record until Herdr confirms it closed: one left open beside the terminal would squeeze it,
  // and repair closes it on a later pass only if it still knows it is there
  let card = f.card?.pane ? f.card : null;
  if (f.card?.terminal || f.card?.screen) { // a core-only box: its Claude opens in the card's tab; its text card goes,
    // and a card the app of another machine drew there stays on record: that machine closes it (screen.mjs)
    t = H.runInTab(sys, f, argv, { space, tab: f.card.tab ?? tab });
    if (t) { if (f.card.terminal) H.killTerminal(sys, f.card.terminal); tab = f.card.tab ?? tab; }
  }
  if (!t && f.card?.pane && !f.card.screen) {
    const r = H.appDo(sys, "pane.split", { pane: f.card.pane, direction: "right", argv });
    t = r.data?.terminal ?? null;
    if (t) {
      tab = f.card.tab ?? tab;
      const closed = H.appDo(sys, "pane.close", { pane: f.card.pane });
      if (closed.ok) card = null;
      else A.log(`${name}: its card ${f.card.pane} didn't close (${closed.err || "no answer"}); repair closes it`);
    }
  }
  const left = tw?.terminal ?? f.terminal; // its Claude exited and left its shell: the new one takes its place
  if (!t && left) {
    const place = H.placeOf(sys, left);
    if (place) {
      t = H.appDo(sys, "pane.split", { pane: place.pane, direction: "right", argv }).data?.terminal ?? null;
      if (t) { H.killTerminal(sys, left); tab = place.tab; space = place.space; }
    } else if (H.appClosed(sys)) { // no app to say where it is: its labels do. Left alive, its person could resume the
      // same session in it: two Claudes on one conversation
      const at = H.hcGet(sys, left)?.labels ?? {};
      if (at["herdr.space"] && at["herdr.tab"]) {
        t = H.runInTab(sys, f, argv, { space: at["herdr.space"], tab: at["herdr.tab"] });
        if (t) { H.killTerminal(sys, left); tab = at["herdr.tab"]; space = at["herdr.space"]; }
      }
    }
  }
  if (!t && f.card?.pane && f.card.tab && !f.card.screen) { // the app didn't split it (closed here, or busy): herdr-core
    // opens it in the card's tab all the same, where its person is looking, unless the app says that tab is gone. The
    // card stays on record: repair closes it, or the screen of the machine showing this one (screen.mjs)
    const app = H.appLs(sys); // read once: an app that answers now and not a moment later isn't «that tab is gone»
    const sp = app ? H.spaceOfTab(sys, f.card.tab, space, app) : space;
    t = sp ? H.runInTab(sys, f, argv, { space: sp, tab: f.card.tab }) : null;
    if (t) { tab = f.card.tab; space = sp; }
  }
  if (!t && !f.card?.pane && f.tab && H.tabName(sys, f.tab) != null) { // its tab is still there with no card (adopted asleep): in it,
    space = H.spaceOfTab(sys, f.tab, f.space) ?? f.space; // in the space that tab is in, never a stale one (Herdr would make it)
    t = H.runInTab(sys, f, argv, { space, tab: f.tab });
    if (!t) throw new Oops(`hire: couldn't wake ${name} (Herdr didn't start the terminal)`);
  }
  if (!t) { // its tab is gone: a new tab in the space it lives in
    const named = placeName(sys, f);
    const app = H.appLs(sys);
    const found = named && app ? H.spaceNamed(sys, named, app) : null;
    // its own space, even with the app not answering (#410, #416): with no list to look `named` up in, a new space would
    // be a second home, and the one on record from then on
    const home = !app ? space ?? null : named ? null : ID.homeSpace(sys, f, space);
    const keep = Boolean(home);
    space = found?.id ?? home ?? H.newId("sp");
    tab = H.newId("tb");
    t = H.runInTab(sys, f, argv, { space, tab });
    if (!t) throw new Oops(`hire: couldn't wake ${name} (Herdr didn't start the terminal)`);
    H.waitForTab(sys, tab);
    if (!found && !keep) H.appDo(sys, "space.rename", { id: space, name: named || name });
    fresh = true;
  } else {
    sys.exec("hc", ["label", t, `hire.name=${name}`, `hire.session=${f.session}`]);
  }
  renameTab(sys, tab, fresh ? name : SG.awakeName(f, H.tabName(sys, tab)));
  const attempts = f.opening && !f.opening.failed ? (f.opening.attempts ?? 0) + 1 : 1; // a wake by hand starts the count again
  store.update((d) => Object.assign(d.hires[name], {
    state: "waking", terminal: t, card, tab, space, wakingSince: now.toISOString(),
    opening: { terminal: t, at: now.toISOString(), attempts }, lastError: null, sign: null,
  }));
  A.paintLive();
  A.log(`${name}: opening in ${t} (${letters.length} message(s) wait for it to be ready${Object.keys(env).length ? `; env ${Object.keys(env).join(",")}` : ""})`);
  return t;
}

/** Its session already runs in a terminal (a person or another tool resumed it): that one is the hire now. */
function adoptTwin(sys, f, terminal, now) {
  H.closeCard(sys, f.card);
  const place = H.placeOf(sys, terminal) ?? {};
  sys.exec("hc", ["label", terminal, `hire.name=${f.name}`, `hire.session=${f.session}`]);
  if (place.tab) renameTab(sys, place.tab, SG.awakeName(f, H.tabName(sys, place.tab)));
  store.update((d) => Object.assign(d.hires[f.name], {
    state: "waking", terminal, card: null, tab: place.tab ?? f.tab, space: place.space ?? f.space, wakingSince: now.toISOString(),
    opening: { terminal, at: now.toISOString(), attempts: f.opening?.attempts ?? 0, twin: true }, lastError: null, sign: null,
  }));
  A.paintLive();
  A.log(`${f.name}: its session already runs in ${terminal}; delivering there, not opening another`);
  return terminal;
}

/** One pass over a hire that is opening: deliver when its Claude is ready; reopen (never a twin) if it died;
 * stuck after ABRIR_S. → log lines */
export function openingStep(sys, name, now = new Date()) {
  const f = store.load().hires[name];
  const op = f?.opening;
  if (!op) return [];
  let look = RD.liveState(sys, op.terminal, f.session);
  // the daemon's own «not delivered» mark landed before this Claude was ready: it steps aside, as in deliver.mjs (#44)
  if (look.state === "blocked" && AT.yieldMark(sys, op.terminal)) look = { ...look, state: "idle" };
  if (look.state === "idle") {
    const msgs = store.waiting(name, { now });
    if (!DL.deliverNow(sys, { ...f, terminal: op.terminal }, msgs, { wake: true, reported: look.reported, turn: look.turn, now })) {
      return stuckIf(sys, f, now, "its Claude is ready but the message didn't go in");
    }
    // what woke it, for the sidebar's "while you were away": the first message says who or what
    const first = msgs[0];
    const lastWake = { at: now.toISOString(), kind: first?.kind ?? "hand", from: first?.from ?? null, text: first ? R.oneLine(first.text, 120) : "" };
    store.update((d) => Object.assign(d.hires[name], {
      state: "awake", opening: null, wokeAt: now.toISOString(), lastWake, why: "", lastNote: f.note || f.lastNote || "", note: "", lastError: null,
    }));
    A.paintLive();
    return [`${name}: awake in ${op.terminal}, ${msgs.length} message(s) delivered`];
  }
  if (look.state === "gone" || look.state === "shell") {
    const tw = TW.twinOf(sys, f.session, { except: op.terminal });
    if (tw?.live) { adoptTwin(sys, f, tw.terminal, now); return [`${name}: its session runs in ${tw.terminal}; delivering there`]; }
    if (tw?.pid) return stuckIf(sys, f, now, `its session runs outside Herdr (pid ${tw.pid})`, true);
    if ((op.attempts ?? 1) >= REOPEN_MAX) {
      store.update((d) => { const x = d.hires[name]; if (x) Object.assign(x, { opening: { ...op, failed: true } }); });
      return stuckIf(sys, f, now, `its Claude ended ${op.attempts} times while waking`, true);
    }
    if (op.failed) return [];
    try {
      store.update((d) => { if (d.hires[name]) d.hires[name].terminal = look.state === "shell" ? op.terminal : null; });
      const t = wakeHire(sys, name, now);
      return [`${name}: its Claude ended before it was ready; opening again in ${t} (messages kept)`];
    } catch (e) {
      return stuckIf(sys, f, now, `couldn't open it again: ${e.message}`, true);
    }
  }
  if (look.state === "blocked") { // Claude Code asks to copy a session another account started: the person's consent, never typed
    const r = sys.exec("hc", ["read", op.terminal, "--lines", "0"], { timeout: 4000 });
    if (r.code === 0 && CP.ACCOUNT.test(r.stdout.slice(-4000))) return stuckIf(sys, f, now, CP.ACCOUNT_REASON, true);
    const ask = r.code === 0 ? resumeScreen(r.stdout) : null;
    if (ask && op.summary) return stuckIf(sys, f, now, RESUME_REASON, true);
    if (ask) {
      store.update((d) => { const x = d.hires[name]; if (x?.opening) x.opening = { ...x.opening, summary: now.toISOString() }; });
      sys.exec("hc", ["keys", op.terminal, ask.option]);
      sys.sleep(800);
      const after = RD.readScreen(sys, op.terminal);
      if (after != null && resumeScreen(after)?.cursor) sys.exec("hc", ["keys", op.terminal, "enter"]);
      return [`${name}: Claude Code asked how to resume its long session; chose «Resume from summary»`];
    }
  }
  return stuckIf(sys, f, now, `not ready after ${ABRIR_S} s (${look.state})`);
}

// Measured 2026-12-08 (tests/fixtures/resume-summary.txt): `claude --resume` of a long session asks «This session is
// 2h 51m old and 357.4k tokens … ❯ 1. Resume from summary (instant, recommended) / 2. Resume full session as-is /
// 3. Don't ask again · Enter to confirm». The wake opened it with nobody at the tab, so the wake answers, once:
// Claude Code's own recommendation, the one that spends least of the person's usage. «Don't ask again» changes the
// person's settings: never typed.
const RESUME_ASK = /Resuming the full session uses a lot of your usage limits/g;
const RESUME_SUMMARY = /^\s*(❯\s*)?(\d)\.\s+Resume from summary\b/m;
export const RESUME_REASON = "Claude Code asks whether to resume its long session from a summary and my choice didn't take: choose one in its tab";

/** The resume-from-summary question open at the bottom of a screen → {option, cursor}; null unless it is exactly that. */
export function resumeScreen(text) {
  const tail = String(text ?? "").slice(-3000);
  let m = null;
  for (const x of tail.matchAll(RESUME_ASK)) m = x;
  if (!m) return null;
  const menu = tail.slice(m.index);
  const op = menu.match(RESUME_SUMMARY);
  if (!op || !/enter to confirm[^\n]*\s*$/i.test(menu)) return null; // «Enter to confirm» or, since 2.1.34x, «enter to confirm»
  return { option: op[2], cursor: Boolean(op[1]) };
}

/** Past ABRIR_S (or at once with `now_`), why it isn't ready goes on `opening.problem` for `hire ls`; attention's
 * stuck pass notifies the person about the message that hasn't arrived. */
function stuckIf(sys, f, now, why, now_ = false) {
  const since = Date.parse(f.opening?.at ?? now);
  if (!now_ && now - since < ABRIR_S * 1000) return [];
  if (f.opening?.problem === why) return [];
  store.update((d) => { const x = d.hires[f.name]; if (x?.opening) x.opening = { ...x.opening, problem: why, problemAt: now.toISOString() }; });
  return [`${f.name}: not awake yet: ${why}`];
}
