// Jobs: a hire hands work to a helper — a Claude Code with no name, in a folder of its own — and gets it back with
// `hire report`, without staying busy meanwhile. The job is the sensor, not `parent`: the helper is started with
// --no-parent, so its leader can sleep while it works, and the job stays in `hire jobs` until someone closes it.
// Design: cofoundy core/docs/research/2026-12-04_motor-unico/e4-lider-trabajador.md (E4a.1).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as H from "./herdr.mjs";
import * as RD from "./ready.mjs";
import * as A from "./actions.mjs";
import { Oops } from "./oops.mjs";

// stage → who it waits for. queued: a free place (or `--launch`, if held); working: the helper; the rest: the leader.
export const WAITS = { queued: "engine", working: "helper", "needs-input": "leader", delivered: "leader", down: "leader", closed: null, discarded: null };
export const OPEN = ["queued", "working", "needs-input", "delivered", "down"];
const LIVE = ["working", "needs-input"];
const FINAL = ["closed", "discarded"];
export const MAX_WORKERS = 3; // per leader; config `max_workers`
export const BLOCKED_S = 120; // a helper on a dialog this long: its leader is told (config `job_blocked_s`)
const START_GRACE_MS = 15_000; // right after `hc run` a terminal may not be listed yet
const STORE_VARS = ["HIRES_HOME", "XDG_STATE_HOME", "HERDR_APP_HOME"]; // the store travels: the helper's `hire report` finds the same one
const ID_RE = /^[0-9a-f]{8}$/;
// Claude Code's "trust this folder?" (ready.mjs DIALOG). It asks for a folder the engine just made (a job with no
// --dir), and for a worktree whose repository has no trust entry of its own, even inside a folder the person trusted.
const TRUST_RE = /trust (?:the files in )?this folder|Is this a project you created or one you trust/i;

/** Would Claude Code open this folder without asking? It, or a folder above it, trusted in Claude Code's config
 * (read only). The engine answers the trust question for a helper only where the person already said yes. */
export function trustedByPerson(dir) {
  const file = path.join(process.env.CLAUDE_CONFIG_DIR || process.env.HOME || "", ".claude.json");
  let projects = {};
  try { projects = JSON.parse(fs.readFileSync(file, "utf8")).projects ?? {}; } catch { return false; }
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (projects[d]?.hasTrustDialogAccepted === true) return true;
    if (d === path.dirname(d)) return false;
  }
}

const jobsOf = (db) => db.jobs ?? {};
const list = (v) => (Array.isArray(v) ? v.map(String) : typeof v === "string" && v.trim() ? [v] : []);
const now0 = () => new Date().toISOString();

function need(db, id) {
  const j = jobsOf(db)[id];
  if (!j) throw new Oops(`hire: no job ${id} (hire jobs)`);
  return j;
}

/** A helper only hands its own job back: everything else of `hire job` is the leader's (correctness, not security). */
function notHelper() {
  if (process.env.HIRE_JOB) throw new Oops(`hire: this is the helper of job ${process.env.HIRE_JOB}: it only runs hire report`);
}

/** --timeout: 90s, 30m, 2h, 1d or seconds → seconds, or null. */
export function seconds(v) {
  if (v == null || v === true) return null;
  const m = String(v).trim().match(/^(\d+)\s*(s|m|h|d)?$/i);
  if (!m) throw new Oops(`hire: --timeout takes 90s, 30m, 2h or 1d (got ${v})`);
  return Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[(m[2] ?? "s").toLowerCase()];
}

/** The variables config `job_env` names, copied from whoever runs the command, plus its --env K=V. */
export function callerEnv(explicit = {}, cfg = store.config()) {
  const out = {};
  for (const k of list(cfg.job_env)) if (H.ENV_KEY.test(k) && process.env[k] != null) out[k] = process.env[k];
  for (const k of Object.keys(explicit)) if (!H.ENV_KEY.test(k)) throw new Oops(`hire: --env ${k}: a variable name is letters, digits and _`);
  return { ...out, ...explicit };
}

