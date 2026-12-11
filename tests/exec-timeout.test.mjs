// toolkit#375, 10 Dec: a before_sleep gate cut at 60 s was logged as «before_sleep said no: exit 127», with nothing
// saying it had run out of time. realSys.exec has to say a timeout is a timeout.
import test from "node:test";
import assert from "node:assert/strict";
import { realSys } from "../cli/herdr.mjs";

test("a command cut by its timeout says so in stderr, not a bare exit 127", () => {
  const r = realSys.exec("/bin/sh", ["-c", "echo started; sleep 5"], { timeout: 300 });
  assert.equal(r.code, 127);
  assert.equal(r.timedOut, true);
  assert.match(r.stderr, /timed out after 0\.3 s/);
});

test("a missing command still says what failed, and a normal one is unchanged", () => {
  const r = realSys.exec("/no/such/cmd", []);
  assert.equal(r.code, 127);
  assert.match(r.stderr, /ENOENT/);
  assert.equal(r.timedOut, undefined);
  const ok = realSys.exec("/bin/sh", ["-c", "echo hi; echo err >&2; exit 3"]);
  assert.deepEqual([ok.code, ok.stdout.trim(), ok.stderr.trim()], [3, "hi", "err"]);
});
