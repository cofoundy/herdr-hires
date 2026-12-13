// `before_deliver`: a hire that was busy gets one letter about what it still has to read. The command is a real one
// (sh + node), run by the engine right before it types; what the tests look at is what reaches the terminal.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { freshHome, herdrPlus, putToSleep } from "./herdr-plus.mjs";

const root = freshHome();
const A = await import("../../cli/actions.mjs");
const B = await import("../../cli/batch.mjs");
const store = await import("../../cli/store.mjs");
const P = await import("../../cli/plug.mjs");
const get = (n) => store.load().hires[n];
const log = () => fs.readFileSync(store.paths().log, "utf8");

/** A layer: `body` sees `q` (what the engine asked) and returns the answer. Each run leaves a line in <name>.runs. */
function layer(name, body) {
  const file = path.join(root, `${name}.mjs`);
  fs.writeFileSync(file, [
    'import fs from "node:fs";',
    'const q = JSON.parse(fs.readFileSync(0, "utf8"));',
    `fs.appendFileSync(${JSON.stringify(file + ".runs")}, JSON.stringify(q) + "\\n");`,
    `const out = (() => { ${body} })();`,
    'if (out !== undefined) console.log(typeof out === "string" ? out : JSON.stringify(out));',
  ].join("\n"));
  return `${process.execPath} ${file}`;
}
const runs = (name) => {
  try { return fs.readFileSync(path.join(root, `${name}.mjs.runs`), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; }
};

/** One letter per sender, with the first word of each text; anything whose text starts with «old» was read. */
const BY_SENDER = `const read = q.messages.filter((m) => m.text.startsWith("old")).map((m) => m.id);
  const by = {};
  for (const m of q.messages) if (!read.includes(m.id)) (by[m.from] ??= []).push(m);
  return { read, letters: Object.entries(by).map(([from, ms]) => ({ ids: ms.map((m) => m.id),
    text: ms.length + " new from " + from + ": " + ms.map((m) => m.text.split(" ")[0]).join(", ") })) };`;

function busy(h, name, cmd, opts = {}) {
  const f = A.create(h.sys, { name, dir: root });
  store.update((d) => { Object.assign(d.hires[name], { plain: true, ...opts, ...(cmd ? { before_deliver: cmd } : {}) }); });
  h.terminals[f.terminal].status = "working";
  return f;
}
/** Its turn ends; after each delivery it is idle again, until nothing else is typed. → what was typed */
function freed(h, f) {
  const n = h.sent.length;
  for (let i = 0; i < 10; i++) {
    h.idle(f.terminal);
    const before = h.sent.length;
    A.tick(h.sys);
    if (h.sent.length === before) break;
  }
  return h.sent.slice(n).map((s) => s[1]);
}
const LONG = "fixed instructions ".repeat(70);

test("five long messages of one thread: one delivery with the hook, several without it", () => {
  const h = herdrPlus();
  const without = busy(h, "b0");
  for (let i = 1; i <= 5; i++) P.tellQueued("b0", `m${i} ${LONG}`, { from: "ana" });
  assert.equal(freed(h, without).length, 3, "without it: as many as fit, then the next ones");
  const f = busy(h, "b1", layer("one", BY_SENDER));
  for (let i = 1; i <= 5; i++) P.tellQueued("b1", `m${i} ${LONG}`, { from: "ana" });
  assert.deepEqual(freed(h, f), ["5 new from ana: m1, m2, m3, m4, m5"]);
  assert.equal(store.sent("b1").length, 5, "the five are delivered, not only the last one");
  assert.ok(store.sent("b1").every((m) => m.delivered.terminal === f.terminal));
  for (const n of ["b0", "b1"]) A.forget(h.sys, n);
});

test("all read: nothing is typed and the queue is empty; read plus a new one: only the new one", () => {
  const h = herdrPlus();
  const f = busy(h, "b2", layer("two", BY_SENDER));
  for (const t of ["old1", "old2"]) P.tellQueued("b2", t, { from: "ana" });
  assert.deepEqual(freed(h, f), []);
  assert.equal(store.waiting("b2", { all: true }).length, 0);
  assert.ok(store.sent("b2").every((m) => m.delivered.read === true));
  h.terminals[f.terminal].status = "working";
  for (const t of ["old3", "fresh"]) P.tellQueued("b2", t, { from: "ana" });
  assert.deepEqual(freed(h, f), ["1 new from ana: fresh"]);
  A.forget(h.sys, "b2");
});

test("two threads: neither loses a message, and one it doesn't name goes as it is", () => {
  const h = herdrPlus();
  const f = busy(h, "b3", layer("three", `const ms = q.messages.filter((m) => m.from === "ana");
    return { letters: [{ ids: ms.map((m) => m.id), text: "ana: " + ms.map((m) => m.text).join("+") }] };`));
  P.tellQueued("b3", "a1", { from: "ana" });
  P.tellQueued("b3", "b1", { from: "bob" });
  P.tellQueued("b3", "a2", { from: "ana" });
  assert.deepEqual(freed(h, f), ["ana: a1+a2 ⏎ b1"]);
  A.forget(h.sys, "b3");
});

test("letters that don't fit together: what doesn't go now stays waiting, whole", () => {
  const h = herdrPlus();
  const f = busy(h, "b4", layer("four", "return { letters: q.messages.map((m) => ({ ids: [m.id], text: m.text })) };"));
  for (let i = 1; i <= 4; i++) P.tellQueued("b4", `m${i} ${LONG}`, { from: `s${i}` });
  const typed = freed(h, f);
  assert.equal(typed.length, 2);
  for (let i = 1; i <= 4; i++) assert.ok(typed.some((t) => t.includes(`m${i} `)), `m${i}`);
  A.forget(h.sys, "b4");
});

test("a command that fails, answers nonsense or names what isn't there: everything goes as it is", () => {
  const h = herdrPlus();
  const bad = {
    exit: "process.exit(3);",
    nothing: "return undefined;",
    text: 'return "not json";',
    unknown: 'return { read: ["nope"] };',
    twice: 'return { read: [q.messages[0].id], letters: [{ ids: [q.messages[0].id], text: "x" }] };',
    empty: 'return { letters: [{ ids: [q.messages[0].id], text: " " }] };',
    shape: "return { read: q.messages[0].id };",
  };
  for (const [k, body] of Object.entries(bad)) {
    const name = `x-${k}`;
    const f = busy(h, name, layer(name, body));
    P.tellQueued(name, "one", { from: "ana" });
    P.tellQueued(name, "two", { from: "ana" });
    assert.deepEqual(freed(h, f), ["one ⏎ two"], k);
    A.forget(h.sys, name);
  }
  assert.match(log(), /x-exit: before_deliver failed/);
  assert.match(log(), /x-unknown: before_deliver gave an answer I can't use/);
});

test("a send that fails loses nothing: the messages wait and the command is asked again", () => {
  const h = herdrPlus();
  const f = busy(h, "b5", layer("five", BY_SENDER));
  P.tellQueued("b5", "a1", { from: "ana" });
  P.tellQueued("b5", "a2", { from: "ana" });
  const exec = h.sys.exec;
  h.sys.exec = (c, a, o) => (c === "hc" && a[0] === "send" ? { code: 1, stdout: "", stderr: "no" } : exec(c, a, o));
  h.idle(f.terminal);
  A.tick(h.sys);
  assert.equal(store.waiting("b5").length, 2);
  h.sys.exec = exec;
  assert.deepEqual(freed(h, f), ["2 new from ana: a1, a2"]);
  A.forget(h.sys, "b5");
});

test("an open dialog: the command isn't run on every pass", () => {
  const h = herdrPlus();
  const f = busy(h, "b6", layer("six", BY_SENDER));
  P.tellQueued("b6", "a1", { from: "ana" });
  h.idle(f.terminal);
  h.screens[f.terminal] = "Do you want to proceed?\n❯ 1. Yes\n";
  for (let i = 0; i < 5; i++) A.tick(h.sys);
  assert.equal(runs("six").length, 0);
  h.screens[f.terminal] = "❯ ";
  assert.deepEqual(freed(h, f), ["1 new from ana: a1"]);
  A.forget(h.sys, "b6");
});

test("asleep and everything read: nobody is woken; something new: one wake with one letter", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "b7", dir: root });
  putToSleep(A, store, h, "b7");
  store.update((d) => { Object.assign(d.hires.b7, { plain: true, note: "", before_deliver: layer("seven", BY_SENDER) }); });
  P.tellQueued("b7", "old", { from: "ana" });
  A.tick(h.sys);
  assert.equal(get("b7").state, "asleep");
  P.tellQueued("b7", "new1", { from: "ana" });
  P.tellQueued("b7", "new2", { from: "ana" });
  A.tick(h.sys);
  const f = get("b7");
  assert.equal(f.state, "waking");
  assert.deepEqual(freed(h, f), ["2 new from ana: new1, new2"]);
  A.forget(h.sys, "b7");
});

