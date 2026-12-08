// Jobs (hire job): a leader hands work to a helper and gets it back with `hire report`, against a fake Herdr and a
// real git. Design: cofoundy core/docs/research/2026-12-04_motor-unico/e4-lider-trabajador.md (E4a.1).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fakeHerdr } from "./fake-herdr.mjs";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-jobs-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
for (const k of ["HIRE_JOB", "HIRE_NAME", "HC_TERMINAL_ID", "COFOUNDY_DESPERTADA", "COFOUNDY_FUENTES"]) delete process.env[k];
fs.mkdirSync(path.join(process.env.HERDR_APP_HOME, "mods", "spacebar"), { recursive: true });
const A = await import("../cli/actions.mjs");
const J = await import("../cli/jobs.mjs");
const P = await import("../cli/plug.mjs");
const store = await import("../cli/store.mjs");
const { realSys } = await import("../cli/herdr.mjs");

const repo = path.join(root, "repo");
fs.mkdirSync(repo);
const g = (...a) => spawnSync("git", ["-C", repo, ...a], { encoding: "utf8" });
g("init", "-q", "-b", "main"); g("config", "user.email", "t@t"); g("config", "user.name", "t");
fs.writeFileSync(path.join(repo, "README.md"), "x\n"); g("add", "."); g("commit", "-qm", "init");
const brief = path.join(root, "brief.md");
fs.writeFileSync(brief, "# Write hello in out.md\n\nWrite hello in out.md.\n");

/** The fake Herdr plus labels and names on `hc run`, `hc ls` with names, and git/programs run for real. */
function herdr() {
  const h = fakeHerdr();
  const exec = h.sys.exec.bind(h.sys);
  h.sys.exec = (cmd, args, opts) => {
    if (cmd !== "hc" && cmd !== "herdr-app") return realSys.exec(cmd, args, opts);
    const r = exec(cmd, args, opts);
    if (cmd === "hc" && args[0] === "run" && r.code === 0) {
      const t = h.terminals[JSON.parse(r.stdout).address];
      t.labels = Object.fromEntries(args.filter((_, i) => args[i - 1] === "--label").map((l) => l.split(/=(.*)/s).slice(0, 2)));
      t.name = args[args.indexOf("--name") + 1];
      t.hcArgs = args;
    }
    if (cmd === "hc" && args[0] === "ls") {
      return { code: 0, stdout: JSON.stringify({ terminals: Object.values(h.terminals).map(({ address, state, agent, status, turn, name }) => ({ address, state, agent, status, turn, name })) }), stderr: "" };
    }
    return r;
  };
  return h;
}

const lead = (h, name = "boss") => { if (!store.load().hires[name]) A.create(h.sys, { name, dir: repo, about: "leads" }); return store.load().hires[name]; };
const job = (id) => store.load().jobs[id];
const clean = (h) => { for (const j of Object.values(store.load().jobs ?? {})) if (J.OPEN.includes(j.stage)) J.end(h.sys, j.id, "discarded"); };
const asHelper = (id, fn) => { process.env.HIRE_JOB = id; try { return fn(); } finally { delete process.env.HIRE_JOB; } };

