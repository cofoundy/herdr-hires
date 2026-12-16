// Pure rules: no files, no processes. Everything here is tested in tests/rules.test.mjs.

export const NAME_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_LINE = 1800; // a message typed into Claude's prompt stays one line, this long at most

/** "+30m", "+2h", "+1d", "09:30" (next time it is that hour), or anything Date can parse. → Date or null */
export function parseWhen(text, now = new Date()) {
  const s = String(text ?? "").trim();
  if (!s) return null;
  const rel = s.match(/^\+(\d+)\s*(m|min|h|d)$/i);
  if (rel) {
    const n = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const ms = unit.startsWith("m") ? 60e3 : unit === "h" ? 3600e3 : 86400e3;
    return new Date(now.getTime() + n * ms);
  }
  const hm = s.match(/^(\d{1,2}):(\d{2})$/);
  if (hm) {
    const d = new Date(now);
    d.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
    if (Number(hm[1]) > 23 || Number(hm[2]) > 59) return null;
    if (d <= now) d.setDate(d.getDate() + 1);
    return d;
  }
  const d = new Date(s);
  return isNaN(d) ? null : d;
}

export function validName(name) {
  return NAME_RE.test(String(name ?? ""));
}

/** One line for Claude's prompt: newlines become " ⏎ ", cut at MAX_LINE. */
export function oneLine(text, max = MAX_LINE) {
  const s = String(text ?? "").replace(/\r?\n+/g, " ⏎ ").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/** What a message looks like when it reaches a hire. */
export function letter(msg) {
  const from = msg.from || "someone";
  const icon = msg.kind === "alarm" ? "⏰" : msg.kind === "webhook" ? "🪝" : "📨";
  const full = msg.file ? ` (full text: ${msg.file})` : "";
  return `${icon} ${from}: ${oneLine(msg.text)}${full}`;
}

/** The first prompt of a hire that wakes up: who woke it, what waits for it, why it slept. */
export function wakePrompt(f, msgs = []) {
  const parts = [];
  if (msgs.length) parts.push(msgs.map(letter).join("\n"));
  else parts.push("☀️ You were woken up by hand.");
  if (f.why) parts.push(`You went to sleep because: ${oneLine(f.why, 300)}.`);
  if (f.note) parts.push(`You left off at: ${oneLine(f.note, 400)}.`);
  return oneLine(parts.join(" "));
}

/** Appended to Claude's system prompt every time a hire starts or wakes. */
export function identityPrompt(f, cli = "hire") {
  return [
    `You are ${f.name}, a hire: a long-lived Claude Code agent with a name, living in its own Herdr space.`,
    f.about ? `What you do: ${oneLine(f.about, 600)}` : "",
    `People and other agents reach you by name (\`${cli} tell ${f.name} "..."\`); their messages arrive as a line starting with 📨, ⏰ (an alarm) or 🪝 (a webhook).`,
    `When you are done and only waiting for something, put yourself to sleep: \`${cli} sleep --why "<what you wait for>" --note "<where you left off>"\` (add \`--until <time>\` to be woken at a time). Asleep you hold no memory and spend no tokens; you wake up right here, with this whole conversation, when someone writes to you or your alarm rings.`,
    `Answer a person right here, in your tab: they read it here. Use \`${cli} tell\` only to reach another hire. Reply in the language of the message that woke you. People write to you from your card in Herdr's Hires list, so never tell a person to run a command to reach you.`,
    `To set an alarm without sleeping: \`${cli} alarm ${f.name} --at <time> "<what to do>"\`. To talk to another hire: \`${cli} tell <name> "..."\`. To see them all: \`${cli} ls\`.`,
  ].filter(Boolean).join(" ");
}

/** The next alarm of a hire, or null. */
export function nextAlarm(f) {
  const xs = (f.alarms ?? []).filter((a) => a.at).sort((a, b) => a.at.localeCompare(b.at));
  return xs[0] ?? null;
}

/** Alarms that are due, and the ones still waiting. */
export function splitDue(f, now = new Date()) {
  const due = [], later = [];
  for (const a of f.alarms ?? []) (new Date(a.at) <= now ? due : later).push(a);
  return { due, later };
}

/** What Herdr says about a terminal (an `hc ls` row or `hc get`) → idle | working | blocked | shell | gone */
export function terminalState(t) {
  if (!t || (t.state && t.state !== "live")) return "gone";
  const status = typeof t.status === "string" ? t.status : t.status?.state;
  const app = t.agent ?? t.status?.app;
  const fg = t.foreground?.argv?.[0] ?? "";
  if (app !== "claude-code" && !/(^|\/)claude$/.test(fg)) return "shell";
  if (status === "working") return "working";
  if (status === "blocked") return "blocked";
  return "idle"; // idle, done, or not reported yet
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");
export function shortTime(iso, now = new Date()) {
  const d = iso ? new Date(iso) : null;
  if (!d || isNaN(d)) return null;
  const hm = `${d.getHours()}:${pad(d.getMinutes())}`;
  if (d.toDateString() === now.toDateString()) return `today ${hm}`;
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1);
  if (d.toDateString() === tomorrow.toDateString()) return `tomorrow ${hm}`;
  return `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}`;
}

/** Its alarms, soonest first; two set for the same minute show once (a hire sometimes sets one twice). */
export function alarmsOf(f) {
  const seen = new Set();
  return [...(f.alarms ?? [])].sort((a, b) => a.at.slice(0, 16).localeCompare(b.at.slice(0, 16)) || (b.text ?? "").length - (a.text ?? "").length)
    .filter((a) => { const k = a.at.slice(0, 16); if (seen.has(k)) return false; seen.add(k); return true; });
}

/** How long ago, in one short word: "now", "5m", "3h", "2d". */
export function ago(iso, now = new Date()) {
  const ms = now - new Date(iso);
  if (!iso || isNaN(ms)) return "";
  const m = Math.floor(ms / 60000);
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 60 * 24) return `${Math.floor(m / 60)}h`;
  return `${Math.floor(m / 1440)}d`;
}

