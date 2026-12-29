// Opening a sleeping hire's tab puts the keyboard in its message box: Herdr only sends "focus" when `pane.go` moves onto
// the card, so a click on the tab (or the sidebar) left what you typed going nowhere.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { host, loadMod, makeCx } from "./fixtures/mod-host.mjs";

const HireCard = await loadMod(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "mods", "hire-card", "main.js"));
host.files["/app/data/hires/cli.json"] = JSON.stringify({ node: "node", cli: "hire.mjs", home: "/state", version: "test" });
const until = async (fn) => { for (let i = 0; i < 400 && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); assert.ok(fn()); };

async function card(more = {}) {
  host.exec = async () => ({ code: 0, stdout: JSON.stringify({ name: "pm", state: "asleep", tab: "tb1", alarms: [], lines: [], ...more }), stderr: "" });
  host.panes = [{ pane: "p1", mod: "hire-card", tab: "tb1" }, { pane: "p2", terminal: "t2", tab: "tb1" }, { pane: "p3", mod: "hire-card", tab: "tb3" }];
  host.focused = null;
  host.runs.length = 0;
  const c = new HireCard(), cx = makeCx();
  c.init({ name: "pm" }, cx);
  await until(() => c.data);
  c.taken = 0;
  c.input.focus = () => { c.taken++; };
  return { c, cx };
}
const at = (pane, tab) => { host.focused = { pane, tab }; };

test("arriving at its pane takes the keyboard, once; coming back takes it again", async () => {
  const { c } = await card();
  at("p3", "tb3"); c.arrive();
  assert.equal(c.taken, 0, "another hire's card");
  at("p1", "tb1"); c.arrive(); c.arrive();
  assert.equal(c.taken, 1, "staying doesn't take it from a search or another panel");
  at("p2", "tb1"); c.arrive();
  assert.equal(c.taken, 1, "the terminal beside it");
  at("p1", "tb1"); c.arrive();
  assert.equal(c.taken, 2);
});

test("an external hire with no way to get messages has no box: the card itself takes it", async () => {
  const { c, cx } = await card({ external: { canTell: false } });
  at("p1", "tb1"); c.arrive();
  assert.equal(c.taken, 0);
  assert.equal(cx.focused, true);
});

test("up in an empty box shows its last screen; with something written it is the box's", async () => {
  const { c, cx } = await card();
  c.typing = true;
  c.input.set_value("hi"); c.key({ keystroke: "up" }, cx);
  assert.equal(host.runs.length, 0);
  c.input.set_value(""); c.key({ keystroke: "up" }, cx);
  assert.equal(host.runs[0].name, "pane.split");
});