test("a job: a helper with no parent, no --keep, in its leader's space, in a worktree, with the engine's permissions", () => {
  const h = herdr();
  clean(h);
  const f = lead(h);
  process.env.COFOUNDY_DESPERTADA = "1";
  P.setKeys(null, ['job_env=["COFOUNDY_DESPERTADA","COFOUNDY_FUENTES"]']);
  const v = J.create(h.sys, { leader: "boss", brief, dir: repo, env: { EXTRA: "x" } });
  delete process.env.COFOUNDY_DESPERTADA;
  const j = job(v.id);
  assert.equal(j.stage, "working");
  assert.equal(j.branch, `job/${v.id}`);
  assert.ok(fs.existsSync(path.join(j.dir, "README.md")), "a git worktree of --dir");
  assert.equal(g("branch", "--list", `job/${v.id}`).stdout.trim().replace("+ ", "").replace("* ", ""), `job/${v.id}`);
  const t = h.terminals[j.terminal];
  assert.ok(t.hcArgs.includes("--no-parent") && t.hcArgs.includes("--no-notify") && !t.hcArgs.includes("--keep"));
  assert.equal(t.hcArgs[t.hcArgs.indexOf("--cwd") + 1], j.dir);
  assert.deepEqual([t.labels.hire_job, t.labels["herdr.space"], t.labels["herdr.tab"]], [v.id, f.space, f.tab]);
  const argv = t.argv;
  assert.ok(argv.includes(`HIRE_JOB=${v.id}`) && argv.includes("COFOUNDY_DESPERTADA=1") && argv.includes("EXTRA=x"));
  assert.ok(argv.includes(`HIRES_HOME=${process.env.HIRES_HOME}`), "the store travels in the argv");
  assert.ok(!argv.some((a) => /^HIRE_NAME=/.test(a)) && !argv.includes("--dangerously-skip-permissions"));
  assert.equal(argv[argv.indexOf("--permission-mode") + 1], "dontAsk");
  assert.match(argv.at(-1), new RegExp(`${j.control}/brief.md`), "the prompt points to the brief");
  const s = JSON.parse(fs.readFileSync(argv[argv.indexOf("--settings") + 1], "utf8")).permissions;
  assert.ok(s.allow.includes("Bash(hire report:*)") && s.allow.includes(`Edit(/${j.dir}/**)`) && s.allow.includes(`Read(/${j.control}/**)`));
  assert.ok(s.deny.includes(`Edit(/${process.env.HIRES_HOME}/**)`));
  assert.equal(job(v.id).requester.hire, null);
  assert.equal(fs.readFileSync(path.join(j.control, "brief.md"), "utf8"), fs.readFileSync(brief, "utf8"));
});

test("report: delivered, its leader told; the daemon's next pass closes its terminal; close keeps a dirty folder and the branch", () => {
  const h = herdr();
  clean(h);
  lead(h);
  const v = J.create(h.sys, { leader: "boss", brief, dir: repo });
  const t = job(v.id).terminal;
  fs.writeFileSync(path.join(job(v.id).dir, "out.md"), "hello\n");
  const r = asHelper(v.id, () => J.report(h.sys, { file: path.join(job(v.id).dir, "out.md"), status: "done" }));
  assert.deepEqual([r.stage, job(v.id).result, job(v.id).notice], ["delivered", "done", "sent"]);
  assert.ok(h.terminals[t], "report doesn't close the terminal it runs in");
  assert.ok(store.waiting("boss", { all: true }).some((m) => m.from === `job:${v.id}`) || h.sent.some(([, x]) => x?.includes(v.id)));
  J.tick(h.sys);
  assert.equal(h.terminals[t], undefined, "the daemon's pass closed it");
  J.end(h.sys, v.id, "closed");
  assert.equal(job(v.id).stage, "closed");
  assert.ok(fs.existsSync(job(v.id).dir) && job(v.id).kept, "out.md is uncommitted: the folder stays");
  assert.ok(g("branch", "--list", `job/${v.id}`).stdout.includes(`job/${v.id}`), "the branch never goes");
});

test("the queue: a 4th job waits; --no-launch holds it until --launch; the daemon launches it with its stored env", () => {
  const h = herdr();
  clean(h);
  lead(h, "q");
  const ids = [1, 2, 3].map(() => J.create(h.sys, { leader: "q", brief }).id);
  process.env.COFOUNDY_FUENTES = "empresa";
  P.setKeys(null, ['job_env=["COFOUNDY_DESPERTADA","COFOUNDY_FUENTES"]']);
  const four = J.create(h.sys, { leader: "q", brief, env: { COFOUNDY_DESPERTADA: "1" } });
  delete process.env.COFOUNDY_FUENTES;
  assert.equal(job(four.id).stage, "queued");
  const held = J.create(h.sys, { leader: "q", brief, noLaunch: true });
  assert.equal(job(held.id).held, true);
  J.end(h.sys, ids[0], "discarded"); // a free place
  J.tick(h.sys);
  const t = job(four.id).terminal;
  assert.equal(job(four.id).stage, "working", "out of the queue, started by the daemon");
  assert.ok(h.terminals[t].argv.includes("COFOUNDY_FUENTES=empresa") && h.terminals[t].argv.includes("COFOUNDY_DESPERTADA=1"), "both marks, from the stored env");
  assert.equal(job(held.id).stage, "queued", "held stays");
  J.end(h.sys, ids[1], "discarded");
  J.launchCmd(h.sys, held.id);
  assert.equal(job(held.id).stage, "working");
  J.end(h.sys, held.id, "discarded"); // in working: its terminal closed first
  assert.equal(job(held.id).terminal, null);
  const q2 = J.create(h.sys, { leader: "q", brief, noLaunch: true });
  J.end(h.sys, q2.id, "closed"); // in the queue: nothing launched, nothing to close
  assert.equal(job(q2.id).stage, "closed");
  for (const id of [ids[2], four.id]) J.end(h.sys, id, "discarded");
});

