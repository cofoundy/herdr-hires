// Pure: which sessions wait for the person, and in what order. No app imports, so node tests it.

const MARK = "❓"; // how hires mark a turn that ended with something for the person (cli/attention.mjs)

/** Why a session waits: "asked" (its turn ended with a question), "approve" (a dialog is open), or null. */
export function reason(t) {
  if (t.status !== "blocked") return null;
  return String(t.report?.msg ?? "").startsWith(MARK) ? "asked" : "approve";
}

/** One stopped session: what it said, who it is. */
export function stop(t) {
  const why = reason(t);
  if (!why || t.state !== "live" || !t.agent) return null;
  const said = String(t.report?.msg ?? "").replace(/^❓\s*|^answer:\s*/, "").trim();
  const who = t.labels?.["hire.name"] || t.name || String(t.where ?? "").split(" / ")[0];
  return { address: t.address, program: t.program, why, who, text: /^input needed$/i.test(said) ? "" : said, due: null, right: "", urgent: false };
}

/** What is due today first, by its hour; the rest as given (a layer's items, then the sessions). */
export function order(items, now) {
  const end = new Date(now).setHours(24, 0, 0, 0), today = (x) => (x.due != null && x.due < end ? x.due : Infinity);
  return items.map((x, i) => ({ x, i, at: today(x) })).sort((a, b) => (a.at === b.at ? a.i - b.i : a.at - b.at)).map(({ x }) => x);
}

const WORDS = {
  en: { title: "Needs you", asked: "Asked you in its chat", approve: "Waiting for your approval" },
  es: { title: "Te toca", asked: "Te preguntó en su chat", approve: "Espera tu aprobación" },
};
export const words = (lang) => WORDS[lang] ?? WORDS.en;
