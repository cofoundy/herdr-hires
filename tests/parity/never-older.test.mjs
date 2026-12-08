// A session opened before an update keeps the old plugin loaded; its SessionStart must not put the old command back.
// Mac, 8 Dec: ~/.local/bin/hire went back to 0.4.2 minutes after 0.4.4 was installed.
import test from "node:test";
import assert from "node:assert/strict";
import { freshHome } from "./herdr-plus.mjs";

freshHome();
const A = await import("../../cli/actions.mjs");

test("versions compare by number, not by text", () => {
  assert.ok(A.compareVersions("0.4.10", "0.4.9") > 0);
  assert.ok(A.compareVersions("0.4.2", "0.4.4") < 0);
  assert.equal(A.compareVersions("1.0", "1.0.0"), 0);
});

test("an older CLI never installs over a newer one; the same or newer does", () => {
  assert.equal(A.mayInstall({ version: "0.4.4" }, "0.4.2"), false);
  assert.equal(A.mayInstall({ version: "0.4.4" }, "0.4.4"), true);
  assert.equal(A.mayInstall({ version: "0.4.4" }, "0.4.5"), true);
  assert.equal(A.mayInstall(null, "0.4.2"), true, "nothing installed yet");
});