test("--revise from delivered: round 2 on the same folder; the relauncher's job_env adds and wins", () => {
  const h = herdr();
  clean(h);
  lead(h);
  P.setKeys(null, ['job_env=["COFOUNDY_DESPERTADA","COFOUNDY_FUENTES"]']);
  const v = J.create(h.sys, { leader: "boss", brief });
  assert.equal(job(v.id).repo, null, "without --dir: a folder of its own");
  asHelper(v.id, () => J.report(h.sys, { status: "done" }));
  J.tick(h.sys);
  process.env.COFOUNDY_DESPERTADA = "1";
  J.revise(h.sys, v.id, { note: "say hola instead" });
  delete process.env.COFOUNDY_DESPERTADA;
  const j = job(v.id);
  assert.deepEqual([j.stage, j.round, j.env.COFOUNDY_DESPERTADA], ["working", 2, "1"]);
  const argv = h.terminals[j.terminal].argv;
  assert.ok(argv.includes("COFOUNDY_DESPERTADA=1") && argv.at(-1).includes("note-2.md"));
  assert.equal(h.terminals[j.terminal].hcArgs[h.terminals[j.terminal].hcArgs.indexOf("--cwd") + 1], j.dir, "same folder");
  assert.deepEqual(J.addEnv({ A: "old", B: "b" }, { A: "new" }), { A: "new", B: "b" });
  J.end(h.sys, v.id, "discarded");
});

test("a dead helper → down and job-failed; needs-input then down too; the leader released → delivered, exit 0, notice marked", () => {
  const h = herdr();
  clean(h);
  lead(h);
  const v = J.create(h.sys, { leader: "boss", brief });
  store.update((d) => { d.jobs[v.id].startedAt = new Date(Date.now() - 60_000).toISOString(); });
  delete h.terminals[job(v.id).terminal];
  J.tick(h.sys);
  assert.equal(job(v.id).stage, "down");
  assert.ok(store.waiting("boss", { all: true }).some((m) => m.kind === "job-failed") || store.sent("boss").some((m) => m.kind === "job-failed"));
  const w = J.create(h.sys, { leader: "boss", brief });
  asHelper(w.id, () => J.report(h.sys, { status: "needs-input" }));
  assert.equal(job(w.id).stage, "needs-input");
  store.update((d) => { d.jobs[w.id].startedAt = new Date(Date.now() - 60_000).toISOString(); });
  delete h.terminals[job(w.id).terminal];
  J.tick(h.sys);
  assert.equal(job(w.id).stage, "down");
  const x = J.create(h.sys, { leader: "boss", brief });
  store.update((d) => { d.hires.boss.state = "awake"; }); // the fake woke it for the job-failed message
  const rel = { ...P.release(h.sys, "boss"), jobs: J.released("boss") };
  assert.ok(rel.jobs.includes(x.id));
  const r = asHelper(x.id, () => J.report(h.sys, { status: "done" }));
  assert.deepEqual([r.stage, r.notice], ["delivered", "error: leader released"]);
  for (const id of [v.id, w.id, x.id]) J.end(h.sys, id, "discarded");
});

test("forget refuses with open jobs; --with-jobs discards; a hire called close; a helper can't act on a sibling", () => {
  const h = herdr();
  clean(h);
  A.create(h.sys, { name: "close", dir: repo });
  const v = J.create(h.sys, { leader: "close", brief });
  assert.equal(job(v.id).leader, "close", "hire job close --brief … is a job for the hire close");
  assert.equal(J.openOf("close").length, 1);
  const sib = J.create(h.sys, { leader: "close", brief });
  assert.throws(() => asHelper(v.id, () => J.end(h.sys, sib.id, "closed")), /only runs hire report/);
  assert.throws(() => asHelper(v.id, () => J.create(h.sys, { leader: "close", brief })), /only runs hire report/);
  for (const j of J.openOf("close")) J.end(h.sys, j.id, "discarded");
  A.forget(h.sys, "close");
});

