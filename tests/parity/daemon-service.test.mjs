// Fila 17 de cofoundy/cofoundy-toolkit#375: the daemon as a user service (launchd, systemd --user, Task Scheduler),
// its heartbeat, and a full disk that warns once. Reproduces sesiones.py prender, apagar, prendido,
// despertador_plist, despertador_unidad, despertador_tarea, entorno_servicio, despertador_vivo and despertador (ENOSPC).
// The service files are generated in a temp folder and the service manager is a recorder: nothing is installed.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "hires-service-"));
process.env.HIRES_HOME = path.join(root, "state");
process.env.HERDR_APP_HOME = path.join(root, "herdr-app");
process.env.HIRES_NO_DAEMON = "1";
const S = await import("../../cli/service.mjs");
const store = await import("../../cli/store.mjs");
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "hire.mjs");

function recorder(answer = () => 0) {
  const calls = [];
  return { calls, sys: { exec(cmd, args) { calls.push([cmd, ...args]); const code = answer([cmd, ...args], calls); return { code, stdout: "", stderr: code ? "Bootstrap failed: 5: Input/output error" : "" }; }, sleep() {} } };
}
const env = { PATH: `/usr/bin:${path.join(root, "nope")}:/bin:/usr/bin`, HIRES_HOME: process.env.HIRES_HOME, HC_SOCKET: "/tmp/hc.sock", SECRET_TOKEN: "x" };
const ref = { node: "/opt/node/bin/node", cli: "/opt/hires/cli/hire.mjs" };