/** The stored env plus the one of whoever relaunches it (--launch, --revise): it adds, never takes away; for a variable
 * both have, the relauncher's value wins (E4-12 #3). */
export const addEnv = (stored = {}, caller = {}) => ({ ...stored, ...caller });

function root(cfg = store.config()) {
  const w = typeof cfg.job_worktrees === "string" && cfg.job_worktrees.trim() ? cfg.job_worktrees.replace(/^~(?=\/|$)/, process.env.HOME ?? "") : null;
  return path.resolve(w ?? `${store.paths().home}-jobs`);
}

function git(sys, cwd, args) {
  const r = sys.exec("git", ["-C", cwd, ...args], { timeout: 30_000 });
  return { ok: r.code === 0, out: (r.stdout ?? "").trim(), err: (r.stderr || r.stdout || "").trim() };
}

/** Where the helper works: with --dir D, a git worktree of D on branch job/<id>; without, an empty folder. */
function workFolder(sys, id, dir, cfg) {
  const base = root(cfg);
  if (dir) {
    const abs = path.resolve(dir);
    if (!fs.existsSync(abs)) throw new Oops(`hire: no folder ${abs}`);
    const top = git(sys, abs, ["rev-parse", "--show-toplevel"]);
    if (!top.ok || !top.out) throw new Oops(`hire: --dir ${abs} is not a git repository (leave --dir out for a folder of its own)`);
    const wt = path.join(base, path.basename(top.out), `job-${id}`);
    fs.mkdirSync(path.dirname(wt), { recursive: true });
    const add = git(sys, top.out, ["worktree", "add", wt, "-b", `job/${id}`]);
    if (!add.ok) throw new Oops(`hire: git worktree add failed: ${R.oneLine(add.err, 300)}`);
    return { dir: wt, repo: top.out, branch: `job/${id}` };
  }
  const wt = path.join(base, "_no-git", `job-${id}`);
  fs.mkdirSync(wt, { recursive: true });
  return { dir: wt, repo: null, branch: null };
}

/** Where on the PATH (or the absolute path) a program is, or null. */
function which(prog) {
  if (prog.includes("/")) return fs.existsSync(prog) ? prog : null;
  for (const d of (process.env.PATH ?? "").split(path.delimiter)) {
    const p = path.join(d, prog);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
  }
  return null;
}

/** config `job_guard`: an argv with {brief} and {dir}. It runs before anything starts; not 0 → the job isn't made.
 * A program or an absolute path in it that doesn't exist fails closed. */
export function runGuard(sys, cfg, { brief, dir }) {
  const g = cfg.job_guard;
  if (g == null || g === "") return null;
  const argv = Array.isArray(g) ? g.map(String) : String(g).trim().split(/\s+/);
  if (!argv.length || !argv[0]) return null;
  const missing = [which(argv[0]) ? null : argv[0], ...argv.slice(1).filter((a) => /^(\/|~\/)/.test(a) && !a.includes("{") && !fs.existsSync(a.replace(/^~/, process.env.HOME ?? "")))].find(Boolean);
  if (missing) throw new Oops(`hire: job_guard not found: ${missing} (hire set --global job_guard=…)`);
  const args = argv.slice(1).map((a) => a.replaceAll("{brief}", brief).replaceAll("{dir}", dir));
  const r = sys.exec(argv[0], args, { timeout: 120_000 });
  if (r.code !== 0) throw new Oops(`hire: job_guard said no (exit ${r.code}):\n${`${r.stdout ?? ""}${r.stderr ?? ""}`.trim()}`);
  return r;
}

/** The permissions the engine gives a helper, and they are enough to hand the job back: report, read its control
 * folder, write in its own folder. Its person's own settings still apply on top (--settings adds to them): the engine
 * does not promise to contain the helper. */
