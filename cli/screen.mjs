// The screen of a core-only box. A box with herdr-core and no app (a server) can't draw a sleeping hire's card: it
// leaves a text terminal in its tab («💤 seo duerme. ⏎ para despertarlo») and can't name its tab or space. The app of
// a machine connected to it shows that box's spaces (their layout lives in the box's herdr-core), so the daemon of
// that machine does it there: on each pass it asks every box it shows `hire on <box> dress --json`, puts the real
// card beside the text one (`herdr-app do` takes the box's ids), and the box records it and ends its text card. When
// the hire wakes on the box, its Claude opens in the same tab and this machine closes the card once it is there.
// A box with its own app dresses its own hires and is left alone, unless that app is closed (#69: it restarted and its
// person looks at it from here): then this machine is its screen too. An older engine there answers no `dress`.
import os from "node:os";
import path from "node:path";
import * as store from "./store.mjs";
import * as H from "./herdr.mjs";
import * as A from "./actions.mjs";
import * as SG from "./sign.mjs";
import * as ON from "./remote.mjs";

const ASK_S = 10; // a box that doesn't answer in 10 s isn't held up for: the daemon's pass goes on
const DOWN_MS = 2 * 60_000; // a box that didn't answer (or has no `dress`) is asked again 2 minutes later
const APP_MS = 10 * 60_000; // a box with its own app is asked again 10 minutes later (it may lose it)
export const CLAIM_S = 60; // a card one screen is putting in is that screen's for a minute (two screens, one card)

// ── on the core-only box (what `hire on <box> dress …` runs there) ──

/** Is a screen (other than `by`) putting this card in right now? */
export const claimed = (card, { by = null, now = new Date() } = {}) =>
  Boolean(card?.dressing?.by && card.dressing.by !== by && now - Date.parse(card.dressing.at ?? 0) < CLAIM_S * 1000);

/** `hire dress --json --by <screen>`: what its hires need from a screen. A sleeping hire with a text card is claimed
 * for that screen (`claimed`), so two screens never put two cards. A box whose app is open says so and nothing else;
 * with it closed, the cards that app drew are the screen's to close (`screen`). */
export function boxView(sys, { by, now = new Date() } = {}) {
  const closed = !A.coreOnly() && H.appClosed(sys);
  if (!A.coreOnly() && !closed) return { coreOnly: false };
  const wants = (f) => f.state === "asleep" && f.card?.terminal && !f.card.pane && !claimed(f.card, { by, now });
  let mine = [];
  if (by && Object.values(store.load().hires).some(wants)) {
    mine = store.update((d) => Object.values(d.hires).filter(wants).map((f) => {
      f.card.dressing = { by, at: now.toISOString() };
      return f.name;
    }));
  }
  const hires = Object.values(store.load().hires).filter((f) => !f.external).map((f) => ({
    name: f.name, state: f.state, dir: f.dir ?? null, space: f.space ?? null, tab: f.tab ?? null, terminal: f.terminal ?? null,
    card: closed && f.card?.pane ? { ...f.card, screen: true } : f.card ?? null, sign: f.sign ?? null, spaceName: f.spaceName ?? null, claimed: mine.includes(f.name),
  }));
  return { coreOnly: true, hires };
}

/** `hire dress <name> --card <pane> --tab <tab> [--current <tab's name>]`: a screen put its card in its tab; its text
 * card ends. → {sign} (what its tab says now), or {closeIt} when it woke meanwhile (the screen takes its card back).
 * `hire dress <name> --closed <pane>`: the screen closed that card (it is awake). */
export function boxDressed(sys, name, { card, tab, current = "", closed, own = false } = {}) {
  if (closed) {
    store.update((d) => { const x = d.hires[name]; if (x?.card?.pane === closed) x.card = null; });
    return { ok: true };
  }
  if (!card) throw new A.Oops("hire dress <name> --card <pane> --tab <tab> | --closed <pane>");
  const r = store.update((d) => {
    const x = d.hires[name];
    if (!x || x.state !== "asleep") return { closeIt: true };
    const old = x.card?.terminal ?? null;
    const sign = SG.signFor(x, { cfg: store.config().sign, current });
    x.card = { pane: card, tab: tab || x.card?.tab || x.tab, ...(own ? {} : { screen: true }) }; // own: drawn by the app of this machine
    x.sign = sign;
    return { sign, old };
  });
  if (r.old) H.killTerminal(sys, r.old);
  if (!r.closeIt) A.log(`${name}: ${own ? "the app" : "a screen"} drew its card ${card}${r.old ? `; its text card ${r.old} ended` : ""}`);
  return r.closeIt ? { closeIt: true } : { sign: r.sign };
}

// ── on the machine with the app ──

/** A space nobody chose: unnamed or named after its folder. */
function passing(sp, f) {
  const name = sp.name || "";
  return !name || name === path.basename(sp.folder || "") || name === path.basename(f.dir || "");
}

const askJson = (sys, m, args) => {
  const r = ON.onMachine(sys, m, args, { timeout: ASK_S });
  if (r.code !== 0) return null;
  try { return JSON.parse(r.stdout); } catch { return null; }
};

