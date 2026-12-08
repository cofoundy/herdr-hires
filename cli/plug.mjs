// The plugs a layer on top uses (a tool that already runs its own Claude sessions and wants the engine to wake and
// deliver for them): adopt a session from outside, plain hires, a queued tell with an id and an environment, untell,
// release, and the `hire ls --json` contract. Design: cofoundy core/docs/research/2026-12-04_motor-unico/diseno.md §2.
import fs from "node:fs";
import path from "node:path";
import * as store from "./store.mjs";
import * as LS from "./listens.mjs";
import * as R from "./rules.mjs";
import * as H from "./herdr.mjs";
import * as RD from "./ready.mjs";
import * as A from "./actions.mjs";
import { Oops } from "./oops.mjs";
import * as ID from "./identity.mjs";

export class Busy extends Oops {} // exit 3: try again on the next pass

const SESSION_RE = /^[0-9A-Za-z-]{8,64}$/;
const GROUP_RE = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

/** A Claude Code session becomes a hire, from outside it. With a live terminal it is awake there; without one it is
 * asleep (its next message wakes it). `plain`: resumed as itself, and messages typed in as they are. */
export function adoptSession(sys, { name, session, dir, terminal, group, about, plain = false, flags = [], debounce, state, space, tab, relevo = false, why }) {
  if (!R.validName(name)) throw new Oops("hire: a name is lowercase letters, digits and dashes, starting with a letter");
  if (!SESSION_RE.test(session ?? "")) throw new Oops("hire: --session takes a Claude Code session id");
  const folder = path.resolve(dir || process.cwd());
  if (!fs.existsSync(folder)) throw new Oops(`hire: no folder ${folder}`);
  if (group != null && !GROUP_RE.test(group)) throw new Oops("hire: a group is a short name (letters, digits, spaces, . _ -)");
  if (state != null && state !== "asleep") throw new Oops("hire: --state takes only asleep (a live session is adopted with --terminal)");
  if (state === "asleep" && terminal) throw new Oops("hire: --state asleep is for a session with no terminal; drop --terminal");
  if (state !== "asleep" && (space || tab)) throw new Oops("hire: --space and --tab go with --state asleep (with --terminal they are read from Herdr)");
  // asleep: its despertador already closed it; it keeps its space and tab (no card: the first wake or repair gives one)
  const look = terminal ? RD.liveState(sys, terminal, session) : { state: "gone" };
  // asleep with a tab: its space is the one that tab is in now (a layer's record of the space can be stale: comercial,
  // 8 Dec, kept a space id from November and its wake made a second space for its tab)
  const place = terminal && look.state !== "gone" ? H.placeOf(sys, terminal) ?? {}
    : { space: (tab && H.spaceOfTab(sys, tab)) || (space ?? undefined), tab: tab ?? undefined };
  const awake = !["gone", "shell"].includes(look.state);
  const d = ID.decide(sys, store.load(), { name, session, terminal, relevo, why }); // one name, one session (identity.mjs)
  const { f, was } = store.update((db) => {
    return ID.apply(db, d, {
      name, dir: folder, about: about || "", flags, session, state: awake ? "awake" : "asleep", created: new Date().toISOString(), alarms: [],
      terminal: look.state === "gone" ? null : terminal, space: place.space, tab: place.tab,
      ...(awake ? { wokeAt: new Date().toISOString() } : { sleptAt: new Date().toISOString() }),
      ...(plain ? { plain: true } : {}), ...(group ? { group } : {}), ...(debounce != null ? { debounce: Number(debounce) } : {}),
      ...(place.spaceName ? { spaceName: place.spaceName } : {}),
    });
  });
  ID.after(sys, d, f, was, { why });
  A.faces(name);
  A.paintLive();
  A.ensureDaemon();
  return f;
}

/** Queue a message and return: the daemon delivers it. A repeated id adds nothing. → {id, queued, duplicate?, delivered?} */
export function tellQueued(name, text, { from, id, env, urgent, hold, after, listen } = {}) {
  if (!String(text ?? "").trim()) throw new Oops("hire: nothing to say");
  const db = store.load();
  if (!db.hires[name]) throw new Oops(`hire: nobody is called "${name}"`);
  for (const k of Object.keys(env ?? {})) if (!H.ENV_KEY.test(k)) throw new Oops(`hire: --env ${k}: a variable name is letters, digits and _`);
  const m = store.post(name, {
    from: from || A.me(db)?.name || process.env.USER || "someone", text, id,
    env: env && Object.keys(env).length ? env : undefined, urgent: urgent || undefined, hold: Number(hold) > 0 ? Number(hold) : undefined,
    after: after || undefined, listen: listen || undefined,
  });
  A.ensureDaemon();
  return { id: m.id, queued: !m.delivered, ...(m.duplicate ? { duplicate: true } : {}), ...(m.delivered ? { delivered: m.delivered } : {}) };
}

/** `hire event --from WHO [--urgent] [--id] [--env K=V] [--hold-if-focused S] -- text` (or the text on stdin): a message from WHO goes to the hire of THIS box that listens
 * to it; out of that listen's hours it waits in the queue for the opening, unless urgent. → {from, hire, listen, id,
 * queued, after} | {from, listened: false, elsewhere: [{hire, host, id}]} (the layer relays it to that box). */
export function event({ from, text, urgent = false, id, env, hold, now = new Date() } = {}) {
  const sender = String(from ?? "").trim();
  if (!sender || !String(text ?? "").trim()) throw new Oops("hire event --from <who> [--urgent] [--id ID] -- <text…>");
  const { here, elsewhere } = LS.ownerOf(sender, now);
  if (!here) return { from: sender, listened: false, elsewhere };
  const after = LS.heldUntil(here, now, urgent);
  const r = tellQueued(here.hire, text, { from: sender, id, urgent, after, listen: here.id, env, hold });
  return { from: sender, hire: here.hire, listen: here.id, ...r, after: after ?? null };
}

