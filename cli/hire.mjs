#!/usr/bin/env node
// hire — named Claude Code agents that live in Herdr, sleep when they're done and wake when someone calls them.
import fs from "node:fs";
import http from "node:http";
import crypto from "node:crypto";
import * as store from "./store.mjs";
import * as R from "./rules.mjs";
import * as A from "./actions.mjs";
import * as attention from "./attention.mjs";
import * as Sleep from "./sleep.mjs";
import { realSys } from "./herdr.mjs";
import * as S from "./service.mjs";
import { repair } from "./repair.mjs";
import * as ID from "./identity.mjs";
import * as P from "./plug.mjs";
import * as X from "./external.mjs";
import * as LS from "./listens.mjs";
import * as WT from "./waits.mjs";
import * as J from "./jobs.mjs";

const HELP = `hire — Claude Code agents in Herdr with a name and a memory, asleep until there's work

  hire <name> --about "what it does" [--dir D] [-- <claude flags>]
                                        hire one: its own space, its face, its first hello
  hire tell <name> <message…>           write to it; asleep, it wakes up with your message
      [--id ID] [--env K=V]… [--urgent] [--hold-if-focused S] [--json]
                                        --json: queue it and return {id, queued}; the daemon delivers it
  hire untell <name> <id>               take back a message not delivered yet
  hire alarm <name> --at <when> [msg]   wake it at a time (+30m, +2h, +1d, 09:30, ISO)
  hire sleep [--why W] [--note N] [--until <when>] [--now]
                                        (inside a hire) fall asleep when this turn ends
  hire wake <name> [--focus]            wake it now, by hand (--focus: where it lives, in front)
  hire who <name|session> [--json]      who a name or a session is, and where it lives
  hire ls [--json]                      who exists, awake or asleep, and what wakes them
  hire adopt <name> [--about A] [--group G] [--plain]
                                        this Claude Code session becomes a hire
  hire adopt <name> --session ID --dir D [--terminal T | --state asleep --space SP --tab TB]
             [--group G] [--plain] [--json] [-- <claude flags>]
                                        a session becomes a hire, from outside it
                                        (a name lives in one session: --relevo --why W moves it on purpose)
  hire set <name> key=value…            a per-hire key (idle_sleep, before_sleep, debounce, group…); key= unsets
  hire set --global key=value…          a config key (place_cmd, face_cmd, faces, attend, sign, debounce_s…)
  hire listen <name> --from WHO [--why W] [--until T] [--hours "L-V 09:00-18:00 America/Lima"] [--take] [--id ID] [--json]
                                        a message from WHO is for it (one hire per sender: --take moves it here)
  hire drop <name> --from WHO | --id ID [--json]   stop listening
  hire ls --listens [--hire H] [--by-from] [--ended] [--json]   every box's listens (from the shared listens file); --ended: the ended ones too
  hire event --from WHO [--urgent] [--id ID] [--json] -- <text…>
                                        a message from WHO: to the hire of this box that listens to it; out of its
                                        hours it waits for the opening unless --urgent
  hire hold <name> --until T [--then TEXT] [--json] | --off    a meeting: it doesn't sleep before T; TEXT at T
  hire wait <name> --for <terminal|hire> [--why W] [--json] | --off [--for X]
                                        it is told when that one ends its turn (and doesn't ask its person meanwhile)
  hire job <leader> --brief <file.md> [--dir D] [--env K=V]… [--timeout T] [--no-launch] [--json]
                                        hand a job to a helper: a Claude Code with no name, in a folder of its own
                                        (with --dir, a git worktree of D on branch job/<id>), in its leader's space;
                                        it hands the job back with hire report, and its leader can sleep meanwhile
  hire job --reply <id> --file F        answer a helper that asked (needs-input)
  hire job --revise <id> --note N       one more round on the same folder (delivered or down)
  hire job --launch <id> | --close <id> | --discard <id>
                                        start a held job · close it · drop it (its folder stays if it has changes)
  hire jobs [<leader>] [--json]         the jobs: stage, round, who they wait for and since when
  hire report [--file F] [--status done|failed|needs-input]
                                        (inside a helper) hand the job back to its leader
  hire release <name> [--json]          let it go without touching its terminal; prints what it had queued
  hire forget <name> [--with-jobs]      remove it (its conversation stays in Claude Code); with open jobs, only
                                        with --with-jobs, which discards them first
  hire screen <name>                    its last screen before it fell asleep
  hire history <name> [--turns N] [--full] [--json]
                                        its last turns, read from its Claude Code conversation
  hire attach <name> --external --dir D [--claude-config C] [--status CMD] [--start CMD] [--stop CMD]
             [--tell CMD] [--where TEXT] [--about A] [--group G]
                                        an agent that runs outside Herdr (a service, a chat bridge) shows here as
                                        its hire: space, face, card; Herdr never opens a second copy of it
  hire stop <name>                      stop an external hire (its --stop command)
  hire attend [hires|all]               who gets "needs you" and the usage-limit resume: hires, or every Claude
  hire attention [--json]               who needs you, what is stuck, which usage limits wait for their reset
  hire notify <text…>                   a system notification (what the daemon uses for stuck messages)
  hire webhook on [--port N] [--host H] | off   let anything POST /tell/<name>
  hire you [name]                       the name your messages carry (default: your login)
  hire sidebar [off]                    the Hires list in Herdr's sidebar (setup adds it once)
  hire setup                            install the card into Herdr and the hire command
  hire daemon status|stop [--json]      the small process that rings alarms and puts hires to sleep
  hire daemon on [--dry-run] | off      run it as a user service (launchd, systemd, Task Scheduler): it starts
                                        at login, so alarms ring after a restart without opening Claude Code
  hire repair [--cards]                 put hires back in their own space now (--cards: reopen lost cards)
  (hire new <name> … works too)
`;

