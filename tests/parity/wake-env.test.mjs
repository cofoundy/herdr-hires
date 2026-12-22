// toolkit#375 fila 4 · Waking in its tab or its space, not focused, with the environment the layer gives:
// `tell --env K=V` travels with the message and is set on the wake it causes (in the argv: `hc run` doesn't pass the
// environment); a live one gets the message without it; `adopt --plain` resumes the session as itself; `adopt` works
// from outside the session (with --group); `place_cmd` names the space it wakes in. Reproduces cofoundy-toolkit
// sesiones.py hc_reabrir, reusar, abrir, de_su_sesion, login_shell, donde_en_app.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { freshHome, herdrPlus, putToSleep } from "./herdr-plus.mjs";

const root = freshHome();
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const P = await import("../../cli/plug.mjs");
const get = (n) => store.load().hires[n];
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "hire.mjs");
const SID = (n) => `0000000${n}-aaaa-bbbb-cccc-000000000000`;

test("tell --env: set on the wake that message causes, in the argv; never on a live one", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "env1", dir: root });
  putToSleep(A, store, h, "env1");
  P.tellQueued("env1", "hi", { from: "wsp", env: { SESIONES_EXC: "51999@s.whatsapp.net", MODE: "client" } });
  A.tick(h.sys);
  const f = get("env1");
  const argv = h.terminals[f.terminal].argv;
  const at = argv.indexOf("env");
  assert.ok(at > 0);
  assert.ok(argv.slice(at, argv.indexOf("claude")).includes("SESIONES_EXC=51999@s.whatsapp.net"));
  assert.ok(argv.slice(at, argv.indexOf("claude")).includes("MODE=client"));
  assert.ok(argv.indexOf("MODE=client") < argv.indexOf("claude"), "before claude, for env to set it");
  h.idle(f.terminal);
  A.tick(h.sys);
  const runs = h.calls.filter((c) => c[0] === "hc" && c[1] === "run").length;
  P.tellQueued("env1", "again", { env: { OTHER: "1" } });
  A.tick(h.sys);
  assert.equal(h.calls.filter((c) => c[0] === "hc" && c[1] === "run").length, runs, "awake: delivered, no new start");
  assert.match(h.sent.at(-1)[1], /again/);
  A.forget(h.sys, "env1");
});

test("adopt --plain from outside: asleep without a terminal; it wakes as itself, no identity, no HIRE_NAME", () => {
  const h = herdrPlus();
  const f = P.adoptSession(h.sys, { name: "cliente-x", session: SID(1), dir: root, group: "clientes", plain: true, flags: ["--model", "haiku"] });
  assert.equal(f.state, "asleep");
  assert.equal(f.group, "clientes");
  P.tellQueued("cliente-x", "Hola, ¿tienen stock?", { from: "wsp" });
  A.tick(h.sys);
  const g = get("cliente-x");
  const argv = h.terminals[g.terminal].argv;
  for (const no of ["--allowed-tools", "--append-system-prompt", "--name"]) assert.ok(!argv.includes(no), no);
  assert.ok(!argv.some((a) => String(a).startsWith("HIRE_NAME=")));
  assert.deepEqual(argv.slice(argv.indexOf("claude")), ["claude", "--resume", SID(1), "--model", "haiku"]);
  h.idle(g.terminal);
  A.tick(h.sys);
  assert.equal(h.sent.at(-1)[1], "Hola, ¿tienen stock?", "the text as it is: no «📨 from:», no note");
  A.forget(h.sys, "cliente-x");
});

test("adopt from outside with a live terminal: awake there, labelled with its session", () => {
  const h = herdrPlus();
  const t = h.external(["claude", "--resume", SID(2)]);
  const f = P.adoptSession(h.sys, { name: "live-one", session: SID(2), dir: root, terminal: t });
  assert.equal(f.state, "awake");
  assert.equal(f.terminal, t);
  assert.equal(h.labels[t]["hire.session"], SID(2));
  assert.throws(() => P.adoptSession(h.sys, { name: "again", session: SID(2), dir: root }), /already live-one/);
  A.forget(h.sys, "live-one");
});