/** Let go of a hire without touching its terminal, and hand back what it had not received yet. */
export function release(sys, name) {
  const out = store.update((db) => {
    const f = db.hires[name];
    if (!f) throw new Oops(`hire: nobody is called "${name}"`);
    if (f.state === "waking" || f.state === "falling") throw new Busy(`hire: ${name} is ${f.state}; try again in a moment`);
    const queue = store.dropInbox(name).map(({ _file, ...m }) => m);
    delete db.hires[name];
    return { name, session: f.session, state: f.state, terminal: f.terminal ?? null, card: f.card ?? null, space: f.space ?? null, tab: f.tab ?? null, queue };
  });
  A.paintLive();
  return out;
}

// The keys `hire set` knows. Per hire (on its record; the daemon reads the record first, then config.json) and global
// (config.json). A dotted key sets inside an object (`sign.lang=es`); only the listed sub-keys exist.
export const HIRE_KEYS = { idle_sleep: null, before_sleep: null, debounce: null, group: null, plain: null, about: null, dir: null, job_allow: null, job_deny: null };
export const GLOBAL_KEYS = {
  place_cmd: null, sign: ["lang", "template", "wakes"], debounce_s: null, alarm_note: null, idle_sleep: null, before_sleep: null,
  attend: null, limit_reply: null, machine_prefixes: null, notify_title: null, stuck_remind_min: null, repair: null, face_cmd: null,
  listens_file: null, after_write: null, machine: null, listen_days: null, wait_note: null, faces: null,
  // jobs (hire job): a leader's job_allow/job_deny win over these
  job_allow: null, job_deny: null, job_env: null, job_guard: null, job_worktrees: null, job_blocked_s: null, max_workers: null,
  job_hours: null, job_holidays_file: null, job_notify: null,
};

/** "3" → 3, "true" → true, '{"lang":"es"}' → object, "" → delete, anything else → the string. */
export function parseValue(v) {
  if (v === "") return undefined;
  try { return JSON.parse(v); } catch { return v; }
}

/** `hire set <name> k=v…` or `hire set --global k=v…`. `k=` removes the key. An unknown key changes nothing. */
export function setKeys(name, pairs) {
  const known = name == null ? GLOBAL_KEYS : HIRE_KEYS;
  const kv = pairs.map((p) => {
    const m = String(p).match(/^([A-Za-z_][A-Za-z0-9_]*)(?:\.([A-Za-z_][A-Za-z0-9_]*))?=(.*)$/s);
    if (!m) throw new Oops(`hire set: ${p}: write key=value`);
    const [, k, sub, v] = m;
    if (!(k in known) || (sub && !known[k]?.includes(sub)) || (!sub && Array.isArray(known[k]) && !/^\s*[{]/.test(v) && v !== "")) {
      const list = Object.entries(known).map(([x, s]) => (s ? s.map((y) => `${x}.${y}`).join(", ") : x)).join(", ");
      throw new Oops(`hire set: no ${name == null ? "config" : "per-hire"} key "${sub ? `${k}.${sub}` : k}" (known: ${list})`);
    }
    return [k, sub, parseValue(v)];
  });
  if (!kv.length) throw new Oops("hire set <name>|--global key=value…");
  const apply = (o) => {
    for (const [k, sub, v] of kv) {
      if (sub) {
        const obj = o[k] && typeof o[k] === "object" ? { ...o[k] } : {};
        if (v === undefined) delete obj[sub]; else obj[sub] = v;
        if (Object.keys(obj).length) o[k] = obj; else delete o[k];
      } else if (v === undefined) delete o[k]; else o[k] = v;
    }
    return Object.fromEntries(kv.map(([k]) => [k, o[k] ?? null]));
  };
  if (name == null) return store.withLock(() => { const c = store.config(); const out = apply(c); store.saveConfig(c); return out; });
  return store.update((db) => {
    const f = db.hires[name];
    if (!f) throw new Oops(`hire: nobody is called "${name}"`);
    return apply(f);
  });
}

const brief = ({ _file, text, env, ...m }) => ({ ...m, text: R.oneLine(text, 300), ...(env ? { env: Object.keys(env) } : {}) });

/** One hire as `hire ls --json` gives it: the contract a layer reads. */
export function lsView(f) {
  const waiting = store.waiting(f.name, { all: true });
  const sent = store.sent(f.name).slice(-10);
  return {
    ...f,
    name: f.name, state: f.state, session: f.session, dir: f.dir, about: f.about || "", group: f.group ?? null, plain: Boolean(f.plain),
    terminal: f.terminal ?? null, space: f.space ?? null, tab: f.tab ?? null, card: f.card ?? null,
    alarms: R.alarmsOf(f), why: f.why || "", note: f.note || "", sleptAt: f.sleptAt ?? null, wokeAt: f.wokeAt ?? null,
    lastError: f.lastError ?? null, stuck: f.stuck ?? null, opening: f.opening ?? null, flags: f.flags ?? [],
    hold: f.hold ?? null, waits: (f.waits ?? []).map((w) => ({ for: w.for, kind: w.kind, terminal: w.terminal, why: w.why, since: w.since, until: w.until })),
    listens: LS.open({ here: true }).filter((l) => l.hire === f.name).map((l) => LS.view(l)),
    waiting: waiting.length,
    messages: [...sent.map((m) => ({ ...brief(m), delivered: m.delivered })), ...waiting.map((m) => ({ ...brief(m), delivered: null }))],
  };
}
