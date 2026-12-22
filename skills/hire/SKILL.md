---
name: hire
description: Use when the user wants a named, long-lived Claude Code agent in Herdr (a "hire"), or wants to talk to one by name. Make one, write to it (asleep, it wakes up with the message), set it an alarm, list who exists and what wakes them, let a webhook reach it, or forget it. Triggers - "/hire <a job>", "make a hire", "create an agent called X", "persistent agent", "tell scout to…", "ask the reviewer hire", "wake X at 9", "which hires are asleep", "hire ls", "webhook to wake an agent".
---

# hire: named agents that sleep until someone needs them

A hire is a Claude Code session with a name, living in its own Herdr space. When it has nothing to do it
falls asleep: its process ends (no memory, no tokens) and its tab shows a card with what it waits for. When
someone writes to it by name, an alarm rings or a webhook arrives, it wakes up **in the same tab, with its whole
conversation**, and the message is its first prompt.

**Invoked with a job instead of a command** (`/hire help me get the visa`): this session becomes that job's hire.
Run `hire adopt <name> --about "<the job>"` in the same turn, then do the job. A hook holds the turn until it does.

Call the CLI as `hire`. If that isn't on PATH yet, run the plugin's own copy once to install it:
`node "${CLAUDE_PLUGIN_ROOT}/cli/hire.mjs" setup` (it also installs the card into Herdr).

```bash
hire new scout --dir ~/code/app --about "Watches CI on main and fixes what breaks"   # its own space; it says hello and sleeps
hire tell scout "CI failed on main: https://…"     # awake: typed into it; busy: delivered when its turn ends; asleep: wakes it
hire alarm scout --at 09:00 "Check last night's deploy"   # +30m, +2h, +1d, 09:30, or an ISO date
hire ls                                           # who exists, awake or asleep, what they wait for, next alarm
hire wake scout                                   # wake it by hand
hire adopt reviewer --about "…"                   # turn THIS session into a hire
hire webhook on                                   # anything can POST /tell/<name> (prints the curl, with its token)
hire forget scout                                 # the conversation stays in Claude Code
```

- Names are lowercase letters, digits and dashes. Pick one that says the job (`ci-watcher`, `pr-buddy`).
- Extra Claude Code flags for every start and wake go after `--` on `new` (for example `-- --permission-mode acceptEdits`).
  Without one, a hire that wakes alone stops at the first permission prompt; Herdr shows it as waiting for you.
- A new folder shows Claude Code's "trust this folder?" question on the hire's first start: answer it in its tab.
- Messages from another hire arrive signed with its name, so hires can hand work to each other:
  inside a hire, `hire tell <other> "…"` is all it takes.
- `hire daemon on` runs the daemon as a user service (launchd, systemd --user, Task Scheduler) so alarms ring after a
  restart without opening Claude Code; `hire daemon off` removes it; `hire daemon status [--json]` shows it and its heartbeat.
- The daemon puts a hire that woke in a stray space back in its own and closes leftover cards; `hire repair --cards`
  also reopens lost cards by hand. Config `"repair": false` (in `config.json` of the store) turns that off.

## Sleeping on its own, and what a layer above can add

Each key is read from the hire's record first, then from `~/.local/state/herdr-hires/config.json` (for all hires).

- `idle_sleep` (minutes, off by default): an awake hire idle this long falls asleep by itself; `hire ls --json` shows
  `sleepsAt`, and the countdown starts again when someone writes to it (its `turn` changes).
- `before_sleep` (a command run with `sh -c`, with `HIRE_SESSION` and `HIRE_NAME_OF`): must exit 0 before a hire sleeps;
  if not, it stays awake with the output in `lastError` and is asked again in 5 minutes. A line `te_toca: <what>` in
  its output marks the hire as needing its person (❓, as a turn that asks), until the person writes to it.
- Before a hire sleeps, its terminal must still run its session: after a `/clear` there the name follows the new
  session; if another session runs there, the hire lets the terminal go (never kills it) and sleeps with no terminal.
