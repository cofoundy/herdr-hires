// Repair: each hire where it belongs, and nothing of it anywhere else. A pass of the daemon (every 15 s) fixes
// what Herdr can leave behind: a hire that woke in a new space because the app didn't answer in time goes back to
// its own; the card tab of a hire that is awake elsewhere is closed, and so is a card pane left beside its terminal; a hire whose Claude ended and left a bare
// shell (Claude exited, or the machine restarted and herdr-core revived the terminal) shows its card again.
// A card this app wasn't open to draw (a text one holds its tab) is drawn once it opens again (#72).
// `hire repair --cards` also reopens, once and by hand, the card of a sleeping hire whose tab is gone.
// Ported from cofoundy-toolkit sesiones.py (reparar_lugares, mover_terminal, limpiar_huerfanos, tarjetas_reabrir).
import path from "node:path";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as H from "./herdr.mjs";
import * as A from "./actions.mjs";
import * as SC from "./screen.mjs";

/** Moves a live terminal to another space and tab without touching its program: `terminal.park` takes its pane
 * away (an emptied space goes), the herdr.space/tab labels adopt it where asked, `hc keep` gives back what park
 * turned off. A turn in progress or an open question stays as it was. */
export function moveTerminal(sys, t, space, tab) {
  H.appDo(sys, "terminal.park", { terminal: t });
  for (let i = 0; i < 20; i++) { // park is asynchronous: a label set before it lands is wiped by it
    const g = H.hcGet(sys, t);
    if (!g?.labels?.["herdr.space"]) break;
    sys.sleep(150);
  }
  sys.exec("hc", ["label", t, `herdr.space=${space}`, `herdr.tab=${tab}`]);
  sys.exec("hc", ["keep", t]);
}

/** A space nobody chose: unnamed, named after its folder (what the app does alone), or after the hire. */
function passing(sp, f) {
  const name = sp.name || "";
  return !name || name === path.basename(sp.folder || "") || name === f.name || name === path.basename(f.dir || "");
}

/** A hire's card tab: «💤 <name>» or «<name> · 💤» (the sign in Spanish), with or without a sign after « · ». */
export function isCardTab(tabName, name) {
  const t = String(tabName ?? "");
  return t === `💤 ${name}` || t.startsWith(`💤 ${name} · `) || t === `${name} · 💤` || t.startsWith(`${name} · 💤 · `);
}