test("job_guard: exit 1 or a missing program → no job, nothing started; its markers get the brief copy and the dir", () => {
  const h = herdr();
  clean(h);
  lead(h);
  const before = Object.keys(store.load().jobs ?? {}).length, runs = () => Object.keys(h.terminals).length;
  const n = runs();
  P.setKeys(null, ['job_guard=["sh","-c","echo nope; exit 1"]']);
  assert.throws(() => J.create(h.sys, { leader: "boss", brief }), /job_guard said no[\s\S]*nope/);
  P.setKeys(null, [`job_guard=["sh","${path.join(root, "gone", "lint.py")}","{brief}"]`]);
  assert.throws(() => J.create(h.sys, { leader: "boss", brief }), /job_guard not found/);
  const seen = path.join(root, "guard-args");
  P.setKeys(null, [`job_guard=["sh","-c","echo \\"$1 $2\\" > ${seen}","g","{brief}","{dir}"]`]);
  const v = J.create(h.sys, { leader: "boss", brief, dir: repo });
  assert.equal(fs.readFileSync(seen, "utf8").trim(), `${job(v.id).control}/brief.md ${repo}`);
  assert.equal(Object.keys(store.load().jobs).length, before + 1, "only the one that passed");
  assert.equal(runs(), n + 1);
  P.setKeys(null, ["job_guard="]);
  J.end(h.sys, v.id, "discarded");
});

test("hire jobs: stage, who it waits for; orphans are helpers alive for a closed job; pending keeps the daemon", () => {
  const h = herdr();
  clean(h);
  lead(h);
  const v = J.create(h.sys, { leader: "boss", brief });
  const t = job(v.id).terminal;
  const l = J.listView(h.sys, { leader: "boss" });
  const mine = l.jobs.find((x) => x.id === v.id);
  assert.deepEqual([mine.stage, mine.waitsFor], ["working", "helper"]);
  assert.equal(J.pending(), true);
  store.update((d) => Object.assign(d.jobs[v.id], { stage: "closed", cleaned: true, terminal: null })); // closed, yet its terminal lives
  assert.deepEqual(J.listView(h.sys).orphans.map((o) => o.terminal), [t]);
  store.update((d) => Object.assign(d.jobs[v.id], { cleaned: false }));
  assert.equal(J.pending(), true, "a closed job whose folder is still there keeps the daemon too");
  store.update((d) => Object.assign(d.jobs[v.id], { cleaned: true }));
});

test("no space and no Herdr terminal → refused (it would be invisible); an empty brief → refused", () => {
  const h = herdr();
  clean(h);
  store.update((d) => { d.hires.ghost = { name: "ghost", dir: repo, state: "asleep", session: "x", alarms: [] }; });
  assert.throws(() => J.create(h.sys, { leader: "ghost", brief }), /invisible/);
  const empty = path.join(root, "empty.md"); fs.writeFileSync(empty, "  \n");
  assert.throws(() => J.create(h.sys, { leader: "boss", brief: empty }), /empty/);
  store.update((d) => { delete d.hires.ghost; });
});

test("one launcher per job: a job someone is launching isn't launched twice (CLI and daemon race, measured 2026-12-08)", () => {
  const h = herdr();
  clean(h);
  lead(h);
  const v = J.create(h.sys, { leader: "boss", brief, noLaunch: true });
  store.update((d) => Object.assign(d.jobs[v.id], { held: false, launching: new Date().toISOString() }));
  assert.equal(J.launch(h.sys, v.id), null, "someone else holds the launch");
  J.tick(h.sys);
  assert.equal(job(v.id).stage, "queued");
  store.update((d) => { d.jobs[v.id].launching = new Date(Date.now() - 120_000).toISOString(); }); // a crashed launcher
  J.tick(h.sys);
  assert.equal(job(v.id).stage, "working");
  assert.match(J.contract(job(v.id)), /run it alone/);
  J.end(h.sys, v.id, "discarded");
});