- A hire never sleeps while agents it started in its own terminal (`parent` in `hc ls`) are still working.
- `card/<name>.txt` in the same folder: extra lines its card shows under "waiting for" (the first five, then "and N more").
- `hire history <name> [--turns N] [--full] [--json]`: its last turns, read from its Claude Code transcript.
- A hire whose turn ends with a question or a `Your turn: …` line shows in Herdr's «Needs you» and its tab starts with
  `❓ ` until you write to it; a message that can't reach a hire for 3 minutes notifies you (`hire attention` lists both).
  A hire stopped at Claude's usage-limit screen is resumed after the reset (it picks «Stop and wait», never credits).
- Config in `~/.local/state/herdr-hires/config.json`, one line each:
  - `attend`: `"hires"` (default) or `"all"`: «Needs you» and the usage-limit resume also for every other Claude in Herdr (`hire attend all`).
  - `limit_reply`: what is typed after a usage-limit reset (default `"continue"`).
  - `machine_prefixes`: extra message prefixes that are not a person writing (so they don't clear «Needs you»).
  - `notify_title`: the title of system notifications (default `"hire"`).
  - `stuck_remind_min`: how often a stuck message notifies again, in minutes (default 120; 0 = once).

## For a tool on top (a layer that runs its own Claude sessions)

```bash
hire adopt client-acme --session <id> --dir ~/work/acme --group clients --plain -- --model sonnet   # from outside the session
hire tell client-acme --json --id <your-id> --from wsp --env K=V --urgent --hold-if-focused 120 "…"  # → {"id","queued"}
hire adopt client-b --session <id> --dir D --plain --state asleep --space <sp> --tab <tb> --json   # one already asleep, no terminal: wakes in its own tab
hire set client-acme idle_sleep=10 before_sleep="./closeout.sh"   # per-hire keys on its record (key= unsets); --json
hire set --global place_cmd="./place.sh" sign.lang=es attend=all   # config keys (a dotted key sets inside an object); an unknown key exits 1
hire untell client-acme <id>                  # take back one not delivered yet
hire ls --json                                # the contract: state, session, terminal, space, tab, alarms, group, messages (delivered: {terminal, seq} or null)…
hire release client-acme --json               # let go without touching its terminal; prints its queue, terminal and card (exit 3 while it wakes or falls asleep)
```

- `--plain`: resumed as itself (no identity prompt, no `HIRE_NAME`, no `--allowed-tools`), and messages typed in as they are.
- `--json` tells are saved under the lock and delivered by the daemon; a repeated `--id` adds nothing. `--env` is set
  only on the wake that message causes; `--hold-if-focused S`: with its tab on screen, a notification first and the
  message S seconds later.
- An agent that runs in another harness (a chat bridge, a service) shows as its hire with `hire attach <name> --external
  --dir D [--claude-config C] [--status CMD] [--start CMD] [--stop CMD] [--tell CMD] [--where TEXT]`: its own space and
  card, its face, `external` in `ls --json`. Herdr never opens it in a terminal: `wake` runs `--start`, `hire stop` runs
  `--stop`, `tell` and alarms run `--tell` (every command gets `HIRE_NAME_OF`, `HIRE_DIR`, `HIRE_SESSION`; `--tell` runs once
  per message, in order, with its `HIRE_ID` (the `--id` given), `HIRE_FROM`, `HIRE_KIND`, `HIRE_TEXT`; exit ≠ 0 keeps it
  and the ones behind it waiting, and after 3 min it shows as stuck with what the command said), "runs" is `--status` exiting 0,
  and its session is the newest transcript of D in C. A Herdr terminal that resumes that session is reported as a twin.
- A wake opens `claude --resume` with no message in its argv; the messages go in once that Claude is ready, so a
  `--resume` that dies loses nothing. If a terminal already runs the session, the message goes there, never a second one.

Config (`~/.local/state/herdr-hires/config.json`), one key per line:
- `place_cmd`: a command run with the hire's name; its output is the name of the space it wakes in (found, or made).
- `sign`: the tab's sign while asleep, `{"lang": "en"|"es", "template": "💤 {name}{wakes}", "wakes": " · wakes {when}"}` ({tab} = the tab's own name).
- `debounce_s`: seconds a sleeping hire waits after the first message so a burst is one wake (per hire: `debounce`, `adopt --debounce`); 0 = at once.
- `before_deliver` (per hire or for all): a command run with `sh -c` right before the waiting messages are typed into a hire, so a
  hire that was busy gets one letter about what it still has to read, not one per message. It gets `{"hire","session","now","messages":
  [{"id","from","at","text",…}]}` on stdin and may print `{"read":[ids],"letters":[{"ids":[ids],"text":"…"}]}`: `read` is never typed (and wakes
  nobody), a letter stands for the messages it names, the rest go as they are. No output, an error, an answer with an unknown or
  repeated id, or 15 s without one: every message goes as it is. Hires attached with `--external` don't use it.
