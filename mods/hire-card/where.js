// Which machine a card's hire lives on (#50). The app shows spaces of every machine it reaches, and a card runs in
// the app here whatever machine its space is on. Mod props are stored as given (no machine in them), so the card asks
// the machines that show a hire card for its hire, this one first, and keeps the one whose tab holds a card.

/** The machine of an id the app shows (`<machine>/tb…`), or null for this one. */
export function machineOf(id, names) {
  const s = String(id ?? "");
  const i = s.indexOf("/");
  return i > 0 && names.includes(s.slice(0, i)) ? s.slice(0, i) : null;
}

/** An id on `on` as the app here shows it. */
export const shown = (on, id) => (on && id ? `${on}/${id}` : id);

/** The machines showing a hire card, this one (null) first, then in the app's order. */
export function cardMachines(panes, names) {
  const has = new Set(panes.filter((p) => p.mod === "hire-card").map((p) => machineOf(p.tab, names)));
  const list = [null, ...names].filter((m) => has.has(m));
  return list.length ? list : [null, ...names]; // the panes not known yet: every machine
}

/**
 * Find the hire `name`: `card(on)` reads its card on a machine (null: this one) and throws when that machine
 * doesn't answer. Returns {on, data} (a hire whose card tab is shown here wins; else the first found), or
 * {on: undefined, data: null, down: [{on, error}]} when nobody has it — `down` the machines that didn't answer.
 */
export async function locate(name, { panes, names, card }) {
  const tabs = new Set(panes.filter((p) => p.mod === "hire-card").map((p) => p.tab));
  const found = [], down = [];
  for (const on of cardMachines(panes, names)) {
    let data;
    try { data = await card(on); } catch (e) { down.push({ on, error: String(e?.message ?? e) }); continue; }
    if (!data || data.missing) continue;
    if (data.tab && tabs.has(shown(on, data.tab))) return { on, data };
    found.push({ on, data });
  }
  return found[0] ?? { on: undefined, data: null, down };
}

/** Is the card of the hire in `tab` of `on` the pane that has the keyboard's attention? */
export function inFocus(on, tab, { focused, panes }) {
  if (!focused?.pane || focused.tab !== shown(on, tab)) return false;
  return panes.some((p) => p.pane === focused.pane && p.mod === "hire-card");
}

/** The argv of `hire <args…>` run by the app here: on this machine, or `hire on <machine> …`. */
export const hireArgs = (cli, on, args) => [cli.cli, ...(on ? ["on", on] : []), ...args];

/** A terminal's argv for `hire <args…> | less -R` in a split of the card's tab, which runs on the tab's machine:
 * there, its own `hire`. */
export function splitArgv(cli, on, args) {
  if (on) return ["/bin/sh", "-c", 'exec "$HOME/.local/bin/hire" "$@" | less -R', "hire", ...args];
  return ["/bin/sh", "-c", 'exec "$0" "$@" | less -R', cli.node, cli.cli, ...args];
}
