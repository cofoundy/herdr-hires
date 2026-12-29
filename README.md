<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/banner-dark.png">
  <img alt="herdr-hires: Claude Code agents that sleep until there's work" src="assets/banner-light.png">
</picture>

# herdr-hires

**Build your Claude Code team like a company, and run it from Herdr.** Each hire has a name, a job and its own memory. Between jobs it sleeps and spends nothing; when its people, its alarm or its event call, it wakes up and gets to work.

A hire is a Claude Code session working in its own [Herdr](https://herdr.dev) space. When it's done, it falls asleep: its process ends, so it holds no memory and spends no tokens. When someone writes to it, its alarm rings or a webhook arrives, it wakes up in its own tab, with its whole conversation, and picks up where it left off.

<sub>Built by <a href="https://cofoundy.dev/?utm_source=github&utm_medium=readme&utm_campaign=herdr-hires">Cofoundy</a>, the agency that runs on its own agents and open-sources the tools.</sub>

![A hire asleep in its room: what it does, what it waits for, what wakes it and where it left off](demo/hero/assets/card-tight.png)

## What it looks like

**Its space.** Each hire lives in its own Herdr space. It shows in Spaces and Agents like any other, and in «Needs you» when it has a question for you.

**Its room.** Asleep, a hire's tab becomes its room at night: the hire dozing on its rug, with who it is, what it's waiting for, what wakes it and where it left off. Its message box is ready as soon as you open the tab: type and press Enter (or just Enter) and it wakes and answers right in that tab.

**Hires talk to each other.** A hire can wake another by name and hand it work; the message arrives signed with the sender's name. Your PM hire can ask your codebase hire where something lives without you in the middle.

## Made for

🏢 **A team with roles.** The one that knows your client's repo, the one that watches deploys, the one that writes the weekly report. Each keeps its context for weeks and costs nothing between jobs.

⏰ **Waiting without babysitting.** "Check the deploy in 30 minutes." "Ping me at 9 with what broke overnight." The hire sets its own alarm, sleeps, and comes back on time.

🤝 **Roles that hand work to each other.** A hire wakes another by name (`hire tell reviewer "PR #48 is ready"` from inside it) and the message arrives signed.

🪝 **Anything that can POST.** CI, a cron job, a form, your phone's shortcuts: one HTTP call wakes a hire with the payload as its first prompt.

## Install

You need Herdr, Claude Code and Node 18 or newer (tested on macOS and Arch Linux with Claude Code 2.1.336). In a terminal (not inside Claude):

```sh
claude plugin marketplace add cofoundy/herdr-hires
claude plugin install herdr-hires@herdr-hires
```

Then start Claude Code once inside Herdr: the plugin installs the room into Herdr, and puts the `hire` command in `~/.local/bin`. To make your first hire, ask Claude: *"make me a hire called scout that knows this repo"*.

The first time a hire starts in a folder Claude Code hasn't seen, it asks whether you trust it: answer in the hire's tab.

<details>
<summary>Without the plugin manager</summary>

```sh
git clone https://github.com/cofoundy/herdr-hires.git
node herdr-hires/cli/hire.mjs setup
```

`setup` copies the card into `~/.config/herdr-app/mods/hire-card/`, checks it with `herdr-app check`, and writes `~/.local/bin/hire`. The skills that teach hires to sleep live in `skills/`; copy them to `~/.claude/skills/` to use them outside the plugin.
</details>

## Everything it does

```text
hire <name> --about "..." [--dir D] [-- <claude flags>]   hire one, in its own space
hire tell <name> <message…>              write to it (asleep: wakes it · busy: delivered when its turn ends)
hire alarm <name> --at <when> [message]  +30m, +2h, +1d, 09:30, or an ISO date
hire sleep [--why W] [--note N] [--until <when>]   (inside a hire) sleep when this turn ends
hire wake <name>                         wake it by hand
hire ls                                  who exists, awake or asleep, what they wait for
hire adopt <name> [--about "..."]        turn the Claude Code session you're in into a hire
hire webhook on [--port 7717]            let anything POST /tell/<name>
hire forget <name>                       remove it (its conversation stays in Claude Code)
hire you [name]                          the name your messages carry (default: your login)
```

Everything the room does goes through these commands, so a script or another agent can do it too.

Hires learn all of this from their system prompt and the plugin's `sleep` skill, so you rarely type `hire sleep` yourself: a hire puts itself to sleep when it's waiting, and writes the note its future self reads on waking.

**How a message gets in.** A hire that's asleep wakes up with the message as its first prompt. One that's working gets it as soon as its turn ends. One that's idle gets it typed in right away. Messages that pile up while it sleeps arrive together.

**A nap you can cancel.** A hire falls asleep only when its turn ends. If you write to it before that, it stays awake.

**Flags for unattended wakes.** A hire that wakes up alone will stop at the first permission prompt, and Herdr shows it as waiting for you. To let it act alone, give it flags when you hire it; they're replayed on every wake:

```sh
hire scout --about "..." -- --permission-mode acceptEdits
```

## Webhooks

```sh
hire webhook on
```

prints the URL and a token. Then, from anything on this machine:

```sh
curl -X POST http://127.0.0.1:7717/tell/scout \
  -H "Authorization: Bearer $TOKEN" \
  -d "The nightly build failed: https://ci.example.com/runs/991"
```

A JSON body works too: `{"from": "github", "text": "..."}`. It listens on 127.0.0.1 only. To reach it from outside (GitHub Actions, a phone), put it behind something you already trust, such as Tailscale or a tunnel, and keep the token secret (`hire webhook on --host 0.0.0.0` binds every interface).

## Faces

Every hire gets a face of its own color, awake and asleep: a small cube, the same family as the faces of Cofoundy's own agents. With [herdr-spacebar](https://github.com/cofoundy/herdr-spacebar) installed, the face shows in the Spaces sidebar: breathing while it's awake, eyes closed with an "asleep" chip while it sleeps. Without it, the card in its tab still shows the face.

To draw your own, set a command: `hire set --global face_cmd='my-faces'`. It runs with `HIRE_NAME_OF`, `HIRE_SESSION_OF` and `HIRE_STATE` and prints a path, an SVG, or JSON (`{"svg", "frames": ["<svg…>", …], "every": 100}`, or `{"states": {"working": {…}, …}}` for all at once).

## Needs you

```sh
hire needs-you on
```

puts one list at the top of Herdr's Agents: every session that waits for you, hire or not, on any machine this Herdr reaches, one line each, with what it asks. A click takes you there. Hires show their face, moving with what they do, instead of Claude Code's icon.

It works on personal copies of two Herdr mods (`mod.clone`) in your own layout, so it needs a personal layout (`layout.clone`). If a Herdr update moves the lines it changes, you get Herdr's own list back until this plugin catches up. `hire needs-you off` undoes it.

A layer can add its own items to the list: `hire set --global needs_you_layer=<folder>`, with a `main.js` that exports `Layer` (its methods are at the top of `mods/needs-you/list.js`).

## What it runs and writes

Herdr mods and Claude Code plugins are trusted code, so here is all of it:

- **Runs** `hc` (ls, get, run, send, read, kill, rm, label, and `exec --on <machine>` for a card in a space of another machine: `hire` there, over the connection Herdr already has) and `herdr-app` (ls, check, and the `pane.split`, `pane.close`, `pane.rename`, `tab.new`, `tab.rename`, `space.new`, `space.rename`, `space.select` and `tab.select` commands), and `claude` in the hires' own terminals.
- **A small daemon** (`hire daemon status`): one Node process that rings alarms, puts a hire to sleep when its turn ends and delivers messages that waited. A hire whose Claude ended keeps its place: its card says it stopped (Enter resumes it), in its own space, made again if Herdr removed it once empty. It starts on demand with any `hire` command, a sleeping hire's card, or a Claude Code session start, and exits five minutes after the last hire is gone. With the webhook on, it also listens on its port.
- **Writes** its store in `~/.local/state/herdr-hires/` (the hires, waiting messages, last screens, a log), the card in `~/.config/herdr-app/mods/hire-card/`, faces and rooms in `~/.config/herdr-app/data/hires/`, with `hire needs-you on` the copies `mods/needs-you/` and `mods/needs-you-status/` and their names in your layout, `~/.local/bin/hire`, and, if herdr-spacebar is installed, its own entries in spacebar's `live.json`.
- **Saves** a hire's last screen when it falls asleep (`hire screen <name>`, or *See its last screen* on its card), in that same store.
- **Sends** nothing anywhere: no network calls, no telemetry. The webhook only listens. What you type in a room goes to that hire only, through `hire tell`.

## Limits

- Claude Code only. A hire lives on one machine; a card shown in a space of another machine reads and wakes it on its own machine (`hire on <machine> …`, which needs `hire` set up there). A machine with only herdr-core (no app) can't draw cards: the daemon of a machine whose app shows it draws them there, closes them when its hire wakes and names its tab and space (`hire dress`, asked every 15 s).
- Claude Code deletes conversations after 30 days unless `cleanupPeriodDays` in `~/.claude/settings.json` says otherwise. A hire asleep longer than that can't come back: raise it (`"cleanupPeriodDays": 730`).
- After a reboot, alarms ring once the daemon is back: open Claude Code, run any `hire` command, or look at a sleeping hire's tab.
- A hire's card appears when its tab is shown; until then the tab is there, named `💤 <name>`.

## License

Apache-2.0 ([LICENSE](LICENSE)). Not affiliated with OpenAI, xAI or Anthropic.