test("place_cmd names the space it wakes in: found by name, or made with that name; never focused", () => {
  const h = herdrPlus();
  h.spaces.spAcme = { id: "spAcme", name: "Acme", tabs: {} };
  const script = path.join(root, "place.sh"); // the layer's command: it gets the hire's name and prints a space name
  fs.writeFileSync(script, 'case "$1" in acme-pm) echo acme ;; *) printf "Nuevo Cliente\\n" ;; esac\n');
  store.saveConfig({ place_cmd: `sh ${script}` });
  P.adoptSession(h.sys, { name: "acme-pm", session: SID(3), dir: root, plain: true });
  P.tellQueued("acme-pm", "hi", {});
  A.tick(h.sys);
  assert.equal(get("acme-pm").space, "spAcme", "the space called Acme (case ignored)");
  P.adoptSession(h.sys, { name: "nuevo", session: SID(4), dir: root, plain: true });
  P.tellQueued("nuevo", "hi", {});
  A.tick(h.sys);
  const sp = get("nuevo").space;
  assert.notEqual(sp, "spAcme");
  assert.equal(h.spaces[sp].name, "Nuevo Cliente", "made, with the name place_cmd gave");
  const run = h.calls.find((c) => c[1] === "run" && c.includes(SID(4)));
  assert.ok(run.includes("--bg") && run.includes("--no-notify"), "in the background, no focus");
  store.saveConfig({});
  A.forget(h.sys, "acme-pm"); A.forget(h.sys, "nuevo");
});

test("release: refused while it wakes (exit 3 in the CLI), else hands back its queue, terminal and card", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "rel", dir: root });
  const f = putToSleep(A, store, h, "rel");
  P.tellQueued("rel", "not yet delivered", { id: "q1" });
  store.update((d) => { d.hires.rel.state = "waking"; });
  assert.throws(() => P.release(h.sys, "rel"), P.Busy);
  store.update((d) => { d.hires.rel.state = "asleep"; });
  const r = P.release(h.sys, "rel");
  assert.deepEqual(r.queue.map((m) => m.id), ["q1"]);
  assert.deepEqual(r.card, f.card);
  assert.equal(get("rel"), undefined);
  assert.ok(h.panes[f.card.pane], "its card stays: the layer takes it from here");
});