/** One hire as the sidebar lists it. The mod lays the live agent status (working, needs you) over `state`. */
/** What woke it last, in a few words: "its alarm rang", "sam wrote", "a webhook hit", "woken by hand". */
export function wokeBy(w) {
  if (!w) return "";
  if (w.kind === "alarm") return "its alarm rang";
  if (w.kind === "webhook") return w.from && w.from !== "webhook" ? `${w.from} pinged it` : "a webhook pinged it";
  if (w.kind === "hand") return "woken by hand";
  return w.from ? `${w.from} wrote` : "a message came";
}

/** While you were away: it woke since it last slept for more than a moment, within the last day. */
export function awayOf(f, now = new Date()) {
  const w = f.lastWake;
  if (!w || f.state !== "asleep" || !f.sleptAt) return null;
  if (now - new Date(w.at) > 24 * 3600e3) return null;
  return { when: shortTime(w.at, now)?.replace(/^today /, "") ?? "", why: wokeBy(w), did: f.note || "" };
}

export function rosterView(f, extra = {}, now = new Date()) {
  const next = alarmsOf(f)[0];
  const asleep = f.state === "asleep";
  const word = { asleep: "Asleep", falling: "Falling asleep", waking: "Waking up", stopped: "Stopped", awake: "Awake" }[f.state] ?? f.state;
  return {
    name: f.name,
    about: f.about || "",
    state: f.state,
    word,
    color: colorOf(f.name),
    face: extra.face ?? null,
    next: next ? `${shortTime(next.at, now)}${next.text ? ` · ${oneLine(next.text, 70)}` : ""}` : null,
    why: asleep ? f.why || "" : "",
    ago: ago(asleep ? f.sleptAt : f.wokeAt ?? f.created, now),
    space: f.space ?? null,
    tab: f.tab ?? null,
    waiting: extra.waiting ?? 0,
    away: awayOf(f, now),
    dir: f.dir ?? null,
    needs: Boolean(f.needsYou), // a question of its own is open for its person (the ❓): it goes first in the list
    since: (asleep ? f.sleptAt : f.wokeAt ?? f.created) ?? null,
    nextAt: next?.at ?? null,
  };
}

/** What the card of a sleeping hire shows. */
export function cardView(f, extra = {}, now = new Date()) {
  const wakes = [`someone writes to it, here or from the Hires list`];
  for (const a of alarmsOf(f)) {
    wakes.unshift(`⏰ ${shortTime(a.at, now) ?? a.at}${a.text ? ` · ${oneLine(a.text, 80)}` : ""}`);
  }
  if (extra.webhook) wakes.push(`a webhook: POST ${extra.webhook}/tell/${f.name}`);
  return {
    name: f.name,
    about: f.about || "",
    face: extra.face ?? null,
    since: f.sleptAt ? shortTime(f.sleptAt, now) : null,
    why: (f.why || "").replace(/^waiting (for|on) /i, (m) => "").replace(/^./, (c) => c.toUpperCase()),
    note: f.note || "",
    wakes,
    waiting: extra.waiting ?? 0,
    state: f.state,
    color: colorOf(f.name),
    scene: extra.scene ?? null,
    tab: f.tab ?? null, // the tab its card is in, on its own machine: a card shown from another machine finds its hire by it
    alarms: alarmsOf(f).map((a) => ({ at: shortTime(a.at, now) ?? a.at, text: a.text ? oneLine(a.text, 90) : "" })),
    webhook: extra.webhook ? `${extra.webhook}/tell/${f.name}` : null,
  };
}