/** One pass over the core-only boxes this app shows (`only`: just that one, now). → lines for the daemon's log */
export function screen(sys, { state = {}, now = Date.now(), only = null } = {}) {
  const app = H.appLs(sys);
  if (!app) return [];
  state.skip ??= {};
  const out = [];
  const boxes = [...new Set((app.spaces ?? []).map((s) => s.machine).filter(Boolean))];
  for (const m of boxes) {
    if (only ? m !== only : state.skip[m] > now) continue;
    const v = askJson(sys, m, ["dress", "--json", "--by", os.hostname()]);
    if (!v) { state.skip[m] = now + DOWN_MS; continue; } // not answering, or an engine with no `dress`
    if (!v.coreOnly) { state.skip[m] = now + APP_MS; continue; } // it has its own app: it dresses its own hires
    out.push(...dressBox(sys, m, v.hires ?? [], app, state));
  }
  return out;
}

/** Right after `hire on <m> wake|tell`: its card goes as soon as its Claude is in the tab, as on a machine with the
 * app, instead of at the next pass. Waits only while a woken hire's card is still there (`tries` reads, 1 s apart). */
export function afterWake(sys, m, { tries = 10, wait = 1000 } = {}) {
  const out = [];
  for (let i = 0; i < tries; i++) {
    const state = {};
    out.push(...screen(sys, { only: m, state }));
    if (!state.pending?.length) break;
    sys.sleep(wait);
  }
  return out;
}

/** What `m`'s hires need on this screen, done with `m`'s ids as this app shows them (`<m>/<id>`). */
export function dressBox(sys, m, hires, app, state = {}) {
  state.pending = []; // woken hires whose card waits for their Claude to be in the tab
  const at = (id) => (id ? `${m}/${id}` : null);
  const own = (id) => (String(id ?? "").startsWith(`${m}/`) ? id.slice(m.length + 1) : id);
  const spaces = (app.spaces ?? []).filter((s) => s.machine === m);
  const tabOf = (id) => {
    for (const sp of spaces) for (const tb of sp.tabs ?? []) if (tb.id === id) return { sp, tb };
    return null;
  };
  const renameTab = (tb, name) => { if (name && tb.name !== name) { H.appDo(sys, "tab.rename", { id: tb.id, name }); tb.name = name; } };
  const out = [];
  for (const f of hires) {
    try {
      const awake = f.state === "awake" || f.state === "waking";
      const where = tabOf(at(f.card?.tab ?? f.tab)) ?? (awake ? tabOf(at(f.tab)) : null); // awake, its card's tab may be gone
      if (!where) continue; // its tab isn't on this screen
      const { sp, tb } = where;
      const card = f.card ?? {};
      const lives = awake && f.terminal ? spaces.flatMap((s) => s.tabs ?? []).find((t) => (t.terminals ?? []).some((x) => x.terminal === at(f.terminal))) : null;
      if (f.state === "asleep" && card.terminal && !card.pane && f.claimed) {
        // 1. its text card: the real one goes in beside it, then the box ends the text one
        const text = (tb.terminals ?? []).find((x) => x.terminal === at(card.terminal));
        if (!text?.pane) continue;
        const r = H.appDo(sys, "pane.split", { pane: text.pane, direction: "right", mod: A.CARD_MOD, props: { name: f.name } });
        const pane = r.data?.pane;
        if (!pane) { out.push(`${m}/${f.name}: couldn't draw its card (${r.err || "no pane"})`); continue; }
        H.appDo(sys, "pane.rename", { pane, name: `${f.name} · asleep` });
        const v = askJson(sys, m, ["dress", f.name, "--card", own(pane), "--tab", card.tab ?? f.tab, "--current", tb.name ?? ""]);
        if (!v || v.closeIt) { // it woke meanwhile, or the box didn't take it: no card the box doesn't know of
          H.appDo(sys, "pane.close", { pane });
          if (!v) out.push(`${m}/${f.name}: its card is put back, ${m} didn't record it`);
          continue;
        }
        tb.terminals = (tb.terminals ?? []).filter((x) => x !== text);
        renameTab(tb, v.sign);
        out.push(`${m}/${f.name}: its card is drawn (it had a text card)`);
      } else if (f.state === "asleep" && card.screen) {
        renameTab(tb, f.sign); // its sign follows its alarms on the box
      } else if (awake && card.screen && card.pane && !lives) {
        state.pending.push(f.name);
      } else if (lives && (lives === tb || (card.screen && card.pane))) {
        // 2. woken: its Claude is in the tab, so its card goes (before, closing it would have emptied the tab); one left
        // in another tab than its Claude's goes too, or its person looks for it there (#69)
        if (card.screen && card.pane) {
          const c = H.closePane(sys, at(card.pane));
          if (!c.ok) { out.push(`${m}/${f.name}: couldn't close its card ${at(card.pane)} (${c.err || "no answer"})`); continue; }
          askJson(sys, m, ["dress", f.name, "--closed", card.pane]);
          out.push(`${m}/${f.name}: awake, its card is closed`);
        }
        if (lives === tb && (/💤/.test(tb.name ?? "") || SG.unnamed(tb.name))) renameTab(tb, SG.awakeName(f, tb.name));
      }
      // 3. its space wears its name when it is alone there and nobody named it (a shared space keeps its own)
      const want = f.spaceName || f.name;
      if ((sp.tabs ?? []).length === 1 && sp.name !== want && passing(sp, f)) {
        H.appDo(sys, "space.rename", { id: sp.id, name: want });
        out.push(`${m}/${f.name}: its space «${sp.name || sp.id}» wears its name`);
        sp.name = want;
      }
    } catch (e) {
      if (e?.code === "ENOSPC" || e?.code === "EDQUOT") throw e;
      out.push(`${m}/${f.name}: screen failed: ${e.message}`);
    }
  }
  return out;
}
