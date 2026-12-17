// The tab's sign while a hire sleeps: "💤 scout · wakes today 21:00". Pure, but for showSign. Ported from cofoundy-toolkit sesiones.py
// (nombre_despierta, plan_en_letrero, _sin_letrero). The format is config (`sign` in config.json): a template and a
// language; Spanish is the format Cofoundy's layer shows today («PM · 💤 · despierta hoy 21:00»). A "❓ " at the start
// of a tab's name is someone else's mark (it means "needs you"): it is kept, never written or removed here.
import * as store from "./store.mjs";
import * as H from "./herdr.mjs";

export const ASK = "❓ ";
export const SIGNS = {
  en: { template: "💤 {name}{wakes}", wakes: " · wakes {when}" },
  es: { template: "{tab} · 💤{wakes}", wakes: " · despierta {when}" },
};
const DOW = { en: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], es: ["dom", "lun", "mar", "mié", "jue", "vie", "sáb"] };
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");

/** When, as the sign says it: today / a weekday within 6 days / a date. */
export function whenText(iso, now = new Date(), lang = "en") {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const same = d.toDateString() === now.toDateString();
  const days = (d - now) / 86400e3;
  if (lang === "es") {
    if (same) return `hoy ${hm}`;
    if (days < 6) return `${DOW.es[d.getDay()]} ${hm}`;
    return `${DOW.es[d.getDay()]} ${pad(d.getDate())}-${pad(d.getMonth() + 1)} ${hm}`;
  }
  if (same) return `today ${hm}`;
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${hm}`;
  if (days < 6) return `${DOW.en[d.getDay()]} ${hm}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
}

/** A tab nobody named: the app calls it by its number («3»). */
export const unnamed = (name) => /^\d*$/.test(String(name ?? "").trim());

/** A tab's own name, without the "❓ " mark and without a sleeping sign ("PM · 💤 …" → "PM", "💤 scout …" → "",
 * "3 · 💤" → ""): a tab called by its number has no name of its own, so the hire's goes there. */
export function baseName(name) {
  let s = String(name ?? "");
  if (s.startsWith(ASK)) s = s.slice(ASK.length);
  s = s.split(/\s+·\s+💤/)[0];
  return s.startsWith("💤") || unnamed(s) ? "" : s.trim();
}

/** The next alarm still ahead, or null. */
export function nextAhead(f, now = new Date()) {
  return [...(f.alarms ?? [])].filter((a) => a.at && new Date(a.at) > now).sort((a, b) => a.at.localeCompare(b.at))[0] ?? null;
}

/** The name of a sleeping hire's tab. `current` is the tab's name now (for its own name and the "❓ " mark). */
export function signFor(f, { cfg = {}, now = new Date(), current = "" } = {}) {
  const lang = cfg.lang === "es" ? "es" : "en";
  const template = typeof cfg.template === "string" ? cfg.template : SIGNS[lang].template;
  const wakesT = typeof cfg.wakes === "string" ? cfg.wakes : SIGNS[lang].wakes;
  const next = nextAhead(f, now);
  const wakes = next ? wakesT.replaceAll("{when}", whenText(next.at, now, lang)) : "";
  const out = template.replaceAll("{name}", f.name).replaceAll("{tab}", baseName(current) || f.name).replaceAll("{wakes}", wakes);
  return (String(current ?? "").startsWith(ASK) ? ASK : "") + out;
}

/** The name a tab gets back when its hire wakes: its own name, with the "❓ " mark if it had one. */
export function awakeName(f, current = "") {
  return (String(current ?? "").startsWith(ASK) ? ASK : "") + (baseName(current) || f.name);
}

/** A sleeping hire's sign follows its alarms (one set or rung while it sleeps, a day that turns): renamed only when the
 * text changes, reading the tab's name again then so a "❓ " put there meanwhile is kept. */
export function showSign(sys, f, now = new Date()) {
  if (f.state !== "asleep" || !f.card?.tab || f.sign == null) return false;
  const cfg = store.config().sign;
  if (signFor(f, { cfg, now, current: f.sign }) === f.sign) return false;
  const sign = signFor(f, { cfg, now, current: H.tabName(sys, f.card.tab) ?? f.sign });
  H.appDo(sys, "tab.rename", { id: f.card.tab, name: sign });
  store.update((d) => { if (d.hires[f.name]) d.hires[f.name].sign = sign; });
  return true;
}
