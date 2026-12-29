// A stand-in for Herdr's mod host (the `gpui-kit`, `gpui-base` and `herdr` modules), enough to run a mod's logic
// outside the window. InputState has exactly the methods the shipped gpui-kit.d.ts gives it, so a mod calling one
// Herdr doesn't have fails here the way it fails in Herdr: `TypeError: not a function` (#38, `blur`).
// `loadMod(file)` imports a mod's main.js with its host imports pointed here.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const DTS = path.join(here, "..", "..", "mods", "hire-card", "gpui-kit.d.ts");

/** The methods of one interface in the shipped typings. */
export function methodsOf(name, dts = fs.readFileSync(DTS, "utf8")) {
  const start = dts.indexOf(`export interface ${name} {`);
  if (start < 0) throw new Error(`no interface ${name} in ${DTS}`);
  const body = dts.slice(start, dts.indexOf("\n  }\n", start));
  return [...body.matchAll(/^ {4}(\w+)\(/gm)].map((m) => m[1]);
}

// what the test controls: exec answers, the files the mod reads
export const host = {
  exec: async () => ({ code: 0, stdout: "", stderr: "" }),
  files: {},
  calls: [],
  panes: [], // what panes() gives: the card's own pane among them
  machines: [{ name: null, layout: "ready" }], // what machines() gives
  focused: null, // what focused() gives
  runs: [], // run(name, args) calls
};

const chain = () => new Proxy(function () {}, { get: () => chain(), apply: () => chain() });

export class View {}
export const div = chain, image = chain, svg = chain, v_flex = chain, h_flex = chain;
export const Input = { new: chain };

export const InputState = {
  new: ({ value = "" } = {}) => {
    const st = {};
    for (const m of methodsOf("InputState")) st[m] = () => undefined;
    const on = {};
    return Object.assign(st, {
      value: () => value,
      set_value: (v) => { value = String(v); },
      replace: (t) => { value += t; },
      on: (ev, fn) => { on[ev] = fn; return true; },
      focus: () => { on.focus?.({}, null); },
      _fire: (ev, cx) => on[ev]?.({}, cx),
    });
  },
};

export const theme = () => ({});
export const settings = () => ({});
export const props = () => ({});
export const appHome = () => "/app";
export const run = (name, args) => { host.runs.push({ name, args }); return null; };
export const panes = () => host.panes;
export const focused = () => host.focused;
export const machines = () => host.machines;
export const nextCommand = () => new Promise(() => {});
export const watchFolder = () => new Promise(() => {});
export const readTextFile = async (p) => host.files[p] ?? null;
export const writeTextFile = async () => null;
export const exec = (cmd, args, opts) => { host.calls.push({ cmd, args, opts }); return host.exec(cmd, args, opts); };

/** A cx: spawn runs the body now and keeps its promise; sleep is a real timer. */
export function makeCx() {
  const cx = {
    tasks: [],
    focused: false,
    focus_handle: () => ({ focus: () => { cx.focused = true; }, is_focused: () => cx.focused, release: () => true }),
    spawn: (body) => { const p = Promise.resolve().then(() => body(cx)); cx.tasks.push(p); return { cancel() {}, is_done: () => false }; },
    timer: { every: () => ({ cancel() {}, is_done: () => false }), after: () => ({ cancel() {}, is_done: () => false }) },
    notify: () => {},
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
  return cx;
}

/** Import a mod's main.js with gpui-kit, gpui-base and herdr pointed at this file. */
export async function loadMod(file) {
  const me = pathToFileURL(fileURLToPath(import.meta.url)).href;
  const src = fs.readFileSync(file, "utf8")
    .replace(/from "(gpui-kit|gpui-base|herdr)"/g, `from "${me}"`)
    .replace(/from "\.\/([^"]+)"/g, (_m, f) => `from "${pathToFileURL(path.join(path.dirname(file), f)).href}"`);
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "hire-mod-")), "main.mjs");
  fs.writeFileSync(tmp, src);
  return (await import(pathToFileURL(tmp).href)).default;
}
