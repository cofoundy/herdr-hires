// A small fake of hc + herdr-app: enough Herdr for the flows to run in CI, with no window and no Claude.
export function fakeHerdr() {
  const h = { terminals: {}, panes: {}, spaces: {}, sent: [], calls: [], n: 0 };
  const flag = (args, name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
  const addTerminal = (space, tab, argv) => {
    const address = `t${++h.n}`, pane = `p${h.n}`;
    h.terminals[address] = { address, state: "live", agent: "claude-code", status: "working", turn: 0, argv, foreground: { argv: ["claude"] } };
    h.panes[pane] = { pane, terminal: address, space, tab };
    (h.spaces[space] ??= { id: space, name: space, tabs: {} }).tabs[tab] ??= { id: tab, name: tab };
    return { address, pane };
  };
  /** Its person closes a terminal's pane: the terminal goes, and so does a space left with nothing in it (Herdr's rule). */
  h.closePane = (t) => {
    delete h.terminals[t];
    for (const [p, x] of Object.entries(h.panes)) if (x.terminal === t) {
      delete h.panes[p];
      const sp = h.spaces[x.space];
      if (sp && !Object.values(h.panes).some((y) => y.tab === x.tab)) delete sp.tabs[x.tab];
      if (sp && !Object.keys(sp.tabs).length) delete h.spaces[x.space];
    }
  };
  h.sys = {
    sleep() {},
    exec(cmd, args) {
      h.calls.push([cmd, ...args]);
      const ok = (o) => ({ code: 0, stdout: typeof o === "string" ? o : JSON.stringify(o), stderr: "" });
      if (cmd === "hc") {
        const [sub, t] = args;
        if (sub === "ls") return ok({ terminals: Object.values(h.terminals).map(({ address, state, agent, status, turn }) => ({ address, state, agent, status, turn })) });
        if (sub === "get") return h.terminals[t] ? ok(h.terminals[t]) : { code: 1, stdout: "", stderr: "no such terminal" };
        if (sub === "run") {
          const labels = args.filter((_, i) => args[i - 1] === "--label");
          const space = labels.find((l) => l.startsWith("herdr.space="))?.split("=")[1];
          const tab = labels.find((l) => l.startsWith("herdr.tab="))?.split("=")[1];
          return ok({ address: addTerminal(space, tab, args.slice(args.indexOf("--") + 1)).address });
        }
        if (sub === "send") { h.sent.push([t, args[2]]); return ok({ started: true }); }
        if (sub === "read") return ok("the last screen\n");
        if (sub === "kill") { if (h.terminals[t]) h.terminals[t].state = "finished"; return ok({}); }
        if (sub === "rm") {
          delete h.terminals[t];
          for (const [p, x] of Object.entries(h.panes)) if (x.terminal === t) delete h.panes[p];
          return ok({ removed: t });
        }
        return ok({});
      }
      if (cmd === "herdr-app") {
        if (args[0] === "check") return ok("Check passed");
        if (args[0] === "ls") {
          return ok({ spaces: Object.values(h.spaces).map((s) => ({ id: s.id, name: s.name, machine: null, tabs: Object.values(s.tabs).map((tb) => ({ id: tb.id, name: tb.name, terminals: Object.values(h.panes).filter((p) => p.tab === tb.id && p.terminal).map((p) => ({ terminal: p.terminal, pane: p.pane })) })) })) });
        }
        if (args[0] === "do") {
          const what = args[1], rest = args.slice(2);
          if (what === "pane.split") {
            const from = h.panes[flag(rest, "pane")];
            if (!from) return { code: 1, stdout: "", stderr: "no such pane" };
            if (flag(rest, "mod")) {
              const pane = `p${++h.n}`;
              h.panes[pane] = { pane, mod: flag(rest, "mod"), props: JSON.parse(flag(rest, "props")), space: from.space, tab: from.tab };
              return ok({ pane });
            }
            const t = addTerminal(from.space, from.tab, JSON.parse(flag(rest, "argv")));
            return ok({ terminal: t.address, pane: t.pane });
          }
          if (what === "pane.close") { delete h.panes[flag(rest, "pane")]; return ok({}); }
          if (what === "space.new") { // a space starts with one tab and a shell in it
            const space = `sp${++h.n}`, tab = `tb${++h.n}`;
            h.spaces[space] = { id: space, name: flag(rest, "name") ?? "", folder: flag(rest, "folder"), tabs: {} };
            const t = addTerminal(space, tab, ["-zsh"]);
            Object.assign(h.terminals[t.address], { agent: null, status: null, foreground: { argv: ["-zsh"] } });
            return ok({ space, tab, terminal: t.address, pane: t.pane });
          }
          if (what === "tab.new") {
            const space = flag(rest, "space") ?? Object.keys(h.spaces)[0];
            if (!h.spaces[space]) return { code: 1, stdout: "", stderr: "no such space" };
            const tab = `tb${++h.n}`, pane = `p${++h.n}`;
            h.spaces[space].tabs[tab] = { id: tab, name: flag(rest, "name") ?? "" };
            h.panes[pane] = { pane, mod: flag(rest, "mod"), props: JSON.parse(flag(rest, "props") ?? "{}"), space, tab };
            return ok({ tab, pane });
          }
          if (what === "space.rename") { if (h.spaces[flag(rest, "id")]) h.spaces[flag(rest, "id")].name = flag(rest, "name"); return ok({}); }
          if (what === "tab.rename") {
            for (const s of Object.values(h.spaces)) if (s.tabs[flag(rest, "id")]) s.tabs[flag(rest, "id")].name = flag(rest, "name");
            return ok({});
          }
          return ok({});
        }
      }
      return { code: 127, stdout: "", stderr: `fake: no ${cmd}` };
    },
  };
  return h;
}