test("one held for its opening doesn't go in because of another it had already read", () => {
  const h = herdrPlus();
  const f = busy(h, "b8", layer("eight", BY_SENDER));
  const opens = new Date(Date.now() + 3600e3);
  store.post("b8", { from: "ana", text: "old" });
  store.post("b8", { from: "ana", text: "later", after: opens.toISOString() });
  assert.deepEqual(freed(h, f), [], "the only one due was read: the other keeps waiting");
  h.idle(f.terminal);
  A.tick(h.sys, new Date(+opens + 1000));
  assert.equal(h.sent.at(-1)[1], "1 new from ana: later");
  A.forget(h.sys, "b8");
});

test("on screen: no notice for what it had read", () => {
  const h = herdrPlus();
  const f = busy(h, "b9", layer("nine", BY_SENDER));
  h.front = f.tab;
  P.tellQueued("b9", "old", { from: "ana", hold: 120 });
  h.idle(f.terminal);
  A.tick(h.sys);
  assert.equal(h.notes.length, 0);
  assert.equal(store.waiting("b9", { all: true }).length, 0);
  A.forget(h.sys, "b9");
});

test("urgent goes in the first idle pass, and a signed hire gets its letter signed once", () => {
  const h = herdrPlus();
  const f = busy(h, "c1", layer("ten", BY_SENDER), { plain: false });
  P.tellQueued("c1", "a1", { from: "ana" });
  P.tellQueued("c1", "now", { from: "ana", urgent: true });
  h.idle(f.terminal);
  A.tick(h.sys);
  assert.equal(h.sent.at(-1)[1], "📨 ana: 2 new from ana: a1, now");
  A.forget(h.sys, "c1");
});

test("a letter longer than a line leaves its whole text in a file; the command is per hire or for all", () => {
  const h = herdrPlus();
  const f = busy(h, "c2", null);
  P.setKeys(null, ["before_deliver=" + layer("eleven", 'return { letters: [{ ids: q.messages.map((m) => m.id), text: "x".repeat(2500) }] };')]);
  P.tellQueued("c2", "a1", { from: "ana" });
  const [typed] = freed(h, f);
  const file = typed.match(/full text: (\S+)\)/)[1];
  assert.equal(fs.readFileSync(file, "utf8").length, 2500);
  assert.equal(runs("eleven")[0].session, get("c2").session);
  P.setKeys(null, ["before_deliver="]);
  assert.equal(B.beforeDeliverCmd(get("c2")), null);
  A.forget(h.sys, "c2");
});
