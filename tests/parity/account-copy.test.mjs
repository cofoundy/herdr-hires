// toolkit#375 fila 26 · Copia de cuenta: a hire whose session Claude Code copied to another account («This session
// belongs to another account» → «Copy to … and continue») follows the copy, chained and back to the first account;
// a /branch of one's own is not followed; of two copies of one session the one written last wins; its terminal label
// moves with it; the account dialog is never typed and is named as the reason the hire isn't awake. Reproduces
// cofoundy-toolkit sesiones.py `seguir_copias`, `CUENTA`/`POR_CUENTA` (tests/test_copia_de_cuenta.py).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { freshHome, herdrPlus, putToSleep } from "./herdr-plus.mjs";

const root = freshHome();
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const CP = await import("../../cli/copies.mjs");
const get = (n) => store.load().hires[n];
const dir = path.join(process.env.CLAUDE_CONFIG_DIR, "projects", "-work");
fs.mkdirSync(dir, { recursive: true });

let clock = Date.parse("2026-12-08T10:00:00Z");
/** What «Copy to … and continue» writes: the fork_inherit head, then the inherited rows with their forkedFrom. */
function copy(from, to, { own = false } = {}) {
  const head = own ? { type: "user", sessionId: to, message: { role: "user", content: "branch" } }
    : { type: "history-suppression", sessionId: to, cause: "fork_inherit", ts: "2026-12-08T00:27:44Z" };
  const row = { type: "user", sessionId: to, message: { role: "user", content: "hola" }, forkedFrom: { sessionId: from, messageUuid: "m1" } };
  const f = path.join(dir, `${to}.jsonl`);
  fs.writeFileSync(f, `${JSON.stringify(head)}\n${JSON.stringify(row)}\n`);
  clock += 60_000;
  fs.utimesSync(f, clock / 1000, clock / 1000);
}
const sid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("a session copied to another account is followed, chained, and back to the first account", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "cp1", dir: root });
  store.update((d) => { d.hires.cp1.session = sid(1); });
  copy(sid(1), sid(2));
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp1").session, sid(2));
  copy(sid(2), sid(3));
  copy(sid(3), sid(4)); // back to the first account: another copy, another id
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp1").session, sid(3), "one hop a pass");
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp1").session, sid(4));
  assert.equal(h.labels[get("cp1").terminal]?.["hire.session"], sid(4), "its terminal's label says the copy");
  A.forget(h.sys, "cp1");
});

test("a /branch of one's own is not followed; of two copies the one written last wins", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "cp2", dir: root });
  store.update((d) => { d.hires.cp2.session = sid(10); });
  copy(sid(10), sid(11), { own: true });
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp2").session, sid(10), "a branch is the person's own fork");
  copy(sid(10), sid(12));
  copy(sid(10), sid(13));
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp2").session, sid(13));
  A.forget(h.sys, "cp2");
});

test("the daemon pass follows copies; an external hire is left alone", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "cp3", dir: root });
  store.update((d) => { d.hires.cp3.session = sid(20); d.hires.cp3.external = { where: "elsewhere" }; });
  copy(sid(20), sid(21));
  A.tick(h.sys);
  assert.equal(get("cp3").session, sid(20));
  store.update((d) => { delete d.hires.cp3.external; });
  const lines = A.tick(h.sys);
  assert.equal(get("cp3").session, sid(21));
  assert.ok(lines.some((l) => /copied its session/.test(l)));
  A.forget(h.sys, "cp3");
});

test("waking into the account dialog: never typed, named as the reason at once; after the copy it is delivered", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "cp4", dir: root });
  putToSleep(A, store, h, "cp4");
  store.update((d) => { d.hires.cp4.session = sid(30); });
  A.tell(h.sys, "cp4", "te toca", { from: "despertador" });
  const t = get("cp4").terminal;
  Object.assign(h.terminals[t], { status: "blocked" });
  h.screens[t] = "This session belongs to another account\n\n  Started as    another account\n  ❯ Exit Claude Code\n    Copy to me@example.com and continue\n\n  Enter to confirm · Esc to exit\n";
  A.tick(h.sys);
  assert.equal(get("cp4").opening.problem, CP.ACCOUNT_REASON);
  assert.ok(!h.sent.some(([to]) => to === t), "nothing typed into the dialog");
  assert.equal(store.waiting("cp4").length, 1);
  copy(sid(30), sid(31)); // the person chose «Copy to … and continue»
  h.screens[t] = "❯ \n";
  h.idle(t, 4);
  A.tick(h.sys);
  assert.equal(get("cp4").session, sid(31));
  assert.equal(get("cp4").state, "awake");
  assert.equal(store.waiting("cp4").length, 0);
  A.forget(h.sys, "cp4");
});

/** Claude Code 2.1.347: no fork_inherit row; `session-owner` rows name the account (measured 2026-12-14). */
function owned(to, account, from = null) {
  const rows = [{ type: "session-owner", accountUuid: account, organizationUuid: "o", via: "login", sessionId: to },
    { type: "api-request-route", provider: "anthropic", credential: "login", sessionId: to },
    { type: "user", sessionId: to, message: { role: "user", content: "hola" }, ...(from ? { forkedFrom: { sessionId: from, messageUuid: "m1" } } : {}) }];
  const f = path.join(dir, `${to}.jsonl`);
  fs.writeFileSync(f, rows.map((r) => JSON.stringify(r) + "\n").join(""));
  clock += 60_000;
  fs.utimesSync(f, clock / 1000, clock / 1000);
}

test("2.1.347: a fork owned by another account is followed; one of the same account, or whose origin's owner is unknown, is not", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "cp5", dir: root });
  store.update((d) => { d.hires.cp5.session = sid(40); });
  owned(sid(40), "account-a");
  owned(sid(41), "account-a", sid(40)); // /branch
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp5").session, sid(40));
  owned(sid(42), "account-b", sid(40)); // «Copy to … and continue»
  owned(sid(43), "account-a", sid(40)); // a later branch doesn't win over the copy
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp5").session, sid(42));
  owned(sid(44), "account-b", sid(99)); // its origin isn't here
  store.update((d) => { d.hires.cp5.session = sid(99); });
  CP.follow(h.sys, path.dirname(dir));
  assert.equal(get("cp5").session, sid(99));
  A.forget(h.sys, "cp5");
});
