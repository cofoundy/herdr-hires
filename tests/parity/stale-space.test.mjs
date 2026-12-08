// toolkit#375 fila 12 · Reparar lugares: a hire adopted asleep keeps the space its tab is really in, not the one a
// layer recorded months ago; and waking it in its tab never makes a second space for that tab. Mac, 8 Dec: comercial
// was adopted with a space id from November; its wake started Claude with that id and Herdr made a new space «leads»
// with a copy of its tab, while its real space «Comercial» kept the old card.
import test from "node:test";
import assert from "node:assert/strict";
import { freshHome, herdrPlus } from "./herdr-plus.mjs";

const root = freshHome();
const A = await import("../../cli/actions.mjs");
const store = await import("../../cli/store.mjs");
const P = await import("../../cli/plug.mjs");
const get = (n) => store.load().hires[n];

test("adopted asleep with a stale space: it takes the space its tab is in; its wake runs there", () => {
  const h = herdrPlus();
  h.spaces.spReal = { id: "spReal", name: "Comercial", tabs: { tbC: { id: "tbC", name: "comercial" } } };
  P.adoptSession(h.sys, { name: "comercial", session: "8a16825a-70cb-40d7-9f31-21d86e2ba4f7", dir: root, plain: true, state: "asleep", space: "spOld", tab: "tbC" });
  assert.equal(get("comercial").space, "spReal");
  store.update((d) => { d.hires.comercial.space = "spOld"; }); // a store written before this fix
  A.wake(h.sys, "comercial");
  const t = get("comercial").terminal;
  assert.equal(h.labels[t]?.["herdr.space"], "spReal", "run in the space its tab is in");
  assert.equal(get("comercial").space, "spReal");
  assert.equal(h.spaces.spOld, undefined, "no second space");
  A.forget(h.sys, "comercial");
});