test("adopt --state asleep --space --tab: a session its old wakeup already closed; it wakes in its own tab, no card", () => {
  const h = herdrPlus();
  h.spaces.spC = { id: "spC", name: "Cliente", tabs: { tbC: { id: "tbC", name: "PM" } } };
  assert.throws(() => P.adoptSession(h.sys, { name: "x1", session: SID(5), dir: root, state: "asleep", terminal: "t1" }), /drop --terminal/);
  assert.throws(() => P.adoptSession(h.sys, { name: "x1", session: SID(5), dir: root, space: "spC" }), /go with --state asleep/);
  const f = P.adoptSession(h.sys, { name: "pm-cliente", session: SID(5), dir: root, plain: true, state: "asleep", space: "spC", tab: "tbC", group: "clientes" });
  assert.deepEqual([f.state, f.space, f.tab, f.card ?? null, f.terminal], ["asleep", "spC", "tbC", null, null]);
  P.tellQueued("pm-cliente", "hola", { from: "wsp" });
  A.tick(h.sys);
  const g = get("pm-cliente");
  assert.equal(h.panes[Object.keys(h.panes).find((p) => h.panes[p].terminal === g.terminal)].tab, "tbC", "in its own tab");
  assert.equal(h.spaces.spC.tabs.tbC.name, "PM", "its tab keeps its name");
  A.forget(h.sys, "pm-cliente");
  // the exact call of the toolkit's `sesiones.py migrar` (no terminal: it touches no Herdr)
  const r = spawnSync(process.execPath, [CLI, "adopt", "pm-b", "--plain", "--session", SID(6), "--dir", root, "--json", "--group", "clientes",
    "--about", "PM de B", "--state", "asleep", "--space", "spC", "--tab", "tbC"], { encoding: "utf8", env: process.env });
  assert.equal(r.status, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.deepEqual([j.name, j.state, j.session, j.space, j.tab, j.terminal ?? null, j.group], ["pm-b", "asleep", SID(6), "spC", "tbC", null, "clientes"]);
  assert.equal(get("pm-b").plain, true);
  A.forget(h.sys, "pm-b");
});

test("hire set: per-hire keys on its record, --global on the config (dotted = nested), key= unsets, unknown key exit≠0; --json", () => {
  const h = herdrPlus();
  A.create(h.sys, { name: "setme", dir: root });
  const run = (...a) => spawnSync(process.execPath, [CLI, ...a], { encoding: "utf8", env: process.env });
  const r = run("set", "setme", "idle_sleep=10", "before_sleep=python3 closeout.py check", "--json");
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { name: "setme", set: { idle_sleep: 10, before_sleep: "python3 closeout.py check" } });
  assert.equal(get("setme").idle_sleep, 10);
  assert.equal(run("set", "setme", "idle_sleep=").status, 0);
  assert.equal("idle_sleep" in get("setme"), false);
  assert.equal(run("set", "setme", "state=asleep").status, 1, "the engine's own");
  const bad = run("set", "setme", "idle_slep=5");
  assert.equal(bad.status, 1); assert.match(bad.stderr, /no per-hire key "idle_slep"/);
  assert.equal(run("set", "--global", "sign.colour=red").status, 1, "unknown sub-key");
  assert.equal(run("set", "--global", "sign=es").status, 1, "an object key takes an object or a dotted key");
  assert.equal(get("setme").idle_slep, undefined, "nothing written");
  const g = JSON.parse(run("set", "--global", "place_cmd=sh place.sh", "sign.lang=es", "attend=all", "--json").stdout);
  assert.deepEqual(g, { name: null, global: true, set: { place_cmd: "sh place.sh", sign: { lang: "es" }, attend: "all" } });
  run("set", "--global", "sign.template=💤 {tab}");
  assert.deepEqual(store.config(), { place_cmd: "sh place.sh", sign: { lang: "es", template: "💤 {tab}" }, attend: "all" });
  run("set", "--global", "sign.lang=", "sign.template=");
  assert.equal("sign" in store.config(), false, "an emptied object goes away");
  store.saveConfig({});
  A.forget(h.sys, "setme");
});

test("place_cmd with the app not answering: it wakes in the space on record, never in a new one", () => {
  for (const [name, n, mute] of [["slow-a", 6, () => true], ["slow-b", 7, (i) => i > 1]]) { // mute all along, or after one answer
    const h = herdrPlus();
    h.spaces.spOwn = { id: "spOwn", name: "Acme", tabs: {} };
    const script = path.join(root, `${name}.sh`);
    fs.writeFileSync(script, "echo Acme\n");
    store.saveConfig({ place_cmd: `sh ${script}` });
    P.adoptSession(h.sys, { name, session: SID(n), dir: root, plain: true });
    store.update((d) => Object.assign(d.hires[name], { space: "spOwn", tab: "tbGone", card: { pane: "pGone", tab: "tbGone" } }));
    const exec = h.sys.exec;
    let i = 0;
    h.sys.exec = (cmd, args, o) => (cmd === "herdr-app" && args[0] === "ls" && mute(++i) ? { code: 1, stdout: "", stderr: "herdr-app: timed out after 15 s" } : exec(cmd, args, o));
    A.wake(h.sys, name);
    h.sys.exec = exec;
    assert.equal(get(name).space, "spOwn", `${name}: its own space`);
    assert.deepEqual(Object.keys(h.spaces), ["spOwn"], `${name}: no second home`);
    store.saveConfig({});
    A.forget(h.sys, name);
  }
});