const FLAGS = new Set(["json", "plain", "urgent", "now", "global", "take", "off", "listens", "by-from", "ended", "no-launch", "with-jobs"]); // take no value
const MANY = new Set(["env"]); // may repeat

function parse(argv) {
  const pos = [], opt = {}, rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") { rest.push(...argv.slice(i + 1)); break; }
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const v = argv[i + 1];
      let val = true;
      if (!FLAGS.has(k) && v !== undefined && !v.startsWith("--")) { val = v; i++; }
      if (MANY.has(k)) (opt[k] ??= []).push(val); else opt[k] = val;
    } else pos.push(a);
  }
  return { pos, opt, rest };
}

/** --env K=V (repeatable) → {K: V} */
function envOf(list = []) {
  const env = {};
  for (const kv of list) {
    const m = typeof kv === "string" && kv.match(/^([^=]+)=(.*)$/s);
    if (!m) throw new A.Oops(`hire: --env takes K=V (got ${kv})`);
    env[m[1]] = m[2];
  }
  return env;
}

const str = (v) => (typeof v === "string" ? v : undefined);

function line(f, now = new Date()) {
  const state = { awake: "awake", asleep: "💤 asleep", falling: "falling asleep", stopped: "stopped" }[f.state] ?? f.state;
  const next = R.nextAlarm(f);
  const bits = [state];
  if (f.why && f.state !== "awake") bits.push(`waits for: ${R.oneLine(f.why, 60)}`);
  if (next) bits.push(`⏰ ${R.shortTime(next.at, now)}`);
  const w = store.waiting(f.name, { all: true }).length;
  if (w) bits.push(`${w} message(s) waiting`);
  return `${f.name.padEnd(14)} ${bits.join(" · ")}${f.about ? `\n${"".padEnd(15)}${R.oneLine(f.about, 90)}` : ""}`;
}

function webhookUrl() {
  const w = store.config().webhook;
  return w ? `http://${w.host === "0.0.0.0" ? "<this machine>" : w.host || "127.0.0.1"}:${w.port}` : null;
}

async function daemonRun({ service = false } = {}) {
  const sys = realSys;
  const { pid } = store.paths();
  const other = A.daemonPid();
  if (other && other !== process.pid) {
    if (!service) { console.log(`daemon already running (${other})`); return; }
    try { process.kill(other, "SIGTERM"); } catch { /* gone */ } // the service takes over from an on-demand daemon
    for (let i = 0; i < 30 && A.daemonPid() === other; i++) await new Promise((r) => setTimeout(r, 100));
  }
  store.writeAtomic(pid, String(process.pid));
  A.log(`daemon ${process.pid} up${service ? " (service)" : ""}`);
  const w = store.config().webhook;
  let server = null;
  if (w?.port && w?.token) {
    server = http.createServer((req, res) => webhook(sys, w, req, res));
    server.on("error", (e) => A.log(`webhook: ${e.message}`));
    server.listen(Number(w.port), w.host || "127.0.0.1", () => A.log(`webhook on ${w.host || "127.0.0.1"}:${w.port}`));
  }
  const bye = (code = 0) => { try { if (fs.readFileSync(pid, "utf8").trim() === String(process.pid)) fs.rmSync(pid, { force: true }); } catch { /* */ } process.exit(code); };
  process.on("SIGTERM", () => bye());
  process.on("SIGINT", () => bye());
  const guard = S.diskGuard({ notify: (t) => S.notify(sys, t), log: A.log });
  const state = {}, version = A.version(), started = Date.now();
  let empty = 0;
  for (;;) {
    try {
      if (fs.readFileSync(pid, "utf8").trim() !== String(process.pid)) break; // another daemon took over
    } catch (e) { if (!S.noSpace(e)) break; }
    const db = store.load();
    const n = Object.keys(db.hires).length;
    const jobs = J.pending(db); // an open job keeps it: its helper can end, time out or get stuck with no hire left
    empty = n || jobs || attention.wanted() ? 0 : empty + 1;
    if (S.idleExit({ empty, server, service })) break; // nobody to look after for 5 minutes
    for (const l of S.pass({ tick: () => [...(n ? A.tick(sys) : []), ...(jobs ? J.tick(sys) : []), ...attention.tick(sys)], repair: () => (n ? repair(sys) : []), guard, service, state })) A.log(l);
    // the service runs the CLI from where it is installed: a new version on disk means leave and be started again
    if (service && Date.now() - (state.versionAt ?? started) > 60_000 && (state.versionAt = Date.now()) && A.version() !== version) { A.log(`daemon ${process.pid}: version ${A.version()} on disk, restarting`); bye(75); }
    const busy = Object.values(db.hires).some((f) => f.state === "falling") || Object.keys(db.hires).some((k) => store.waiting(k, { all: true }).length);
    await new Promise((r) => setTimeout(r, busy ? 1000 : 2000));
  }
  A.log(`daemon ${process.pid} down`);
  bye();
}