// ── faces: the cube of Cofoundy's isologo in flat isometric, the same family as Cofoundy's own agents ──
// One light (top light, right base, left dark), no outlines, pill eyes that carry the state. Ported from
// cofoundy-toolkit herdr-app/sesiones/caras.py (cube, eyes) and avatares.py (PALETA_PM: one fixed color per name).
// No coral, orange or red: a body that color reads as an alert all the time (cara.md). Same slots as before, so
// a name keeps its color across versions.
const PALETTE = ["#A78BFA", "#F472B6", "#22D3EE", "#818CF8", "#A3E635", "#FACC15", "#60A5FA", "#2DD4BF", "#E879F9",
  "#38BDF8", "#86EFAC", "#C4B5FD", "#C084FC", "#4ADE80", "#34D399", "#46A0D0"];
const MIDNIGHT = "#020916", EYE = "#F4F5EE", EYE_DARK = "#0B1A2E";

/** A stable color per name, for its face. */
export function colorOf(name) {
  let h = 0;
  for (const c of String(name)) h = (h * 31 + c.codePointAt(0)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (a, p, b) => "#" + hex(a).map((x, i) => Math.round(x * (1 - p) + hex(b)[i] * p).toString(16).padStart(2, "0")).join("").toUpperCase();
const n = (x) => +x.toFixed(1);
const lum = (c) => hex(c).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; })
  .reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
/** Ivory eyes, unless the face they sit on is so light that ivory nearly vanishes there. */
export const eyeColor = (color) => (contrast(EYE, color) < 1.8 ? EYE_DARK : EYE);

/** The cube with its eyes: pills (awake), a thin line (asleep). 64×64 SVG; asleep is dimmed, as in the sidebar. */
export function faceSvg(name, mood = "awake", color = colorOf(name)) {
  const top = mix(color, 0.30, "#FFFFFF"), left = mix(color, 0.38, MIDNIGHT);
  const J = ' stroke-linejoin="round" stroke-width="5"';
  const poly = (pts, c) => `<polygon points="${pts.map(([x, y]) => `${x},${y}`).join(" ")}" fill="${c}" stroke="${c}"${J}/>`;
  const cube = poly([[50, 10], [88, 32], [50, 54], [12, 32]], top) + poly([[12, 32], [50, 54], [50, 96], [12, 74]], left)
    + poly([[50, 54], [88, 32], [88, 74], [50, 96]], color);
  const col = eyeColor(color);
  const [w, h, dy] = mood === "asleep" ? [13, 2.9, 4.2] : [11.3, 17.6, 0];
  const eye = (cx) => `<rect x="${n(cx - w / 2)}" y="${n(67 + dy - h / 2)}" width="${w}" height="${h}" rx="${n(Math.min(w, h) / 2)}" fill="${col}"/>`;
  const dim = mood === "asleep" ? ' opacity="0.7"' : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="-11 -14 122 122">`
    + `<g${dim}>${cube}${eye(36.3)}${eye(63.7)}</g></svg>`;
}

/** The spacebar live.json entry for a hire's space, or null to leave it as it is. */
export function liveEntry(f, faces) {
  if (f.state === "asleep") return { icon: faces.asleep, shape: "silhouette", label: "asleep", tone: "quiet", tooltip: oneLine(f.why || "asleep", 240) };
  if (f.state === "falling") return { icon: faces.asleep, shape: "silhouette", label: "falling asleep", tone: "quiet" };
  if (f.state === "awake") return { icon: faces.awake, shape: "silhouette", motion: "breathe", tooltip: oneLine(f.about || f.name, 240) };
  return { icon: faces.awake, shape: "silhouette" };
}

// ── the sidebar's Hires list, as a layout block: right above the agents list, in the same column ──
const isAgents = (n) => n?.type === "block" && (n.id === "agents" || n.content?.mod === "agents");
const ROSTER_ID = "hires";

/** Puts the Hires block in a layout tree, in place. False when it has no agents list or already has one. */
export function addRoster(tree, mod) {
  const has = (n) => n?.id === ROSTER_ID || (Array.isArray(n?.children) && n.children.some(has));
  if (has(tree)) return false;
  const walk = (n) => {
    const kids = n?.children;
    if (!Array.isArray(kids)) return false;
    const i = kids.findIndex(isAgents);
    if (i >= 0) { kids.splice(i, 0, { id: ROSTER_ID, type: "block", size: { weight: 1 }, min: 90, content: { mod } }); return true; }
    return kids.some(walk);
  };
  return walk(tree);
}

/** Takes the Hires block out of a layout tree, in place. False when it had none. */
export function removeRoster(tree) {
  let done = false;
  const walk = (n) => {
    if (!Array.isArray(n?.children)) return;
    const before = n.children.length;
    n.children = n.children.filter((k) => k.id !== ROSTER_ID);
    done ||= n.children.length !== before;
    n.children.forEach(walk);
  };
  walk(tree);
  return done;
}