// toolkit#375 fila 17 · sesiones.py:despertador_plist + entorno_servicio + prender (macOS) + apagar — test_prender_reintenta_el_bootstrap_mientras_launchd_suelta_el_viejo
test("macOS: a LaunchAgent that keeps the daemon alive, bootstrapped until launchd lets go of the old one", () => {
  const home = fs.mkdtempSync(path.join(root, "mac-"));
  const r = recorder((c, calls) => (c[1] === "bootstrap" && calls.filter((x) => x[1] === "bootstrap").length < 3 ? 5 : 0));
  const out = S.on(r.sys, { platform: "darwin", home, env, ...ref, beating: () => true });
  assert.equal(out.file, path.join(home, "Library", "LaunchAgents", "herdr-hires.plist"));
  const pl = fs.readFileSync(out.file, "utf8");
  assert.match(pl, /<key>Label<\/key><string>herdr-hires<\/string>/);
  assert.match(pl, /<string>\/opt\/node\/bin\/node<\/string><string>\/opt\/hires\/cli\/hire\.mjs<\/string><string>daemon<\/string><string>run<\/string><string>--service<\/string>/);
  assert.match(pl, /<key>KeepAlive<\/key><true\/>/);
  assert.match(pl, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(pl, /<key>PATH<\/key><string>\/usr\/bin:\/bin<\/string>/, "launchd doesn't inherit PATH: the one that finds hc goes in, without missing or repeated dirs");
  assert.match(pl, new RegExp(`<key>HOME</key><string>${home}</string>`));
  assert.ok(pl.includes(`<key>HIRES_HOME</key><string>${process.env.HIRES_HOME}</string>`) && pl.includes("HC_SOCKET"));
  assert.ok(!pl.includes("SECRET_TOKEN"), "only the store and Herdr locations travel, not the whole environment");
  const cache = path.join(root, ".claude", "plugins", "cache", "x", "bin");
  fs.mkdirSync(cache, { recursive: true });
  assert.equal(S.serviceEnv({ PATH: `${cache}:/bin` }, home).PATH, "/bin", "a plugin cache dir is pruned by Claude Code: it stays out");
  assert.equal(r.calls.filter((c) => c[1] === "bootstrap").length, 3);
  assert.equal(r.calls[0][1], "bootout");
  assert.ok(S.installed({ platform: "darwin", home }));
  const off = S.off(r.sys, { platform: "darwin", home });
  assert.ok(off.was && !fs.existsSync(out.file));
  assert.equal(r.calls.at(-1)[1], "bootout");
});

// toolkit#375 fila 17 · sesiones.py:despertador_unidad + prender (Linux) + apagar — test_linux_prender_por_ruta_con_el_entorno_del_que_lo_prende
test("Linux: a systemd user unit with Restart=always, enabled by its path, with the environment of whoever turns it on", () => {
  const home = fs.mkdtempSync(path.join(root, "linux-"));
  const r = recorder();
  const out = S.on(r.sys, { platform: "linux", home, env: { ...env, XDG_CONFIG_HOME: path.join(home, "cfg") }, ...ref, beating: () => true });
  assert.equal(out.file, path.join(home, "cfg", "systemd", "user", "herdr-hires.service"));
  const u = fs.readFileSync(out.file, "utf8");
  assert.ok(u.includes('ExecStart="/opt/node/bin/node" "/opt/hires/cli/hire.mjs" "daemon" "run" "--service"'));
  assert.ok(u.includes("Restart=always") && u.includes("WantedBy=default.target") && !u.includes("launchctl"));
  assert.ok(u.includes(`Environment="HOME=${home}"`) && u.includes(`Environment="HIRES_HOME=${process.env.HIRES_HOME}"`) && u.includes('Environment="PATH=/usr/bin:/bin"'));
  assert.deepEqual(r.calls, [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", out.file]]);
  S.off(r.sys, { platform: "linux", home, env: { XDG_CONFIG_HOME: path.join(home, "cfg") } });
  assert.deepEqual(r.calls.at(-1), ["systemctl", "--user", "disable", "--now", "herdr-hires.service"]);
  assert.ok(!fs.existsSync(out.file));
  // a % in a path is a systemd specifier: it is doubled
  assert.ok(S.unit({ args: ["/a%b/node"], env: {}, log: "/l" }).includes('ExecStart="/a%%b/node"'));
});

// toolkit#375 fila 17 · sesiones.py:despertador_tarea + python_windows + prender (Windows) + apagar
test("Windows: a Task Scheduler task at logon, with no time limit, restarted if it fails, registered from UTF-16", () => {
  const r = recorder();
  const out = S.on(r.sys, { platform: "win32", home: "C:\\Users\\ana", env: { USERDOMAIN: "BOX", USERNAME: "ana" }, node: "C:\\node\\node.exe", cli: "C:\\hires\\cli\\hire.mjs", beating: () => true });
  const buf = fs.readFileSync(out.file);
  assert.deepEqual([...buf.subarray(0, 2)], [0xff, 0xfe], "UTF-16 with its BOM, as schtasks exports it");
  const x = buf.subarray(2).toString("utf16le");
  assert.ok(x.includes("<LogonTrigger>") && x.includes("<UserId>BOX\\ana</UserId>"));
  assert.ok(x.includes("<ExecutionTimeLimit>PT0S</ExecutionTimeLimit>") && x.includes("<RestartOnFailure>"));
  assert.ok(x.includes("<Command>C:\\node\\node.exe</Command>") && x.includes("daemon run --service"));
  assert.deepEqual(r.calls, [["schtasks", "/Create", "/TN", "herdr-hires", "/XML", out.file, "/F"], ["schtasks", "/Run", "/TN", "herdr-hires"]]);
  S.off(r.sys, { platform: "win32" });
  assert.deepEqual(r.calls.slice(-2), [["schtasks", "/End", "/TN", "herdr-hires"], ["schtasks", "/Delete", "/TN", "herdr-hires", "/F"]]);
  assert.ok(!fs.existsSync(out.file));
});

// toolkit#375 fila 17 · sesiones.py:prender — test_prender_que_no_late_lo_dice + test_prender_en_seco_no_escribe_nada
test("on = it beats, not that the service manager accepted it; a dry run writes nothing", () => {
  const home = fs.mkdtempSync(path.join(root, "nobeat-"));
  assert.throws(() => S.on(recorder().sys, { platform: "linux", home, env, ...ref, waitS: 0, beating: () => false }), /isn't beating/);
  assert.throws(() => S.on(recorder(() => 1).sys, { platform: "linux", home: fs.mkdtempSync(path.join(root, "fail-")), env, ...ref, beating: () => true }), /couldn't start the service/);
  const dryHome = fs.mkdtempSync(path.join(root, "dry-"));
  const r = recorder();
  const d = S.on(r.sys, { platform: "darwin", home: dryHome, env, ...ref, dry: true });
  assert.ok(d.dry && d.text.includes("KeepAlive") && r.calls.length === 0 && !fs.existsSync(d.file));
});

// toolkit#375 fila 17 · sesiones.py:despertador_vivo (latido) — the service never leaves for lack of work
test("alive = a heartbeat newer than 2 minutes; the service daemon never leaves after 5 idle minutes", () => {
  S.beat({ now: new Date(Date.now() - 200_000) });
  assert.equal(S.alive(), false);
  S.beat({ service: true });
  assert.equal(S.alive(), true);
  assert.equal(S.readBeat().service, true);
  assert.equal(S.idleExit({ empty: 151, server: null, service: false }), true, "on demand: 5 minutes with nobody, it leaves");
  assert.equal(S.idleExit({ empty: 10_000, server: null, service: true }), false, "as a service: never");
});

// toolkit#375 fila 17 · sesiones.py:despertador (ENOSPC) — test_disco_lleno_avisa_una_vez_y_el_despertador_sigue
test("a full disk warns once per streak and the daemon keeps watching", () => {
  const notices = [], logs = [];
  const guard = S.diskGuard({ notify: (t) => notices.push(t), log: (l) => logs.push(l) });
  const nospace = () => { throw Object.assign(new Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" }); };
  let ticks = 0;
  const state = {};
  S.pass({ tick: () => { ticks++; return nospace(); }, guard, state });
  S.pass({ tick: () => { ticks++; return ["scout: ENOSPC: no space left on device, rename"]; }, guard, state }); // tick turns errors into lines
  assert.equal(notices.length, 1, "one notice for the streak");
  assert.match(notices[0], /disk is full/);
  assert.equal(guard.full, true);
  assert.deepEqual(S.pass({ tick: () => { ticks++; return ["scout: delivered"]; }, guard, state }), ["scout: delivered"]);
  assert.equal(guard.full, false);
  assert.ok(logs.some((l) => /space again/.test(l)));
  S.pass({ tick: nospace, guard, state });
  assert.equal(notices.length, 2, "a new streak warns again");
  assert.equal(ticks, 3, "every pass still looked");
  assert.throws(() => S.pass({ tick: () => { throw new Error("boom"); }, guard, state }), /boom/, "other errors are not a full disk");
});

// toolkit#375 fila 17 · sesiones.py:Herdr.mac (the notice is a system notification)
test("the notice is a system notification: osascript on macOS, notify-send on Linux", () => {
  const r = recorder();
  S.notify(r.sys, 'disk "full"', "darwin");
  S.notify(r.sys, "disk full", "linux");
  assert.deepEqual(r.calls[0], ["osascript", "-e", 'display notification "disk \\"full\\"" with title "hire"']);
  assert.deepEqual(r.calls[1], ["notify-send", "hire", "disk full"]);
});

// toolkit#375 fila 17 · sesiones.py:despertador + estado_json — the real CLI, no Herdr on PATH
test("`hire daemon run --service` takes over from an on-demand daemon, beats, and `daemon status --json` says so", async () => {
  const home = path.join(root, "real");
  const e = { ...process.env, HIRES_HOME: home, PATH: "/usr/bin:/bin", HIRES_NO_DAEMON: "1" };
  const wait = async (ok, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 100))) if (ok()) return true; return false; };
  const pidNow = () => { try { return Number(fs.readFileSync(path.join(home, "daemon.pid"), "utf8")); } catch { return 0; } };
  const demand = spawn(process.execPath, [CLI, "daemon", "run"], { env: e, stdio: "ignore" });
  const service = { proc: null };
  try {
    assert.ok(await wait(() => pidNow() === demand.pid), "the on-demand daemon is up");
    service.proc = spawn(process.execPath, [CLI, "daemon", "run", "--service"], { env: e, stdio: "ignore" });
    assert.ok(await wait(() => pidNow() === service.proc.pid), "the service took over");
    assert.ok(await wait(() => demand.exitCode !== null || demand.signalCode !== null), "the on-demand one left");
    assert.ok(await wait(() => fs.existsSync(path.join(home, "daemon.beat"))), "it beats");
    const st = spawnSync(process.execPath, [CLI, "daemon", "status", "--json"], { env: e, encoding: "utf8" });
    assert.equal(st.status, 0, st.stderr);
    const j = JSON.parse(st.stdout);
    assert.equal(j.pid, service.proc.pid);
    assert.equal(j.alive, true);
    assert.equal(j.beat.service, true);
    assert.equal(typeof j.service.on, "boolean");
  } finally {
    demand.kill("SIGTERM");
    service.proc?.kill("SIGTERM");
  }
});

// herdr-hires#37: a pass past SLOW_PASS_S says how long it took and where (tick or repair), so a slow sleep is traced.
test("a slow pass says how long it took, split in tick and repair; a quick one says nothing", () => {
  const guard = { fail() {}, ok() {}, full: false };
  let ms = 0;
  const clock = () => ms;
  const slow = S.pass({ tick: () => { ms += 6100; return []; }, repair: () => { ms += 900; return []; }, guard, state: {}, clock });
  assert.deepEqual(slow, ["slow pass: 7.0 s (tick 6.1 s, repair 0.9 s)"]);
  assert.deepEqual(S.pass({ tick: () => { ms += 300; return ["x"]; }, guard, state: {}, clock }), ["x"]);
});