export function repair(sys, { cards = false } = {}) {
  if (store.config().repair === false) return [];
  const app = H.appLs(sys);
  const ls = H.hcLs(sys);
  if (!app || !ls) return [];
  const spaces = (app.spaces ?? []).filter((s) => s.id && !s.machine);
  const locate = (t) => {
    for (const sp of spaces) for (const tb of sp.tabs ?? []) if ((tb.terminals ?? []).some((x) => x.terminal === t)) return { sp, tb };
    return null;
  };
  const out = [];
  for (const f of Object.values(store.load().hires)) {
    try {
      const where = f.terminal ? locate(f.terminal) : null;
      const st = f.terminal ? R.terminalState(ls[f.terminal]) : "gone";
      if (f.card?.screen && f.card.pane) { // drawn by another machine while this app was closed: it is this one's now
        store.update((d) => { const c = d.hires[f.name]?.card; if (c?.pane === f.card.pane) delete c.screen; });
      }
      const text = f.state === "asleep" && f.card?.terminal && !f.card.pane && !SC.claimed(f.card) ? locate(f.card.terminal) : null;
      if (text) { // it fell asleep with this app closed
        const beside = text.tb.terminals.find((x) => x.terminal === f.card.terminal).pane;
        const r = H.appDo(sys, "pane.split", { pane: beside, direction: "right", mod: A.CARD_MOD, props: { name: f.name } });
        const pane = r.data?.pane;
        if (!pane) { out.push(`${f.name}: couldn't draw its card (${r.err || "no pane"})`); continue; }
        H.appDo(sys, "pane.rename", { pane, name: `${f.name} · asleep` });
        const v = SC.boxDressed(sys, f.name, { card: pane, tab: text.tb.id, current: text.tb.name ?? "", own: true });
        if (v.closeIt) { H.closePane(sys, pane); continue; } // it woke meanwhile
        H.appDo(sys, "tab.rename", { id: text.tb.id, name: v.sign });
        out.push(`${f.name}: its card is drawn (it had a text card)`);
        continue;
      }
      if (f.state === "awake" && where && st !== "gone") {
        // 1. it woke far from home: its terminal goes back to its own space; the passing one, now empty, goes
        const { sp, tb } = where;
        let home = f.space && spaces.find((s) => s.id === f.space);
        // the passing space can be the one on record (a wake with the app not answering): its home is where its card stayed
        if (home === sp && passing(sp, f)) {
          home = spaces.find((s) => s !== sp && !passing(s, f)
            && (s.tabs ?? []).some((t) => !(t.terminals ?? []).length && isCardTab(t.name, f.name))) ?? home;
        }
        if (home && sp.id !== home.id && (sp.tabs ?? []).length === 1 && (tb.terminals ?? []).length === 1 && passing(sp, f)) {
          if (st === "blocked") continue; // its person is answering a question there: it moves on a later pass
          const tab = H.newId("tb");
          moveTerminal(sys, f.terminal, home.id, tab);
          H.waitForTab(sys, tab);
          H.appDo(sys, "tab.rename", { id: tab, name: f.name });
          store.update((d) => { const x = d.hires[f.name]; if (x && x.terminal === f.terminal) Object.assign(x, { space: home.id, tab }); });
          spaces.splice(spaces.indexOf(sp), 1);
          const moved = { id: tab, name: f.name, terminals: [{ terminal: f.terminal }] };
          (home.tabs ??= []).push(moved);
          out.push(`${f.name}: back in its space «${home.name || home.id}» (it woke in «${sp.name || sp.id}»)`);
          Object.assign(where, { sp: home, tb: moved });
        }
        // 2. it lives in one tab and its card is still open in another: the card goes
        for (const s of spaces) {
          for (const t of [...(s.tabs ?? [])]) {
            if (t.id === where.tb.id || (t.terminals ?? []).length || !isCardTab(t.name, f.name)) continue;
            H.appDo(sys, "tab.close", { id: t.id, confirmed: "true" });
            s.tabs.splice(s.tabs.indexOf(t), 1);
            out.push(`${f.name}: closed its leftover card in «${s.name || s.id}» (it lives in «${where.sp.name || where.sp.id}»)`);
          }
        }
        // 3. its card pane is still open (a close that didn't take when it woke): beside its terminal it squeezes it,
        // so it goes. `herdr-app ls` lists terminals, not mod panes: the card on record is the one known. An external
        // hire's card is how it shows here: never closed.
        if (f.card?.pane && !f.external) {
          const open = !f.card.tab || spaces.some((s) => (s.tabs ?? []).some((t) => t.id === f.card.tab));
          const r = open ? H.closePane(sys, f.card.pane) : { ok: true };
          if (r.ok) {
            store.update((d) => { const x = d.hires[f.name]; if (x?.card?.pane === f.card.pane) x.card = null; });
            if (open) out.push(`${f.name}: closed its card beside its terminal (it is awake)`);
          } else if (f.card.closeErr !== (r.err || "no answer")) {
            store.update((d) => { const x = d.hires[f.name]; if (x?.card?.pane === f.card.pane) x.card = { ...x.card, closeErr: r.err || "no answer" }; });
            out.push(`${f.name}: couldn't close its card ${f.card.pane} (${r.err || "no answer"})`);
          }
        }
      } else if (f.state === "stopped" && where && st === "shell") {
        // 3. a hire asleep leaves no shell: the one its Claude left (exited, or revived after a restart) shows its card
        if (A.doSleep(sys, f.name)) out.push(`${f.name}: its Claude ended and left a shell; its tab shows its card`);
      } else if (cards && (f.state === "asleep" || f.external) && !(f.card?.tab && spaces.some((s) => (s.tabs ?? []).some((t) => t.id === f.card.tab)))) {
        // 4. by hand: the card of a sleeping hire whose tab is gone opens in a tab of its space
        const space = f.space && spaces.some((s) => s.id === f.space) ? f.space : undefined;
        const r = H.appDo(sys, "tab.new", { mod: A.CARD_MOD, props: { name: f.name }, name: `💤 ${f.name}`, space });
        if (!r.data?.pane) { out.push(`${f.name}: couldn't open its card (${r.err || "no pane"})`); continue; }
        store.update((d) => { const x = d.hires[f.name]; if (x?.state === "asleep" || x?.external) Object.assign(x, { card: { pane: r.data.pane, tab: r.data.tab ?? null }, tab: r.data.tab ?? x.tab, space: space ?? x.space }); });
        out.push(`${f.name}: its card is open again${space ? "" : " (in the selected space: its own is gone)"}`);
      }
    } catch (e) {
      if (e?.code === "ENOSPC" || e?.code === "EDQUOT") throw e;
      out.push(`${f.name}: repair failed: ${e.message}`);
    }
  }
  return out;
}
