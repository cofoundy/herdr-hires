// `/hire <a job>` (not a subcommand) means: this session becomes the hire for that job (#56). The prompt hook says so
// in the same turn, and the stop hook holds the turn open until `hire adopt` has bound the session, so no agent can
// answer the job and forget to become its hire.
import fs from "node:fs";
import path from "node:path";
import * as store from "./store.mjs";

export const SUBCOMMANDS = new Set(("help version new tell alarm sleep wake ls card roster sidebar screen history who adopt set "
  + "untell listen drop event hold wait release forget webhook attach stop you attend attention notify setup hook daemon repair").split(" "));

/** The job in a prompt that invokes the hire skill with one, or null (no skill, no args, or a subcommand). */
export function jobOf(prompt) {
  const s = String(prompt ?? "");
  const typed = s.match(/^\s*\/(?:herdr-hires:)?hire\s+([\s\S]+)$/);
  const expanded = /<command-name>\/(?:herdr-hires:)?hire<\/command-name>/.test(s) ? s.match(/<command-args>([\s\S]*?)<\/command-args>/) : null;
  const job = (typed?.[1] ?? expanded?.[1] ?? "").trim();
  if (!job) return null;
  return isCommand(job.split(/\s+/)) ? null : job;
}

// Words that start prose too ("help me…", "set up…", "stop the…") are a command only when the next word reads like
// one: nothing, a flag, or a hire that exists. new/adopt/attach name a hire that doesn't exist yet.
const ALWAYS = new Set("new adopt attach ls who roster sidebar screen setup hook daemon repair webhook attend attention version".split(" "));
function isCommand([first, second]) {
  const w = first.replace(/^--?/, "");
  if (!SUBCOMMANDS.has(w)) return false;
  if (ALWAYS.has(w) || second === undefined || second.startsWith("-")) return true;
  return Boolean(store.load().hires[second]);
}

const markDir = () => path.join(store.homeDir(), "pending-adopt");
const mark = (session) => path.join(markDir(), `${session}.json`);
const isHire = (session) => Object.values(store.load().hires).some((f) => f.session === session);

const NUDGE = (job) => `The person invoked /hire with a job, not a command: this session becomes the hire for it. `
  + `In this same turn run \`hire adopt <name> --about "<the job in one line>"\` (name: lowercase-dashes that says the job, e.g. visa-o1), `
  + `then do the job. Urgent? Answer the urgent part first, but adopt before the turn ends: the turn cannot end until you do.\nJob: ${job.slice(0, 300)}`;

/** One hook event in, what Claude Code should get back (an object to print as JSON) or null to stay silent. */
export function onEvent(ev) {
  const session = ev?.session_id;
  if (!session) return null;
  if (ev.hook_event_name === "UserPromptSubmit") {
    const job = jobOf(ev.prompt);
    if (!job || isHire(session)) return null;
    fs.mkdirSync(markDir(), { recursive: true });
    fs.writeFileSync(mark(session), JSON.stringify({ job, at: new Date().toISOString() }));
    return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: NUDGE(job) } };
  }
  if (ev.hook_event_name === "Stop") {
    if (!fs.existsSync(mark(session))) return null;
    if (isHire(session)) { fs.rmSync(mark(session), { force: true }); return null; }
    if (ev.stop_hook_active) { fs.rmSync(mark(session), { force: true }); return null; } // asked once already: never a loop
    const { job } = JSON.parse(fs.readFileSync(mark(session), "utf8"));
    return { decision: "block", reason: `Not a hire yet. ${NUDGE(job)}` };
  }
  return null;
}