function webhook(sys, w, req, res) {
  const send = (code, body) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  const url = new URL(req.url, "http://x");
  const m = url.pathname.match(/^\/tell\/([a-z][a-z0-9-]{0,31})\/?$/);
  if (req.method !== "POST" || !m) return send(404, { error: "POST /tell/<name>" });
  const given = (req.headers.authorization ?? "").replace(/^Bearer\s+/i, "") || url.searchParams.get("token") || "";
  const ok = given.length === w.token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(w.token));
  if (!ok) return send(401, { error: "bad token" });
  let body = "";
  req.on("data", (c) => { body += c; if (body.length > 1_000_000) req.destroy(); });
  req.on("end", () => {
    let text = body, from = url.searchParams.get("from") || "webhook";
    try {
      const j = JSON.parse(body);
      if (j && typeof j === "object") { text = j.text ?? j.message ?? JSON.stringify(j); from = j.from ?? from; }
    } catch { /* plain text */ }
    try {
      const r = A.tell(sys, m[1], text, { from, kind: "webhook" });
      send(202, r);
    } catch (e) { send(e instanceof A.Oops ? 400 : 500, { error: e.message }); }
  });
}

/** Hire one: its own space, its name and what it does. */
function hireOne(sys, name, opt, rest) {
  const f = A.create(sys, { name, dir: opt.dir, about: typeof opt.about === "string" ? opt.about : "", flags: rest });
  console.log(`${f.name} is hired, in a space of its own (terminal ${f.terminal}). It will say hello, then fall asleep.\nWrite to it any time: hire tell ${f.name} "…"`);
  return 0;
}

