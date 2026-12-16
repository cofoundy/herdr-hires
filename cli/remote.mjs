// A hire on another machine of this Herdr (#50). The app shows spaces of every machine it reaches (`hc machine ls`);
// a hire's card in such a space runs in the app here, so it calls `hire on <machine> <command…>`, and this runs the
// same `hire` there through herdr-core (`hc exec --on`), the connection the app already uses: no new way in.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import * as store from "./store.mjs";

/** `hire` on the other machine: its command (setup puts it in ~/.local/bin on every machine, app or core-only). */
export const THERE = ["sh", "-c", 'exec "$HOME/.local/bin/hire" "$@"', "hire"];
const TIMEOUT_S = 55; // under the card's own minute

/** Run `hire <args…>` on `machine`: what it wrote and its exit code, as if it ran here. */
export function onMachine(sys, machine, args, { timeout = TIMEOUT_S } = {}) {
  return sys.exec("hc", ["exec", "--on", machine, "--timeout", String(timeout), "--", ...THERE, ...args], { timeout: (timeout + 5) * 1000 });
}

/** Where a picture drawn on `machine` is kept here: the app draws pictures from its own folder only. */
const picturesDir = (machine) => path.join(store.appHome(), "data", "hires", "scenes", "on", machine.replace(/[^\w.-]/g, "_"));

/** A card read on another machine, with its room kept here: that machine sent the picture itself (`--inline`),
 * since its path means nothing on this one. An older engine there sends no picture: the card goes without its room. */
export function localCard(view, machine) {
  if (!view || view.missing) return view;
  const out = { ...view, on: machine, face: null }; // the face file is on that machine (the card draws the room, not the face)
  const sc = view.scene;
  if (!sc?.svg) { out.scene = null; return out; }
  const dir = picturesDir(machine);
  const tag = crypto.createHash("sha1").update(sc.svg).digest("hex").slice(0, 8);
  const file = path.join(dir, `${view.name}-${tag}.svg`);
  if (!fs.existsSync(file)) {
    store.writeAtomic(file, sc.svg);
    for (const old of fs.readdirSync(dir)) if (old !== path.basename(file) && new RegExp(`^${view.name}-[0-9a-f]{8}\\.svg$`).test(old)) fs.rmSync(path.join(dir, old), { force: true });
  }
  const { svg: _svg, ...rest } = sc;
  out.scene = { ...rest, rel: path.relative(store.appHome(), file) };
  return out;
}

/** `hire on <machine> <command…>`: prints what `hire <command…>` printed there; a card comes with its room kept here. */
export function onCmd(sys, machine, args, { print = (s) => process.stdout.write(s), printErr = (s) => process.stderr.write(s) } = {}) {
  if (!machine || !args.length) { printErr("hire on <machine> <command…>   (a machine from `hc machine ls`)\n"); return 2; }
  const card = args[0] === "card";
  const r = onMachine(sys, machine, card ? [...args, "--inline"] : args);
  if (r.code !== 0) {
    let why = (r.stderr || r.stdout || "").trim().split("\n").pop();
    try { why = JSON.parse(why).error?.message ?? why; } catch { /* plain text */ } // hc answers its own failures in JSON
    printErr(`${machine} isn't answering${why ? `: ${why}` : ""}\n`);
    return r.code || 1;
  }
  if (card) {
    let view;
    try { view = JSON.parse(r.stdout); } catch { printErr(`${machine} answered something that isn't a card: ${r.stdout.trim().slice(0, 120)}\n`); return 1; }
    print(JSON.stringify(localCard(view, machine)) + "\n");
    return 0;
  }
  if (r.stderr) printErr(r.stderr);
  print(r.stdout);
  return 0;
}
