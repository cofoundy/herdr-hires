// The daemon as a user service: launchd on macOS, systemd --user on Linux, Task Scheduler on Windows. With it on,
// the daemon starts at login and never exits for lack of work, so alarms ring after a restart without anyone
// opening Claude Code. Also its heartbeat (alive = beat newer than BEAT_S) and the full-disk guard (one notice per
// streak, the daemon keeps watching). Ported from cofoundy-toolkit sesiones.py (prender, apagar, despertador_plist,
// despertador_unidad, despertador_tarea, entorno_servicio, despertador and its ENOSPC branch).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as store from "./store.mjs";

export const LABEL = "herdr-hires";
export const BEAT_S = 120; // the daemon is alive while its heartbeat is newer than this
export const BEAT_EVERY_S = 10;
export const SLOW_PASS_S = 5; // past this a pass says how long it took and where: a hire asked to sleep waits for it
export const IDLE_TICKS = 150; // an on-demand daemon with nobody to look after leaves after this many ticks (5 min)
export const ON_WAIT_S = 45; // `on` = it beats, not that the service manager accepted it
const BOOTSTRAP_TRIES = 8; // launchd's bootout returns before it lets go of the old job
const PASS = ["HIRES_HOME", "HERDR_APP_HOME", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "HC_SOCKET"];

export function kind(platform = process.platform) {
  return platform === "darwin" ? "launchd" : platform === "win32" ? "schtasks" : "systemd";
}

/** Where the service file goes. Windows keeps the task as registered next to the store. */
export function serviceFile({ platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const k = kind(platform);
  if (k === "launchd") return path.join(home, "Library", "LaunchAgents", `${LABEL}.plist`);
  if (k === "systemd") return path.join(env.XDG_CONFIG_HOME || path.join(home, ".config"), "systemd", "user", `${LABEL}.service`);
  return path.join(store.paths().home, `${LABEL}-task.xml`);
}

/** HOME, the PATH where whoever turns it on finds `hc` and `herdr-app` (launchd and systemd don't inherit it), and
 * the store/app locations set when it was turned on. */
export function serviceEnv(env = process.env, home = os.homedir()) {
  const dirs = (env.PATH || "/usr/bin:/bin").split(path.delimiter).filter((d) => {
    if (/[\\/]\.claude[\\/]plugins[\\/]cache[\\/]/.test(d)) return false; // pruned by Claude Code: gone after an update
    try { return d && fs.statSync(d).isDirectory(); } catch { return false; }
  });
  const out = { HOME: home, PATH: [...new Set(dirs)].join(path.delimiter) };
  for (const k of PASS) if (env[k]) out[k] = env[k];
  return out;
}

export function programArgs({ node = process.execPath, cli }) {
  return [node, cli, "daemon", "run", "--service"];
}

const xml = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The LaunchAgent (macOS). */
export function plist({ args, env, log }) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join("")}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key><string>${xml(v)}</string>`).join("")}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Background</string>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
}

// systemd splits on spaces and expands % specifiers: each word is quoted and % doubled
const sd = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/%/g, "%%")}"`;

/** The systemd user unit (Linux). Restart=always does what KeepAlive does on macOS. */
export function unit({ args, env, log }) {
  const envLines = Object.entries(env).map(([k, v]) => `Environment=${sd(`${k}=${v}`)}\n`).join("");
  return `[Unit]
Description=herdr-hires daemon: rings alarms and wakes hires
After=default.target

[Service]
${envLines}ExecStart=${args.map(sd).join(" ")}
Restart=always
RestartSec=10
StandardOutput=append:${log}
StandardError=append:${log}

[Install]
WantedBy=default.target
`;
}