async function main(argv) {
  const sys = realSys;
  const [cmd, ...more] = argv;
  const { pos, opt, rest } = parse(more);
  switch (cmd) {
    case undefined: case "help": case "--help": case "-h":
      console.log(HELP); return 0;
    case "--version": case "version":
      console.log(A.version()); return 0;
    case "new": {
      if (!pos[0]) throw new A.Oops("hire <name> --about \"...\" [--dir D]   (or: hire new <name>)");
      return hireOne(sys, pos[0], opt, rest);
    }
    case "tell": case "send": {
      const [name, ...words] = pos;
      if (!name) throw new A.Oops("hire tell <name> <message…>");
      let text = [...words, ...rest].join(" "); // after `--` the message is taken as is (it may start with a dash)
      if (!text && !process.stdin.isTTY) text = fs.readFileSync(0, "utf8");
      const env = envOf(opt.env);
      if (opt.json) { // a layer's tell: saved under the lock and back at once; the daemon delivers it
        console.log(JSON.stringify(P.tellQueued(name, text, { from: str(opt.from), id: str(opt.id), env, urgent: Boolean(opt.urgent), hold: str(opt["hold-if-focused"]) })));
        return 0;
      }
      if (opt.id || Object.keys(env).length || opt.urgent || opt["hold-if-focused"]) {
        const q = P.tellQueued(name, text, { from: str(opt.from), id: str(opt.id), env, urgent: Boolean(opt.urgent), hold: str(opt["hold-if-focused"]) });
        if (q.duplicate) { console.log(`${name} already has message ${q.id}`); return 0; }
        const r = A.reach(sys, name);
        console.log({ woke: `${name} is waking up; your message goes in when it's ready`, delivered: `${name} got it`, queued: `${name} gets your message soon (${r.state})`, nothing: "nothing to send" }[r.did]);
        return 0;
      }
      const r = A.tell(sys, name, text, { from: str(opt.from) });
      console.log({ woke: `${name} is waking up; your message goes in when it's ready`, delivered: `${name} got it`, queued: `${name} is busy (${r.state}); it gets your message when its turn ends`, nothing: "nothing to send" }[r.did]);
      return 0;
    }
    case "alarm": {
      const [name, ...words] = pos;
      if (!name || typeof opt.at !== "string") throw new A.Oops("hire alarm <name> --at <when> [message]");
      const a = A.alarm(name, opt.at, words.join(" "));
      console.log(`⏰ ${name} · ${R.shortTime(a.at)} · ${a.text}`);
      return 0;
    }
    case "sleep": {
      const r = A.sleepRequest(sys, { why: opt.why === true ? "" : opt.why, note: opt.note === true ? "" : opt.note, until: typeof opt.until === "string" ? opt.until : undefined, now: Boolean(opt.now) });
      const wakes = [`someone runs: hire tell ${r.name} "…"`];
      if (r.alarm) wakes.unshift(`its alarm at ${R.shortTime(r.alarm.at)}`);
      console.log(`${r.name} falls asleep as soon as this turn ends: end your turn now, with no more tool calls.\nIt wakes when ${wakes.join(", or ")}.${r.daemon ? "" : "\nWARNING: the hire daemon isn't running; run `hire daemon status`."}`);
      return 0;
    }
    case "wake": {
      if (!pos[0]) throw new A.Oops("hire wake <name>");
      const t = A.wake(sys, pos[0]);
      const st = store.load().hires[pos[0]]?.state;
      const front = opt.focus ? ID.focus(sys, pos[0]) : false; // `go NAME`: where it lives, in front
      if (opt.json) { console.log(JSON.stringify({ name: pos[0], terminal: t ?? null, state: st ?? null, ...(opt.focus ? { front } : {}) })); return 0; }
      console.log((st === "waking" ? `${pos[0]} is waking up in ${t}` : `${pos[0]} is awake (${t})`) + (opt.focus ? (front ? ", in front" : " (Herdr didn't bring it to the front)") : ""));
      return 0;
    }
    case "ls": {
      if (opt.listens) {
        const now = new Date(), me = LS.host();
        const pool = opt.ended ? Object.values(LS.fold(LS.rows())) : LS.open({ now, all: true }); // --ended: the ended ones too, with their status
        let list = pool.filter((l) => !str(opt.hire) || l.hire === opt.hire).map((l) => LS.view(l, now, me));
        const view = opt["by-from"] ? LS.byFrom(list) : list;
        if (opt.json) { console.log(JSON.stringify({ host: me, file: LS.file(), listens: view }, null, 2)); return 0; }
        if (!list.length) { console.log("Nobody listens to anyone."); return 0; }
        for (const l of list) console.log(`${l.from.padEnd(28)} → ${l.hire}${l.here ? "" : `@${l.host}`}${l.why ? ` · ${l.why}` : ""}${l.hours ? ` · ${l.hours}` : ""} · ${l.expired ? "ended" : "until"} ${String(l.until ?? "").slice(0, 10)}`);
        return 0;
      }
      const db = store.load();
      const fs_ = Object.values(db.hires);
      if (opt.json) { console.log(JSON.stringify({ hires: fs_.map(P.lsView), daemon: A.daemonPid() }, null, 2)); return 0; }
      if (!fs_.length) { console.log("No hires yet. Make one: hire new <name> --about \"what it does\""); return 0; }
      for (const f of fs_) console.log(line(f));
      if (!A.daemonPid()) console.log("\n(daemon not running: alarms won't ring. `hire daemon status` starts it)");
      return 0;
    }
    case "card": { // read by the card mod
      const f = store.load().hires[pos[0]];
      if (!f) { console.log(JSON.stringify({ missing: true, name: pos[0] })); return 0; }
      A.ensureDaemon();
      const view = Sleep.withCardLines(R.cardView(f, { face: A.shownFaces(f.name)[f.external && f.state !== "asleep" ? "awakeRel" : "asleepRel"], scene: A.scenes(f.name, f.about), waiting: store.waiting(f.name, { all: true }).length, webhook: webhookUrl(), jobs: J.cardLines(f.name) }), f.name);
      console.log(JSON.stringify(f.external ? { ...view, ...X.cardExtra(f) } : view));
      return 0;
    }
    case "roster": { // read by the sidebar mod
      const db = store.load();
      console.log(JSON.stringify({ hires: Object.values(db.hires).map((f) => ({ ...R.rosterView(f, { face: A.shownFaces(f.name, db), waiting: store.waiting(f.name, { all: true }).length, jobs: J.summary(f.name, db) }), group: f.group ?? null })) }));
      return 0;
    }
    case "sidebar": {
      const r = A.sidebar(pos[0] !== "off");
      console.log(r.message);
      return r.ok ? 0 : 1;
    }
    case "screen": {
      const file = `${store.paths().screens}/${pos[0]}.txt`;
      if (!fs.existsSync(file)) throw new A.Oops(`hire: no screen saved for ${pos[0]}`);
      process.stdout.write(fs.readFileSync(file, "utf8"));
      return 0;
    }
    case "history": return Sleep.historyCmd(pos, opt);
    case "who": return ID.whoCmd(sys, pos[0], { json: Boolean(opt.json) });
    case "adopt": {
      if (!pos[0]) throw new A.Oops("hire adopt <name> [--about \"...\"]   (from outside: --session ID --dir D)");
      if (opt.session !== undefined) {
        if (typeof opt.session !== "string") throw new A.Oops("hire adopt <name> --session <id> --dir <folder>");
        const f = P.adoptSession(sys, { name: pos[0], session: opt.session, dir: str(opt.dir), terminal: str(opt.terminal), group: str(opt.group), about: str(opt.about) ?? "", plain: Boolean(opt.plain), flags: rest, debounce: str(opt.debounce), state: str(opt.state), space: str(opt.space), tab: str(opt.tab), relevo: Boolean(opt.relevo), why: str(opt.why) });
        if (opt.json) console.log(JSON.stringify(P.lsView(f)));
        else console.log(`${f.name} is a hire now (${f.state}${f.terminal ? ` in ${f.terminal}` : ""}). Reach it with: hire tell ${f.name} "…"`);
        return 0;
      }
      const f = A.adopt(sys, { name: pos[0], about: str(opt.about) ?? "", relevo: Boolean(opt.relevo), why: str(opt.why) });
      const extra = { ...(opt.plain ? { plain: true } : {}), ...(str(opt.group) ? { group: opt.group } : {}), ...(rest.length ? { flags: rest } : {}) };
      if (Object.keys(extra).length) store.update((d) => Object.assign(d.hires[f.name], extra));
      console.log(`This session is now ${f.name}. Others reach it with: hire tell ${f.name} "…". Put it to sleep with: hire sleep --why "…"`);
      return 0;
    }
    case "set": {
      const name = opt.global ? null : pos[0];
      if (!opt.global && !name) throw new A.Oops("hire set <name> key=value…   (or: hire set --global key=value…)");
      const r = P.setKeys(name, opt.global ? pos : pos.slice(1));
      console.log(opt.json ? JSON.stringify({ name, ...(name ? {} : { global: true }), set: r }) : Object.entries(r).map(([k, v]) => `${name ?? "config"} · ${k} = ${v === null ? "(unset)" : JSON.stringify(v)}`).join("\n"));
      return 0;
    }
    case "untell": {
      if (!pos[0] || !pos[1]) throw new A.Oops("hire untell <name> <id>");
      const r = store.untell(pos[0], pos[1]);
      if (opt.json) console.log(JSON.stringify({ id: pos[1], result: r }));
      else console.log({ removed: `message ${pos[1]} taken back`, delivered: `message ${pos[1]} was already delivered`, missing: `${pos[0]} has no message ${pos[1]}` }[r]);
      return r === "removed" ? 0 : 1;
    }
    case "listen": {
      if (!pos[0]) throw new A.Oops("hire listen <name> --from <who> [--why W] [--until T] [--hours H] [--take] [--id ID]");
      try {
        const l = LS.listen(pos[0], { from: str(opt.from), why: opt.why, until: opt.until, hours: opt.hours, take: Boolean(opt.take), id: str(opt.id) });
        if (opt.json) console.log(JSON.stringify(l));
        else console.log(`${l.hire} ${l.state === "renewed" ? "still listens" : "listens"} to ${l.from}${l.hours ? ` (${l.hours}; out of it only urgent ones at once)` : ""}, until ${l.until.slice(0, 10)}${l.replaced ? `; ${l.replaced.hire} on ${l.replaced.host} no longer does` : ""}`);
        A.ensureDaemon();
        return 0;
      } catch (e) {
        if (!(e instanceof LS.Taken)) throw e;
        if (opt.json) console.log(JSON.stringify({ hire: pos[0], from: str(opt.from), taken: e.owner, error: e.message }));
        else console.error(e.message);
        return 3;
      }
    }
    case "drop": {
      if (!pos[0]) throw new A.Oops("hire drop <name> --from <who> | --id <listen id>");
      const r = LS.drop(pos[0], { from: str(opt.from), id: str(opt.id) });
      console.log(opt.json ? JSON.stringify({ hire: pos[0], ...r }) : `${pos[0]} no longer listens (${r.dropped.join(", ")})`);
      return 0;
    }
    case "event": {
      let text = [...pos, ...rest].join(" ");
      if (!text.trim() && !process.stdin.isTTY) text = fs.readFileSync(0, "utf8"); // a layer's text, as is
      const from = str(opt.from);
      if (!from || !text.trim()) throw new A.Oops("hire event --from <who> [--urgent] [--id ID] [--env K=V] -- <text…>");
      const out = P.event({ from, text, urgent: Boolean(opt.urgent), id: str(opt.id), env: envOf(opt.env), hold: str(opt["hold-if-focused"]) });
      if (out.listened === false) {
        if (opt.json) console.log(JSON.stringify(out));
        else console.error(out.elsewhere.length ? `hire: ${from} is listened on ${out.elsewhere.map((x) => `${x.host} (${x.hire})`).join(", ")}, not on this box` : `hire: nobody listens to ${from}`);
        return out.elsewhere.length ? 4 : 1;
      }
      console.log(opt.json ? JSON.stringify(out) : out.after ? `for ${out.hire}: out of its hours, it goes in at ${out.after}` : `for ${out.hire}: on its way`);
      return 0;
    }
    case "hold": {
      if (!pos[0] || (!opt.off && !str(opt.until))) throw new A.Oops("hire hold <name> --until <when> [--then TEXT] | --off");
      const h = WT.hold(pos[0], { until: str(opt.until), then: opt.then, off: Boolean(opt.off) });
      if (h) A.ensureDaemon();
      console.log(opt.json ? JSON.stringify({ name: pos[0], hold: h }) : h ? `${pos[0]} stays awake until ${h.until}` : `${pos[0]}: hold off`);
      return 0;
    }
    case "wait": {
      if (!pos[0]) throw new A.Oops("hire wait <name> --for <terminal|hire> [--why W] | --off [--for X]");
      if (opt.off) {
        const off = WT.unwait(pos[0], { for: opt.for });
        console.log(opt.json ? JSON.stringify({ name: pos[0], off: off.map((w) => w.for) }) : `${pos[0]} no longer waits for ${off.map((w) => w.for).join(", ") || "anything"}`);
        return 0;
      }
      const w = WT.wait(sys, pos[0], { for: str(opt.for), why: opt.why });
      A.ensureDaemon();
      console.log(opt.json ? JSON.stringify({ name: pos[0], wait: w }) : `${pos[0]} waits for ${w.for}: told when it ends its turn`);
      return 0;
    }
    case "release": {
      if (!pos[0]) throw new A.Oops("hire release <name> [--json]");
      try {
        const r = { ...P.release(sys, pos[0]), jobs: J.released(pos[0]) }; // its jobs stay, marked: hire jobs
        console.log(opt.json ? JSON.stringify(r) : `${r.name} is let go (its terminal stays as it is); ${r.queue.length} message(s) it had not received are printed with --json${r.jobs.length ? `; it leaves ${r.jobs.length} open job(s): hire jobs` : ""}`);
        return 0;
      } catch (e) {
        if (!(e instanceof P.Busy)) throw e;
        if (opt.json) console.log(JSON.stringify({ name: pos[0], busy: true, error: e.message }));
        else console.error(e.message);
        return 3;
      }
    }
    case "forget": case "rm": {
      if (!pos[0]) throw new A.Oops("hire forget <name> [--with-jobs]");
      const open = J.openOf(pos[0]);
      if (open.length && !opt["with-jobs"]) throw new A.Oops(`hire: ${pos[0]} has ${open.length} open job(s): hire jobs ${pos[0]}, or --with-jobs to discard them`);
      for (const j of open) J.end(sys, j.id, "discarded");
      A.forget(sys, pos[0]);
      console.log(`${pos[0]} is forgotten (its Claude Code conversation is still on disk)`);
      return 0;
    }
    case "job": {
      const env = envOf(opt.env);
      const act = ["reply", "revise", "launch", "close", "discard"].filter((k) => opt[k] !== undefined);
      if (act.length > 1) throw new A.Oops(`hire job: one of --${act.join(", --")} at a time`);
      const out = (v) => { console.log(opt.json ? JSON.stringify(v) : J.jobsLine(v)); return 0; };
      if (act.length) {
        const id = str(opt[act[0]]);
        if (!id) throw new A.Oops(`hire job --${act[0]} <id>`);
        if (act[0] === "reply") return out(J.reply(sys, id, { file: str(opt.file) }));
        if (act[0] === "revise") return out(J.revise(sys, id, { note: str(opt.note), env }));
        if (act[0] === "launch") return out(J.launchCmd(sys, id, { env }));
        return out(J.end(sys, id, act[0] === "close" ? "closed" : "discarded"));
      }
      return out(J.create(sys, { leader: pos[0], brief: str(opt.brief), dir: str(opt.dir), env, timeout: opt.timeout, noLaunch: Boolean(opt["no-launch"]) }));
    }
    case "jobs": {
      const r = J.listView(sys, { leader: pos[0] });
      if (opt.json) { console.log(JSON.stringify(r, null, 2)); return 0; }
      if (!r.jobs.length) console.log("No jobs.");
      for (const v of r.jobs) console.log(J.jobsLine(v));
      for (const o of r.orphans) console.log(`⚠️  ${o.terminal} is the helper of job ${o.job} (${o.stage ?? "gone"}) and still alive`);
      return 0;
    }
    case "report": {
      const r = J.report(sys, { file: str(opt.file), status: str(opt.status) ?? "done" });
      console.log(opt.json ? JSON.stringify(r) : `job ${r.id}: ${r.stage}${r.notice === "sent" ? ", its leader is told" : ` (${r.notice})`}. End your turn now.`);
      return 0;
    }
    case "webhook": {
      const c = store.config();
      if (pos[0] === "off") { delete c.webhook; store.saveConfig(c); A.stopDaemon(); A.ensureDaemon(); console.log("webhook off"); return 0; }
      if (pos[0] !== "on") { console.log(webhookUrl() ? `on: ${webhookUrl()} (token in ${store.paths().config})` : "off (hire webhook on)"); return 0; }
      c.webhook = { port: Number(opt.port || c.webhook?.port || 7717), host: typeof opt.host === "string" ? opt.host : c.webhook?.host || "127.0.0.1", token: c.webhook?.token || crypto.randomBytes(24).toString("hex") };
      store.saveConfig(c);
      A.stopDaemon();
      await new Promise((r) => setTimeout(r, 300));
      A.ensureDaemon();
      console.log(`webhook on: POST ${webhookUrl()}/tell/<name>\n\n  curl -X POST ${webhookUrl()}/tell/<name> -H "Authorization: Bearer ${c.webhook.token}" -d "the build is green"\n\nThe token is in ${store.paths().config}.`);
      return 0;
    }
    case "attach": {
      if (!pos[0] || !opt.external) throw new A.Oops("hire attach <name> --external --dir D [--claude-config C] [--status CMD] [--start CMD] [--stop CMD] [--tell CMD] [--where TEXT]");
      const f = X.attach(sys, { name: pos[0], dir: str(opt.dir), config: str(opt["claude-config"]), status: str(opt.status), start: str(opt.start), stop: str(opt.stop),
        tell: str(opt.tell), where: str(opt.where), about: str(opt.about), group: str(opt.group) });
      A.faces(f.name);
      A.paintLive();
      A.ensureDaemon();
      for (const l of X.step(sys, f.name)) A.log(l);
      const x = f.external;
      console.log(`${f.name} runs outside Herdr${x.where ? ` (${x.where})` : ""} and shows here as a hire${f.card ? " with its card" : ""}.`
        + `\n  state: ${x.status ? "from its status command" : "unknown (no --status)"} · conversation: ${f.session ? `session ${f.session}` : "none found yet"}${x.config ? ` in ${x.config}` : ""}`
        + `\n  ${x.tell ? `hire tell ${f.name} "…" reaches it through its tell command` : "no --tell: messages and alarms can't reach it from here"} · ${x.start ? `hire wake ${f.name} starts it` : "no --start"} · ${x.stop ? `hire stop ${f.name} stops it` : "no --stop"}`);
      return 0;
    }
    case "stop": {
      if (!pos[0]) throw new A.Oops("hire stop <name>");
      console.log(X.stop(sys, pos[0]));
      A.paintLive();
      return 0;
    }
    case "you": { // the name your messages carry, from the card or \`hire tell\`
      const c = store.config();
      if (pos[0]) { c.you = pos[0]; store.saveConfig(c); }
      console.log(c.you || process.env.USER || "someone");
      return 0;
    }
    case "attend": {
      const c = store.config();
      if (pos[0] === "all" || pos[0] === "hires") { c.attend = pos[0]; store.saveConfig(c); if (pos[0] === "all") A.ensureDaemon(); }
      else if (pos[0]) throw new A.Oops("hire attend [hires|all]");
      console.log(`attend → ${attention.settings().attend === "all" ? "every Claude in Herdr" : "hires only"}`);
      return 0;
    }
    case "attention": {
      const db = store.load(), att = db.attention ?? { needs: {}, limits: {} };
      const stuck = Object.values(db.hires).filter((f) => f.stuck).map((f) => ({ name: f.name, ...f.stuck }));
      const view = { attend: attention.settings().attend, needsYou: Object.entries(att.needs ?? {}).map(([terminal, x]) => ({ terminal, ...x })),
        stuck, limits: Object.entries(att.limits ?? {}).map(([terminal, x]) => ({ terminal, ...x })) };
      if (opt.json) { console.log(JSON.stringify(view, null, 2)); return 0; }
      for (const x of view.needsYou) console.log(`❓ ${(x.name || x.tabName || x.terminal).padEnd(14)} ${x.question}`);
      for (const x of view.stuck) console.log(`⚠️  ${x.name.padEnd(14)} ${x.n} message(s) not delivered: ${x.reason}`);
      for (const x of view.limits) console.log(`⏳ ${x.terminal.padEnd(14)} usage limit, resets ${x.when}${x.done ? " (resumed)" : ""}`);
      if (!view.needsYou.length && !view.stuck.length && !view.limits.length) console.log("Nobody is waiting on you.");
      return 0;
    }
    case "notify": {
      const text = pos.join(" ");
      if (!text.trim()) throw new A.Oops("hire notify <text…>");
      return S.notify(sys, text, { title: typeof opt.title === "string" ? opt.title : undefined }) ? 0 : 1;
    }
    case "setup":
      return A.setup(sys) ? 0 : 1;
    case "hook": { // Claude Code SessionStart: keep the card current and the daemon alive; never fails, prints nothing
      try {
        const inst = A.installedVersion();
        // a new version may draw new faces; a reinstall may have removed the mods or the command
        if (!A.mayInstall(inst)) return 0; // an older copy (a session opened before the update): leave the newer one
        if (!inst || inst.version !== A.version() || inst.cli !== A.CLI || !A.setupIntact()) { A.setup(sys, { quiet: true }); A.paintLive(); }
        if (Object.keys(store.load().hires).length || attention.wanted()) A.ensureDaemon();
      } catch (e) { A.log(`hook: ${e.message}`); }
      return 0;
    }
    case "daemon": {
      if (pos[0] === "run") { await daemonRun({ service: Boolean(opt.service) }); return 0; }
      if (pos[0] === "stop") {
        const p = A.stopDaemon();
        console.log(p ? `stopped ${p}` : "not running");
        if (p && S.installed()) console.log("(the service starts it again: hire daemon off stops it for good)");
        return 0;
      }
      if (pos[0] === "tick") { for (const l of [...A.tick(sys), ...repair(sys), ...attention.tick(sys, new Date(), { force: true })]) console.log(l); return 0; }
      if (pos[0] === "on") {
        const ref = { node: A.nodePath(), cli: A.CLI };
        if (opt["dry-run"] || opt.dry) { const r = S.on(sys, { ...ref, dry: true }); console.log(`${r.kind} → ${r.file}\n\n${r.text}`); return 0; }
        A.stopDaemon(); // the service's daemon takes its place
        const r = S.on(sys, ref);
        console.log(`daemon on as a ${r.kind} service and beating (${r.file}); log ${store.paths().log}`);
        return 0;
      }
      if (pos[0] === "off") {
        const r = S.off(sys);
        console.log(r.was ? `service off (${r.file} removed); the daemon goes back to starting on demand` : "the service wasn't on");
        return 0;
      }
      const p = A.daemonPid() ?? A.ensureDaemon();
      const b = S.readBeat();
      const age = b ? Math.round((Date.now() - Date.parse(b.at)) / 1000) : null;
      const svc = { kind: S.kind(), file: S.serviceFile(), on: S.installed() };
      if (opt.json) { console.log(JSON.stringify({ pid: p, alive: S.alive(), beat: b, beatAgeS: age, service: svc, log: store.paths().log }, null, 2)); return 0; }
      console.log(p ? `daemon running (pid ${p}) · log ${store.paths().log}` : `daemon not running · log ${store.paths().log}`);
      console.log(svc.on ? `service: on (${svc.kind} · ${svc.file})` : "service: off (hire daemon on keeps it running after a restart)");
      if (age != null) console.log(`heartbeat: ${age} s ago${S.alive() ? "" : " (stale)"}`);
      return 0;
    }
    case "repair": {
      const lines = repair(sys, { cards: Boolean(opt.cards) });
      console.log(lines.length ? lines.join("\n") : "nothing to repair");
      return 0;
    }
    default:
      // `hire scout --about "…"`: a name with --about or --dir hires it (a typo of a command has neither)
      if (/^[a-z][a-z0-9-]*$/.test(cmd) && (typeof opt.about === "string" || typeof opt.dir === "string")) return hireOne(sys, cmd, opt, rest);
      console.error(`hire: no command "${cmd}"\n\n${HELP}`);
      return 2;
  }
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
  if (e instanceof A.Oops || e instanceof S.Failed) { console.error(e.message); process.exitCode = e.exitCode ?? 1; } // a taken name or session: 3
  else { console.error(e?.stack ?? e); process.exitCode = 1; }
});