export function settingsFor(job, { leader, cfg = store.config(), cli = A.cliRef() } = {}) {
  const abs = (p) => `/${path.resolve(p)}`; // `//abs/path`: one slash would be read relative to settings.json
  // path rules on Edit cover every tool that writes (Write, MultiEdit…): Claude Code warns a Write(path) rule never matches
  const allow = [...new Set(["Bash(hire report:*)", `Bash(${cli} report:*)`]), `Read(${abs(job.control)}/**)`,
    `Edit(${abs(job.dir)}/**)`, ...list(leader?.job_allow ?? cfg.job_allow)];
  const deny = [...list(leader?.job_deny ?? cfg.job_deny), `Edit(${abs(store.paths().home)}/**)`];
  return { permissions: { allow, deny } };
}

export function contract(job, cli = A.cliRef()) {
  return [`You are the helper of job ${job.id}, for ${job.leader}. Its brief is ${job.control}/brief.md.`,
    `Work only in your folder, ${job.dir}; write files with the Write and Edit tools.`,
    `The report command is the one command you are allowed: run it alone, not chained to another one.`,
    `When you are done, write what you did in a file in your folder and run: ${cli} report --file <that file> --status done`,
    `(--status failed if you couldn't do it). If you need something from ${job.leader} to go on, run`,
    `${cli} report --file <file with your question> --status needs-input and end your turn: the answer is typed in here.`].join(" ");
}

function promptFor(job) {
  const note = job.round > 1 ? ` This is round ${job.round}: ${job.control}/note-${job.round}.md says what to change.` : "";
  return `Your job ${job.id} is in ${job.control}/brief.md.${note} Read it and do it.`;
}

/** The argv that starts the helper in its folder: a login shell (for the person's PATH), then env and claude. No
 * shell is left behind: when its Claude ends, the terminal ends, and the job is down. */
export function workerArgv(job, { env, settings, cli }) {
  const sh = H.loginShell();
  const vars = Object.entries(env).filter(([k]) => H.ENV_KEY.test(k)).map(([k, v]) => `${k}=${v}`);
  return [sh, "-lic", 'cd -- "$1" || exit 1; shift; exec "$@"', sh, job.dir, "env", ...vars,
    "claude", "--permission-mode", "dontAsk", "--settings", settings, "--append-system-prompt", contract(job, cli), promptFor(job)];
}

function liveCount(db, leader) {
  return Object.values(jobsOf(db)).filter((j) => j.leader === leader && LIVE.includes(j.stage)).length;
}
const maxWorkers = (cfg) => (Number(cfg.max_workers) > 0 ? Number(cfg.max_workers) : MAX_WORKERS);

/** Starts the helper of a job (queued → working). → its terminal, or throws (the job goes down). */
export function launch(sys, id) {
  // one launcher per job: the CLI (--revise, --launch, a new job) and the daemon's pass can both see it queued
  const mine = store.update((d) => {
    const j = need(d, id);
    if (j.stage !== "queued" || (j.launching && Date.now() - Date.parse(j.launching) < 60_000)) return false;
    j.launching = now0();
    return true;
  });
  if (!mine) return null;
  const db = store.load();
  const job = need(db, id);
  const cfg = store.config();
  const cli = A.cliRef();
  const settings = path.join(job.control, "settings.json");
  store.writeAtomic(settings, JSON.stringify(settingsFor(job, { leader: db.hires[job.leader], cfg, cli }), null, 2) + "\n");
  const env = { ...job.env, HIRE_JOB: id }; // its own id, whatever --env said
  for (const k of STORE_VARS) if (process.env[k]) env[k] = process.env[k];
  const argv = workerArgv(job, { env, settings, cli });
  const r = sys.exec("hc", ["run", "--bg", "--no-parent", "--no-notify", "--json", "--name", `job-${id}-${job.round}`, "--cwd", job.dir,
    "--label", `hire_job=${id}`, "--label", `herdr.space=${job.space}`, "--label", `herdr.tab=${job.tab}`, "--", ...argv]);
  let t = null;
  try { t = JSON.parse(r.stdout)?.address ?? null; } catch { /* not JSON */ }
  if (r.code !== 0 || !t) {
    const why = R.oneLine((r.stderr || r.stdout || "").trim(), 300) || `hc run exit ${r.code}`;
    store.update((d) => Object.assign(need(d, id), { stage: "down", since: now0(), terminal: null, launching: null, lastError: `didn't start: ${why}` }));
    throw new Oops(`hire: Herdr didn't start the helper of job ${id}: ${why}`);
  }
  store.update((d) => Object.assign(need(d, id), { stage: "working", since: now0(), startedAt: now0(), terminal: t, held: false, told: {}, blockedSince: null, lastError: null, launching: null }));
  A.log(`job ${id}: helper ${t} for ${job.leader} (round ${job.round})`);
  return t;
}

