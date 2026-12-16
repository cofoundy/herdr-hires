// herdr-hires#56 · A session that becomes a hire (`hire adopt` from inside it) wears its name like one `hire new`
// made: its tab always, its space too when the tab is alone there (a shared space keeps its name).
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { freshHome, herdrPlus } from "./herdr-plus.mjs";

const root = freshHome();
process.env.CLAUDE_CONFIG_DIR = path.join(root, "claude");
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const S1 = "77777777-aaaa-4aaa-8aaa-000000000007", S2 = "88888888-bbbb-4bbb-8bbb-000000000008";

function adoptHere(h, t, session, name) {
  process.env.CLAUDE_CODE_SESSION_ID = session; process.env.HC_TERMINAL_ID = t;
  try { return A.adopt(h.sys, { name, about: "x" }); } finally { delete process.env.CLAUDE_CODE_SESSION_ID; delete process.env.HC_TERMINAL_ID; }
}

test.afterEach(() => { for (const n of Object.keys(store.load().hires)) A.forget(herdrPlus().sys, n); });

test("alone in its space: the space and the tab take the hire's name", () => {
  const h = herdrPlus();
  const t = h.external(["claude"], { space: "spBF", tab: "tbBF" });
  h.spaces.spBF.name = "BrainFlow"; h.spaces.spBF.tabs.tbBF.name = "1";
  adoptHere(h, t, S1, "visa-o1");
  assert.equal(h.spaces.spBF.name, "visa-o1");
  assert.equal(h.spaces.spBF.tabs.tbBF.name, "visa-o1");
  assert.equal(store.load().hires["visa-o1"].spaceName, "visa-o1");
});

test("in a shared space: only its tab takes the name", () => {
  const h = herdrPlus();
  h.external(["zsh"], { space: "spSH", tab: "tbOther" });
  const t = h.external(["claude"], { space: "spSH", tab: "tbMine" });
  h.spaces.spSH.name = "cofoundy";
  adoptHere(h, t, S2, "scout");
  assert.equal(h.spaces.spSH.name, "cofoundy");
  assert.equal(h.spaces.spSH.tabs.tbMine.name, "scout");
  assert.equal(h.spaces.spSH.tabs.tbOther.name, "tbOther");
});