/** The Task Scheduler task (Windows): at logon, no time limit, restarted if it fails; runs as the person. */
export function task({ args, env = process.env, home = os.homedir() }) {
  const user = [env.USERDOMAIN, env.USERNAME || path.basename(home)].filter(Boolean).join("\\");
  const [cmd, ...rest] = args;
  const argline = rest.map((a) => (/[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(" ");
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>herdr-hires daemon: rings alarms and wakes hires</Description></RegistrationInfo>
  <Triggers><LogonTrigger><Enabled>true</Enabled><UserId>${xml(user)}</UserId></LogonTrigger></Triggers>
  <Principals><Principal id="Author"><UserId>${xml(user)}</UserId><LogonType>InteractiveToken</LogonType>
    <RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <RestartOnFailure><Interval>PT1M</Interval><Count>999</Count></RestartOnFailure>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author"><Exec><Command>${xml(cmd)}</Command><Arguments>${xml(argline)}</Arguments>
    <WorkingDirectory>${xml(home)}</WorkingDirectory></Exec></Actions>
</Task>
`;
}

/** What `on` would write, for this machine (or the platform given). */
export function render({ platform = process.platform, home = os.homedir(), env = process.env, node, cli }) {
  const args = programArgs({ node, cli });
  const ctx = { args, env: serviceEnv(env, home), log: store.paths().log, home };
  const k = kind(platform);
  const text = k === "launchd" ? plist(ctx) : k === "systemd" ? unit(ctx) : task({ args, env, home });
  return { kind: k, file: serviceFile({ platform, home, env }), text };
}

export function installed(opts = {}) {
  return fs.existsSync(serviceFile(opts));
}

// ── heartbeat ──
const beatFile = () => path.join(store.paths().home, "daemon.beat");

export function beat({ service = false, now = new Date() } = {}) {
  store.writeAtomic(beatFile(), JSON.stringify({ pid: process.pid, at: now.toISOString(), service }));
}

export function readBeat() {
  try { return JSON.parse(fs.readFileSync(beatFile(), "utf8")); } catch { return null; }
}

/** Alive = a heartbeat newer than BEAT_S (and newer than `since`, when given). */
export function alive({ now = Date.now(), since = 0 } = {}) {
  const b = readBeat();
  const at = Date.parse(b?.at ?? "");
  return Boolean(at) && now - at < BEAT_S * 1000 && at >= since;
}

class Failed extends Error {}

function ok(r) { return r && r.code === 0; }

/** Install and start the service. Idempotent. `sys.exec` runs the service manager; `sys.sleep` waits. */
export function on(sys, { platform = process.platform, home = os.homedir(), env = process.env, node, cli, dry = false, waitS = ON_WAIT_S, beating = alive } = {}) {
  const r = render({ platform, home, env, node, cli });
  if (dry) return { ...r, dry: true };
  const since = Date.now() - 1000;
  fs.mkdirSync(path.dirname(r.file), { recursive: true });
  fs.mkdirSync(store.paths().home, { recursive: true });
  let res;
  if (r.kind === "schtasks") { // schtasks reads the task in UTF-16, as it exports it
    fs.writeFileSync(r.file, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(r.text, "utf16le")]));
    res = sys.exec("schtasks", ["/Create", "/TN", LABEL, "/XML", r.file, "/F"], { timeout: 20_000 });
    if (ok(res)) res = sys.exec("schtasks", ["/Run", "/TN", LABEL], { timeout: 20_000 });
  } else if (r.kind === "launchd") {
    store.writeAtomic(r.file, r.text);
    const dom = `gui/${process.getuid?.() ?? 501}`;
    sys.exec("launchctl", ["bootout", `${dom}/${LABEL}`], { timeout: 10_000 });
    for (let i = 0; i < BOOTSTRAP_TRIES; i++) { // bootout is asynchronous: an immediate bootstrap fails with 5: I/O error
      res = sys.exec("launchctl", ["bootstrap", dom, r.file], { timeout: 10_000 });
      if (ok(res)) break;
      sys.sleep(1000);
    }
  } else {
    store.writeAtomic(r.file, r.text);
    sys.exec("systemctl", ["--user", "daemon-reload"], { timeout: 10_000 });
    res = sys.exec("systemctl", ["--user", "enable", "--now", r.file], { timeout: 15_000 }); // by path: works outside systemd's search path too
  }
  if (!ok(res)) throw new Failed(`hire: couldn't start the service (${((res?.stderr || res?.stdout) ?? "no answer").trim().slice(0, 200)})`);
  const end = Date.now() + waitS * 1000;
  while (!beating({ since }) && Date.now() < end) sys.sleep(1000);
  if (!beating({ since })) throw new Failed(`hire: installed ${r.file} but the daemon isn't beating after ${waitS} s: look at ${store.paths().log}`);
  return r;
}

export function off(sys, { platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const file = serviceFile({ platform, home, env });
  const k = kind(platform);
  const was = fs.existsSync(file);
  if (k === "schtasks") {
    sys.exec("schtasks", ["/End", "/TN", LABEL], { timeout: 20_000 });
    sys.exec("schtasks", ["/Delete", "/TN", LABEL, "/F"], { timeout: 20_000 });
  } else if (k === "launchd") {
    sys.exec("launchctl", ["bootout", `gui/${process.getuid?.() ?? 501}/${LABEL}`], { timeout: 10_000 });
  } else {
    sys.exec("systemctl", ["--user", "disable", "--now", `${LABEL}.service`], { timeout: 15_000 });
  }
  fs.rmSync(file, { force: true });
  return { kind: k, file, was };
}

export { Failed };

// ── one pass of the daemon loop: heartbeat, tick, repair; a full disk is a notice, never a crash ──
const NOSPACE = new Set(["ENOSPC", "EDQUOT"]);
export const noSpace = (e) => Boolean(e && NOSPACE.has(e.code));
const noSpaceLine = (l) => /\b(ENOSPC|EDQUOT)\b|no space left on device/i.test(l);

export function freeGb(dir = store.paths().home) {
  try {
    const s = fs.statfsSync(dir);
    return (s.bavail * s.bsize) / 1e9;
  } catch { return null; }
}

/** One notice per streak of failed writes; when writes work again, one line in the log. */
export function diskGuard({ notify, log }) {
  let full = false;
  return {
    get full() { return full; },
    fail(e) {
      if (!full) {
        const gb = freeGb();
        notify(`hire can't save: the disk is full${gb == null ? "" : ` (${gb.toFixed(1)} GB free)`}. Free some space so hires keep waking up.`);
      }
      log(`no space on disk: this pass wasn't saved (${e?.message ?? e})`);
      full = true;
    },
    ok() {
      if (full) log("the disk has space again: saving again");
      full = false;
    },
  };
}

/** A pass: heartbeat (every BEAT_EVERY_S), then the tick, then repair (each when due). Returns the lines to log. */
export function pass({ tick, repair = () => [], guard, service = false, state = {}, now = Date.now(), clock = Date.now }) {
  let failed = null;
  const keep = (e) => { if (!noSpace(e)) throw e; failed ??= e; };
  // while the disk is full every pass tries to write, so the first pass that can write ends the streak
  if (!state.beatAt || now - state.beatAt >= BEAT_EVERY_S * 1000 || guard.full) {
    try { beat({ service, now: new Date(now) }); state.beatAt = now; } catch (e) { keep(e); }
  }
  const lines = [];
  const t0 = clock();
  let t1 = t0;
  try { // a heartbeat that couldn't be saved doesn't stop the watching
    lines.push(...tick());
    t1 = clock();
    if (!state.repairAt || now - state.repairAt >= 15_000) {
      state.repairAt = now;
      lines.push(...repair());
    }
  } catch (e) { keep(e); }
  const t2 = clock(), s = (ms) => (ms / 1000).toFixed(1);
  if (t2 - t0 > SLOW_PASS_S * 1000) lines.push(`slow pass: ${s(t2 - t0)} s (tick ${s(t1 - t0)} s, repair ${s(t2 - t1)} s)`);
  const nospace = lines.find(noSpaceLine); // tick turns a hire's error into a line: ENOSPC arrives as text
  if (nospace) failed ??= new Error(nospace);
  if (failed) guard.fail(failed); else guard.ok();
  return lines.filter((l) => !noSpaceLine(l));
}

/** An on-demand daemon leaves after 5 minutes with nobody to look after; the service never does. */
export function idleExit({ empty, server, service }) {
  return !service && !server && empty > IDLE_TICKS;
}

/** A system notification: macOS osascript, Linux notify-send, a toast on Windows. → true if shown. The one the daemon
 * uses for a full disk, a stuck message or a usage limit that won't resume, and `hire notify`. `opts`: a platform name,
 * or {platform, title}; the title defaults to config `notify_title`, else "hire". */
export function notify(sys, text, opts = {}) {
  const o = typeof opts === "string" ? { platform: opts } : opts ?? {};
  const platform = o.platform ?? sys.platform ?? process.platform;
  const cfgTitle = store.config().notify_title;
  const title = String(o.title || (typeof cfgTitle === "string" && cfgTitle) || "hire");
  const msg = String(text ?? "").replace(/\s+/g, " ").trim();
  if (!msg) return false;
  // `hire set --global notify_via='["cmd","arg"]'`: whoever runs the box decides where a notice goes (the person may
  // be at another machine; a server has no screen). The text goes last. If it fails, the system notification.
  const via = store.config().notify_via;
  if (Array.isArray(via) && via.length && via.every((x) => typeof x === "string")) {
    if (ok(sys.exec(via[0], [...via.slice(1), msg], { timeout: 30_000 }))) return true;
  }
  if (platform === "darwin") {
    const q = (s) => `"${String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
    return ok(sys.exec("osascript", ["-e", `display notification ${q(msg)} with title ${q(title)}`], { timeout: 10_000 }));
  }
  if (platform === "win32") { // PowerShell's own AppUserModelID shows a toast without registering an app
    const x = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "''");
    const ps = "[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null; "
      + "[Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null; "
      + "$x = New-Object Windows.Data.Xml.Dom.XmlDocument; "
      + `$x.LoadXml('<toast><visual><binding template="ToastGeneric"><text>${x(title)}</text><text>${x(msg)}</text></binding></visual></toast>'); `
      + "[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe')"
      + ".Show([Windows.UI.Notifications.ToastNotification]::new($x))";
    return ok(sys.exec("powershell", ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-EncodedCommand", Buffer.from(ps, "utf16le").toString("base64")], { timeout: 15_000 }));
  }
  return ok(sys.exec("notify-send", [title, msg], { timeout: 10_000 }));
}
