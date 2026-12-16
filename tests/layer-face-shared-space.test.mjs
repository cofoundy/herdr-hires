import { test } from "node:test";
import assert from "node:assert/strict";
import { soleSpace } from "../cli/faces.mjs";

test("a layer face is kept only for a hire alone in its space", () => {
  const hires = {
    a: { name: "a", space: "sp1" }, b: { name: "b", space: "sp1" }, c: { name: "c", space: "sp2" }, d: { name: "d" },
  };
  const layer = soleSpace({ a: "/x/one.svg", b: "/x/one.svg", c: "/x/two.svg" }, hires);
  assert.deepEqual(layer, { c: "/x/two.svg" });
});
