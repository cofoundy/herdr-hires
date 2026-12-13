// `before_deliver`: the layer's last word on a queue, right before it is typed. A hire that was busy for a day finds
// one letter per message waiting, most of them about things it read meanwhile; the engine can't know that (what a
// message is about belongs to the tool that wrote it), so it asks. The command gets the waiting messages as JSON on
// its stdin and may answer, on its stdout:
//   {"read": [ids], "letters": [{"ids": [ids], "text": "one text for all of them"}]}
// `read` leaves the queue without being typed; a letter takes the place of the messages it names. A message the answer
// doesn't name goes as it is. No answer, a bad one, a failure or a timeout: every message goes as it is. A message is
// only ever dropped because the command said, by its id, that it was read.
import path from "node:path";
import crypto from "node:crypto";
import fs from "node:fs";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as A from "./actions.mjs";

export const HOOK_TIMEOUT_MS = 15_000; // the daemon waits for it: past this the messages go as they are

export function beforeDeliverCmd(f, cfg = store.config()) {
  const v = Object.hasOwn(f, "before_deliver") ? f.before_deliver : cfg.before_deliver;
  return typeof v === "string" && v.trim() ? v : null;
}

const asIs = (msgs) => ({ letters: msgs.map((m) => ({ msg: m, of: [m] })), read: [] });

/** The answer checked against the queue it was asked about. Throws with the reason when any part can't be trusted. */
export function readAnswer(text, msgs) {
  const d = JSON.parse(text);
  const read = d?.read ?? [], letters = d?.letters ?? [];
  if (!Array.isArray(read) || !Array.isArray(letters)) throw new Error("read and letters must be lists");
  const byId = new Map(msgs.map((m) => [m.id, m]));
  const seen = new Set();
  const take = (id) => {
    if (!byId.has(id)) throw new Error(`it names a message that isn't waiting (${R.oneLine(id, 60)})`);
    if (seen.has(id)) throw new Error(`it names ${id} twice`);
    seen.add(id);
    return byId.get(id);
  };
  const gone = read.map(take);
  const merged = letters.map((l) => {
    if (!Array.isArray(l?.ids) || !l.ids.length || typeof l.text !== "string" || !l.text.trim()) throw new Error("a letter needs ids and a text");
    return { of: l.ids.map(take), text: l.text };
  });
  return { read: gone, merged };
}

/** One letter for several messages, as the message `compose` types. Too long for a line: the whole of it in a file. */
function asMessage(f, { of, text }) {
  const last = of.at(-1);
  const { file, ...rest } = last;
  const m = { ...rest, text, from: [...new Set(of.map((x) => x.from))].join(", "), kind: of.some((x) => x.kind === "alarm") ? "alarm" : last.kind };
  if (R.oneLine(text, Infinity).length > R.MAX_LINE) {
    m.file = path.join(store.paths().letters, `${f.name}-${crypto.createHash("sha1").update(text).digest("hex").slice(0, 16)}.txt`);
    if (!fs.existsSync(m.file)) store.writeAtomic(m.file, text);
  }
  return m;
}

/** What to type for this queue. → {letters: [{msg, of: [messages it stands for]}], read: [messages not to type]},
 * letters in the order of the first message each one stands for. */
export function plan(sys, f, msgs, { now = new Date(), cfg = store.config() } = {}) {
  const cmd = beforeDeliverCmd(f, cfg);
  if (!cmd || !msgs.length) return asIs(msgs);
  const ask = { hire: f.name, session: f.session ?? null, now: now.toISOString(),
    messages: msgs.map(({ _file, env, ...m }) => m) };
  const r = sys.exec("/bin/sh", ["-c", cmd], { timeout: HOOK_TIMEOUT_MS, input: JSON.stringify(ask) });
  if (r.code !== 0) {
    A.log(`${f.name}: before_deliver failed, the messages go as they are (${R.oneLine(r.stderr || `exit ${r.code}`, 200)})`);
    return asIs(msgs);
  }
  if (!String(r.stdout ?? "").trim()) return asIs(msgs);
  try {
    const { read, merged } = readAnswer(r.stdout, msgs);
    const named = new Set([...read, ...merged.flatMap((l) => l.of)]);
    const letters = [...merged.map((l) => ({ msg: asMessage(f, l), of: l.of })), ...asIs(msgs.filter((m) => !named.has(m))).letters];
    const at = (l) => Math.min(...l.of.map((m) => msgs.indexOf(m)));
    return { letters: letters.sort((a, b) => at(a) - at(b)), read };
  } catch (e) {
    A.log(`${f.name}: before_deliver gave an answer I can't use, the messages go as they are (${R.oneLine(e.message, 200)})`);
    return asIs(msgs);
  }
}

/** The messages it had read leave the queue (they stay in sent/, marked `read`). */
export function dropRead(f, read) {
  if (!read.length) return;
  store.done(read, { read: true });
  A.log(`${f.name}: ${read.length} message(s) it had already read, not typed`);
}

/** Whether any of these may go in now: one held for its listen's opening waits, unless another takes it along. */
export const anyDue = (msgs, now = new Date()) => msgs.some((m) => !m.after || Date.parse(m.after) <= +now);
