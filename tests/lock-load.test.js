import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const runner = fileURLToPath(new URL("./manual/stress-locks.mjs", import.meta.url));

test("the load runner verifies a 32-lock burst and detects an overloaded Live bridge", { timeout: 20000 }, async () => {
  const args = [runner, "--steps", "8"];
  const good = JSON.parse((await run(process.execPath, args, { timeout: 8000 })).stdout);
  assert.equal(good.passed, true);
  assert.equal(good.requestedWrites, 256);
  assert.equal(good.confirmedWrites, 256);
  assert.equal(good.feedback.received, 256);
  assert.ok(good.liveRoundTripMs.reply.p95 > 0);
  assert.ok(good.liveRoundTripMs.observer.p95 > 0);
  assert.equal(good.finalReadbackMismatches, 0);
  assert.equal(good.defaultsRestored, true);

  await assert.rejects(run(process.execPath, [...args, "--latency-ms", "80"], { timeout: 8000 }), (error) => {
    assert.equal(error.code, 1, error.stderr);
    const overloaded = JSON.parse(error.stdout);
    assert.equal(overloaded.passed, false);
    assert.ok(overloaded.failures.missingWrites > 0);
    assert.ok(overloaded.failures.lateWrites > 0);
    assert.ok(overloaded.adapterOutcomes["parameter-write-in-flight"] > 0);
    assert.equal(overloaded.defaultsRestored, true);
    return true;
  });
});