- `alarm_note`: the line, with `{list}`, that tells a hire woken by an alarm which alarms are still set (a plain hire gets it only with this key).
- `face_cmd`: draws each hire's face in spacebar's sidebar; run with `sh -c`, with `HIRE_NAME_OF` and `HIRE_STATE` (needs_you, blocked, working, waking, awake, falling, asleep, stopped); it prints a path or an svg. Without it, the engine's cubes. The labels follow `sign.lang`. With `faces=false` a layer paints the sidebar itself; it can also give the list and the cards a face per hire in `data/hires/layer-faces.json` (`{hire: icon path}`).
- `listens_file` (default `listens.jsonl` in the store), `after_write` (run with `sh -c` after each write, e.g. a sync), `machine` (this box's name in it; default the hostname), `listen_days` (default 21), `wait_note` (`{for} {how}{why}.{last}`).

## One name, one session

```bash
hire who pm --json                 # who a name (or a session id, whole or 8+ chars) is, if it runs and where; unknown: exit 2
hire wake pm --focus               # wake it where it lives and bring it to the front
hire adopt pm --session <id> --dir D --relevo --why "moved to the new box"   # move the name to another session on purpose
```

- `adopt` refuses (exit 3) a name another session already embodies and a session that already is another name. The
  name moves by itself only after a `/clear` in its own terminal or when its old session never had a conversation.
  Every bind, move and refusal goes to `identity.jsonl` in the store.
- A hire whose tab is gone wakes in its own space; with the app not answering, still in its own (never a new one); if
  its space is gone, in one with its name.

## Listens, hours, meetings and waiting on another tab

```bash
hire listen pm --from "wsp:51987…" --why "the quote" --until +7d --hours "L-V 09:00-20:00 America/Lima" --json
hire event --from "wsp:51987…" --id <msg-id> --json -- "the client's text"   # → this box's listening hire; exit 4 = another box's, 1 = nobody
hire event --from "wsp:51987…" --urgent -- "…"   # out of hours too (and what was held goes with it)
hire event --from "wsp:51987…" --id <msg-id> --env K=V --json < text.txt   # a layer: the text on stdin, as is; --env and --hold-if-focused like tell
hire drop pm --from "wsp:51987…"                 # or --id <listen id>
hire ls --listens [--by-from] --json            # every box's, from the shared file
hire ls --listens --ended --json                  # the ended ones too, with status (open, dropped, replaced): a layer reconciling its copy needs proof a listen ended
hire hold pm --until 17:30 --then "The meeting ended: write the summary"   # no sleep before 17:30; prep/join = hire alarm
hire wait pm --for t1g5 --why "André approves the deploy there"            # or --for <hire>; --off takes it back
```

- One hire per sender: another one gets exit 3 unless `--take`. The same hire again renews it (new reason, end, hours).
- Out of a listen's hours an event waits in the queue for the opening: no wake, not stuck, shown in `hire ls --json`.
- Listens live in one append-only file (`listens_file`) a sync can merge line by line (`merge=union`); the rest of the
  store stays on each box, and a box only delivers its own listens. Past `until` the daemon ends them (an awake hire
  keeps them until it sleeps).
- While a hire waits on another tab it doesn't put «needs you» up; it is told when that one ends its turn (with its
  last words, as data), closes, or falls asleep. A wait ends after 7 days.