/** Launch it if its leader has a free place; else it waits in the queue (the daemon launches it later). */
function launchIfRoom(sys, id) {
  const db = store.load(), j = need(db, id);
  if (j.held || liveCount(db, j.leader) >= maxWorkers(store.config())) return null;
  return launch(sys, id);
}

/** `hire job <leader> --brief F [--dir D] [--env K=V]… [--timeout T] [--no-launch]` */
export function create(sys, { leader, brief, dir, env = {}, timeout, noLaunch = false }) {
  notHelper();
  if (!leader) throw new Oops("hire job <leader> --brief <file.md> [--dir D] [--env K=V]… [--timeout T] [--no-launch]");
  if (typeof brief !== "string") throw new Oops("hire job: --brief <file.md> is the job");
  const db0 = store.load();
  const lead = db0.hires[leader];
  if (!lead) throw new Oops(`hire: nobody is called "${leader}"`);
  let text;
  try { text = fs.readFileSync(path.resolve(brief), "utf8"); } catch { throw new Oops(`hire: can't read the brief ${brief}`); }
  if (!text.trim()) throw new Oops(`hire: the brief ${brief} is empty`);
  // where it shows: its leader's space and tab; a leader with none (external) uses this terminal's; with neither, no
  const here = process.env.HC_TERMINAL_ID ? H.placeOf(sys, process.env.HC_TERMINAL_ID) : null;
  const place = lead.space && lead.tab ? { space: lead.space, tab: lead.tab } : here ? { space: here.space, tab: here.tab } : null;
  if (!place) throw new Oops(`hire: ${leader} has no space in Herdr and this isn't a Herdr terminal: its helper would be invisible`);
  const cfg = store.config();
  const secs = seconds(timeout);
  const vars = callerEnv(env, cfg);
  let id;
  do id = crypto.randomBytes(4).toString("hex"); while (jobsOf(store.load())[id]);
  const control = path.join(store.paths().home, "jobs", id);
  fs.mkdirSync(control, { recursive: true });
  const copy = path.join(control, "brief.md");
  fs.writeFileSync(copy, text);
  let work;
  try {
    runGuard(sys, cfg, { brief: copy, dir: path.resolve(dir ?? lead.dir ?? process.cwd()) });
    work = workFolder(sys, id, dir, cfg);
  } catch (e) {
    fs.rmSync(control, { recursive: true, force: true });
    throw e;
  }
  const me = A.me(db0);
  const job = {
    id, leader, title: R.oneLine((text.match(/^#+\s*(.+)$/m)?.[1] ?? text.trim().split("\n")[0]).trim(), 120),
    requester: { hire: me?.name ?? null, session: process.env.CLAUDE_CODE_SESSION_ID ?? null, terminal: process.env.HC_TERMINAL_ID ?? null },
    brief: path.resolve(brief), control, dir: work.dir, repo: work.repo, branch: work.branch, space: place.space, tab: place.tab,
    stage: "queued", round: 1, terminal: null, env: vars, timeout: secs, held: Boolean(noLaunch), created: now0(), since: now0(),
    notice: "none", told: {},
  };
  store.update((d) => { (d.jobs ??= {})[id] = job; });
  A.log(`job ${id}: for ${leader}${work.branch ? ` on ${work.branch}` : ""}`);
  if (!noLaunch) launchIfRoom(sys, id);
  A.ensureDaemon();
  return view(store.load().jobs[id]);
}

/** Tell the leader (or, if it's gone, the hire that asked for the job); the notice says what happened. */
function tellAbout(sys, id, text, kind) {
  const j = need(store.load(), id);
  const hires = store.load().hires;
  const to = hires[j.leader] && !j.leaderReleased ? j.leader : j.requester?.hire && hires[j.requester.hire] ? j.requester.hire : null;
  let notice;
  if (!to) notice = "error: leader released";
  else try { A.tell(sys, to, text, { from: `job:${id}`, kind }); notice = "sent"; } catch (e) { notice = `error: ${R.oneLine(e.message, 120)}`; }
  store.update((d) => { if (d.jobs?.[id]) d.jobs[id].notice = notice; });
  return notice;
}

/** `hire report [--file F] [--status done|failed|needs-input]`, from inside a helper: its own job only. The stage is
 * written first; then the leader is told. Its terminal is closed by the daemon's next pass, not here (this runs in it). */
export function report(sys, { file, status = "done" }) {
  const id = process.env.HIRE_JOB;
  if (!id) throw new Oops("hire report runs inside a job's helper (no HIRE_JOB here)");
  if (!["done", "failed", "needs-input"].includes(status)) throw new Oops("hire report --status done|failed|needs-input");
  const j0 = need(store.load(), id);
  if (!LIVE.includes(j0.stage)) throw new Oops(`hire: job ${id} is ${j0.stage}; a report goes in while it is working`);
  let copy = null;
  if (file) {
    let text;
    try { text = fs.readFileSync(path.resolve(file), "utf8"); } catch { throw new Oops(`hire: can't read ${file}`); }
    copy = path.join(j0.control, `report-${j0.round}${status === "needs-input" ? `-q${Date.now()}` : ""}.md`);
    fs.writeFileSync(copy, text);
  }
  const stage = status === "needs-input" ? "needs-input" : "delivered";
  store.update((d) => Object.assign(need(d, id), { stage, since: now0(), result: status === "needs-input" ? need(d, id).result ?? null : status,
    report: { status, file: copy, at: now0() }, notice: "pending" }));
  const j = need(store.load(), id);
  const what = status === "needs-input" ? `needs something to go on` : status === "done" ? "is done" : "couldn't be done";
  const next = status === "needs-input" ? `Answer: hire job --reply ${id} --file <answer.md>`
    : `Close it: hire job --close ${id}; or ask for changes: hire job --revise ${id} --note "…"`;
  const notice = tellAbout(sys, id, `Job ${id} (${R.oneLine(j.title, 80)}) ${what}${copy ? `: ${copy}` : ""}${j.branch ? ` · branch ${j.branch}` : ""}. ${next}`, `job-${status}`);
  A.ensureDaemon();
  return { id, stage, notice };
}

/** `hire job --reply <id> --file F`: the answer to a helper that asked (needs-input), typed into it. */
export function reply(sys, id, { file }) {
  notHelper();
  const j = need(store.load(), id);
  if (j.stage !== "needs-input") throw new Oops(`hire: job ${id} is ${j.stage}; --reply answers a helper that asked (needs-input)`);
  if (typeof file !== "string") throw new Oops(`hire job --reply ${id} --file <answer.md>`);
  let text;
  try { text = fs.readFileSync(path.resolve(file), "utf8"); } catch { throw new Oops(`hire: can't read ${file}`); }
  const copy = path.join(j.control, `reply-${Date.now()}.md`);
  fs.writeFileSync(copy, text);
  const r = sys.exec("hc", ["send", j.terminal, `${j.leader} answers your question on job ${id}: read ${copy} and go on.`], { timeout: 90_000, env: H.asEngine() });
  if (r.code !== 0) throw new Oops(`hire: couldn't type the answer into ${j.terminal}: ${R.oneLine((r.stderr || r.stdout || "").trim(), 200)}`);
  store.update((d) => Object.assign(need(d, id), { stage: "working", since: now0() }));
  return view(need(store.load(), id));
}

/** `hire job --revise <id> --note N [--env K=V]…`: one more round on the same folder, with the brief and the note. */
export function revise(sys, id, { note, env = {} }) {
  notHelper();
  const j = need(store.load(), id);
  if (!["delivered", "down"].includes(j.stage)) throw new Oops(`hire: job ${id} is ${j.stage}; --revise works on a delivered or down job`);
  if (typeof note !== "string" || !note.trim()) throw new Oops(`hire job --revise ${id} --note "what to change"`);
  if (j.terminal) H.killTerminal(sys, j.terminal);
  const round = j.round + 1;
  fs.writeFileSync(path.join(j.control, `note-${round}.md`), note.endsWith("\n") ? note : `${note}\n`);
  const vars = addEnv(j.env, callerEnv(env));
  store.update((d) => Object.assign(need(d, id), { stage: "queued", round, terminal: null, env: vars, held: false, since: now0(), result: null }));
  launchIfRoom(sys, id);
  A.ensureDaemon();
  return view(need(store.load(), id));
}

/** `hire job --launch <id> [--env K=V]…`: a held job leaves the queue (now, or when its leader has a free place). */
export function launchCmd(sys, id, { env = {} } = {}) {
  notHelper();
  const j = need(store.load(), id);
  if (j.stage !== "queued") throw new Oops(`hire: job ${id} is ${j.stage}; --launch starts a queued one`);
  store.update((d) => Object.assign(need(d, id), { held: false, env: addEnv(j.env, callerEnv(env)) }));
  launchIfRoom(sys, id);
  A.ensureDaemon();
  return view(need(store.load(), id));
}

/** Its folder goes only if nothing in it is uncommitted; the branch job/<id> always stays. → true if removed */
function removeFolder(sys, j) {
  if (!fs.existsSync(j.dir)) return true;
  if (j.repo) {
    const st = git(sys, j.dir, ["status", "--porcelain"]);
    if (!st.ok || st.out) return false;
    return git(sys, j.repo, ["worktree", "remove", j.dir]).ok;
  }
  try { fs.rmdirSync(j.dir); return true; } catch { return false; } // only an empty folder
}

/** A closed or discarded job: its helper's terminal goes (not from inside it: the daemon does that), then its folder. */
function finish(sys, id) {
  const j = need(store.load(), id);
  if (j.terminal) {
    if (j.terminal === process.env.HC_TERMINAL_ID) return; // its own terminal: the daemon's next pass
    H.killTerminal(sys, j.terminal);
  }
  const gone = removeFolder(sys, j);
  store.update((d) => Object.assign(need(d, id), { terminal: null, cleaned: true, kept: !gone }));
}

/** `hire job --close <id>` / `--discard <id>`. */
export function end(sys, id, how) {
  notHelper();
  const j = need(store.load(), id);
  if (FINAL.includes(j.stage)) throw new Oops(`hire: job ${id} is already ${j.stage}`);
  store.update((d) => Object.assign(need(d, id), { stage: how, since: now0() }));
  finish(sys, id);
  return view(need(store.load(), id));
}

// ── what shows ──
export function view(j, now = new Date()) {
  return {
    id: j.id, leader: j.leader, leaderReleased: Boolean(j.leaderReleased), title: j.title, stage: j.stage, round: j.round,
    waitsFor: WAITS[j.stage] ?? null, since: j.since, result: j.result ?? null, report: j.report ?? null,
    dir: j.dir, branch: j.branch ?? null, repo: j.repo ?? null, kept: Boolean(j.kept), terminal: j.terminal ?? null,
    requester: j.requester ?? null, notice: j.notice ?? "none", held: Boolean(j.held), timeout: j.timeout ?? null,
    lastError: j.lastError ?? null, created: j.created, ago: R.ago(j.since, now),
  };
}

/** Terminals of helpers (label hire_job) whose job is closed, discarded or gone: they should not be alive. */
export function orphans(sys, db = store.load()) {
  const d = (() => { const r = sys.exec("hc", ["ls", "--json"]); try { return JSON.parse(r.stdout); } catch { return null; } })();
  const out = [];
  for (const t of d?.terminals ?? []) {
    if (!/^job-[0-9a-f]{8}-\d+$/.test(t.name ?? "")) continue;
    const g = H.hcGet(sys, t.address);
    const id = g?.labels?.hire_job;
    if (!id) continue;
    const j = jobsOf(db)[id];
    if (!j || FINAL.includes(j.stage)) out.push({ terminal: t.address, job: id, stage: j?.stage ?? null });
  }
  return out;
}

export function listView(sys, { leader } = {}) {
  const db = store.load();
  const jobs = Object.values(jobsOf(db)).filter((j) => !leader || j.leader === leader).map((j) => view(j));
  return { jobs, orphans: orphans(sys, db) };
}

export function jobsLine(v) {
  const who = { engine: "the engine", helper: "its helper", leader: v.leader }[v.waitsFor] ?? "nobody";
  return `${v.id}  ${v.stage.padEnd(11)} ${v.leader.padEnd(12)} ${R.oneLine(v.title, 60)}${v.stage === "closed" || v.stage === "discarded" ? "" : ` · waits for ${who} (${v.ago ?? ""})`}${v.kept ? ` · folder kept: ${v.dir}` : ""}`;
}

/** For the roster: how many open jobs a leader has, and how many wait for it. */
export function summary(name, db = store.load()) {
  const mine = Object.values(jobsOf(db)).filter((j) => j.leader === name && OPEN.includes(j.stage));
  return mine.length ? { open: mine.length, forIt: mine.filter((j) => WAITS[j.stage] === "leader").length } : null;
}

/** For the card: one line per open job, its stage and who it waits for. */
export function cardLines(name, db = store.load(), now = new Date()) {
  return Object.values(jobsOf(db)).filter((j) => j.leader === name && OPEN.includes(j.stage))
    .map((j) => `${R.oneLine(j.title, 48)} · ${j.stage} · waits for ${{ engine: "a free place", helper: "its helper", leader: "it" }[WAITS[j.stage]]} · ${R.ago(j.since, now) ?? ""}`.replace(/ · $/, ""));
}

/** Open jobs of a hire (forget refuses with them). */
export const openOf = (name, db = store.load()) => Object.values(jobsOf(db)).filter((j) => j.leader === name && OPEN.includes(j.stage));

/** `hire release`: its jobs stay, marked; they show in release's JSON. → their ids */
export function released(name) {
  return store.update((d) => {
    const ids = [];
    for (const j of Object.values(jobsOf(d))) if (j.leader === name && OPEN.includes(j.stage)) { j.leaderReleased = true; ids.push(j.id); }
    return ids;
  });
}

/** Anything for the daemon: an open job, or a finished one whose terminal or folder is still there. */
export function pending(db = store.load()) {
  return Object.values(jobsOf(db)).some((j) => OPEN.includes(j.stage) || (FINAL.includes(j.stage) && (!j.cleaned || j.terminal)));
}

// ── the daemon's pass ──
export function tick(sys, now = new Date()) {
  const db = store.load();
  const all = Object.values(jobsOf(db));
  if (!all.length) return [];
  const ls = H.hcLs(sys);
  if (!ls) return ["jobs: hc didn't answer"];
  const cfg = store.config();
  const out = [];
  const blockedS = Number(cfg.job_blocked_s) > 0 ? Number(cfg.job_blocked_s) : BLOCKED_S;
  for (const j0 of all) {
    const id = j0.id;
    try {
      const j = need(store.load(), id);
      const e = j.terminal ? ls[j.terminal] : null;
      const live = Boolean(e) && (e.state ?? "live") === "live";
      if (["delivered", ...FINAL].includes(j.stage) && j.terminal) { // `report`, --close, --discard can't close the terminal they run in
        if (live) H.killTerminal(sys, j.terminal);
        store.update((d) => { need(d, id).terminal = null; });
        out.push(`job ${id}: its helper's terminal closed (${j.stage})`);
      }
      if (FINAL.includes(j.stage) && !need(store.load(), id).cleaned) { finish(sys, id); continue; }
      if (LIVE.includes(j.stage)) {
        const started = Date.parse(j.startedAt ?? j.since ?? 0);
        if (!live && now - started > START_GRACE_MS) {
          store.update((d) => Object.assign(need(d, id), { stage: "down", since: now.toISOString(), terminal: null }));
          tellAbout(sys, id, `Job ${id} (${R.oneLine(j.title, 80)}): its helper's terminal ended while it was ${j.stage}. hire job --revise ${id} --note "…" starts another, or --close ${id}`, "job-failed");
          out.push(`job ${id}: down (its terminal ended)`);
          continue;
        }
        if (live && e.agent && !/claude/.test(e.agent) && now - started > 60_000) { // its Claude ended and something else runs there
          H.killTerminal(sys, j.terminal);
          store.update((d) => Object.assign(need(d, id), { stage: "down", since: now.toISOString(), terminal: null }));
          tellAbout(sys, id, `Job ${id} (${R.oneLine(j.title, 80)}): its helper's Claude ended while it was ${j.stage}. hire job --revise ${id} --note "…" starts another, or --close ${id}`, "job-failed");
          out.push(`job ${id}: down (its Claude ended)`);
          continue;
        }
        // the trust question, on a folder the engine just made, or on a worktree of a repository the person trusts
        if (live && !j.trusted && now - started < 180_000 && (!j.repo || trustedByPerson(j.repo))) {
          const screen = RD.readScreen(sys, j.terminal) ?? "";
          if (TRUST_RE.test(screen.slice(-3000)) && screen.includes(j.dir)) {
            sys.exec("hc", ["keys", j.terminal, "down", "enter"], { env: H.asEngine() });
            store.update((d) => { need(d, id).trusted = true; });
            out.push(`job ${id}: trusted its own new folder ${j.dir}`);
          }
        }
        const st = typeof e?.status === "string" ? e.status : e?.status?.state;
        if (live && st === "blocked") {
          const since = j.blockedSince ? Date.parse(j.blockedSince) : null;
          if (!since) store.update((d) => { need(d, id).blockedSince = now.toISOString(); });
          else if (now - since > blockedS * 1000 && !j.told?.blocked) {
            const screen = R.oneLine((RD.readScreen(sys, j.terminal) ?? "").trim().split("\n").slice(-12).join(" / "), 600);
            store.update((d) => { need(d, id).told = { ...(need(d, id).told ?? {}), blocked: now.toISOString() }; });
            tellAbout(sys, id, `Job ${id}: its helper (${j.terminal}) is stuck on a question for ${Math.round((now - since) / 1000)} s. Its screen: ${screen}`, "job-blocked");
            out.push(`job ${id}: blocked, its leader told`);
          }
        } else if (j.blockedSince) store.update((d) => { need(d, id).blockedSince = null; });
        if (j.timeout && j.stage === "working" && now - started > j.timeout * 1000 && !j.told?.timeout) {
          store.update((d) => { need(d, id).told = { ...(need(d, id).told ?? {}), timeout: now.toISOString() }; });
          tellAbout(sys, id, `Job ${id} (${R.oneLine(j.title, 80)}) is past its --timeout and still working (not stopped).`, "job-timeout");
          out.push(`job ${id}: past its timeout`);
        }
      }
      if (j.stage === "queued" && !j.held && liveCount(store.load(), j.leader) < maxWorkers(cfg)) {
        try { const t = launch(sys, id); if (t) out.push(`job ${id}: out of the queue in ${t}`); } catch (err) {
          tellAbout(sys, id, `Job ${id}: ${err.message}`, "job-failed");
          out.push(`job ${id}: ${err.message}`);
        }
      }
    } catch (err) {
      out.push(`job ${id}: ${err.message}`);
    }
  }
  return out;
}
