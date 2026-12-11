import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { checkLockTrace } from "./manual/lock-trace-report.mjs";

const occurrenceId = "1/1/24";
const notes = (options = {}) => ({ adapter: "g2", mode: "notes", lanes: 1, samples: 1, budgetMs: 0, ...options });
const attack = [
  { stage: "resolved", kind: "note_on", occurrenceId, targetAtMs: 100 },
  { stage: "midi-submit", kind: "note_on", occurrenceId, targetAtMs: 102 },
  { stage: "midi-submit", kind: "note_on", occurrenceId, targetAtMs: 104 }
];

function boundary(stage, atMs, address = "A") {
  return { stage, atMs, kind: "boundary", address, value: 21, occurrenceId };
}

test("the G2 gate uses the last of all lanes against the earliest submitted chord note", () => {
  const trace = [...attack,
    boundary("g2-write-complete", 101, "B"),
    boundary("g2-queued", 85),
    boundary("g2-write-start", 90),
    boundary("g2-write-complete", 96),
    boundary("g2-write-start", 96, "B")];
  const report = checkLockTrace(trace, notes({ lanes: 2 }));
  assert.equal(report.passed, true);
  assert.equal(report.expectedNotes, 1);
  assert.equal(report.lastWriteRelativeToNoteMs.max, -1);
  assert.equal(report.queueMs.p95, 5);
  assert.equal(report.writeMs.p95, 6);
  assert.equal(checkLockTrace(trace, notes({ lanes: 3 })).problems.incomplete, 1);
  assert.equal(checkLockTrace(trace, notes({ lanes: 2, samples: 2 })).passed, false);
  const late = trace.map((event) => event.address === "B" && event.stage === "g2-write-complete" ? { ...event, atMs: 103 } : event);
  assert.equal(checkLockTrace(late, notes({ lanes: 2 })).problems.late, 1);
  assert.equal(checkLockTrace(late, notes({ lanes: 2, budgetMs: 1 })).passed, true);
});

test("the Live gate catches silent writes, skipped writes, missing notes and trace drops", () => {
  const options = notes({ adapter: "live" });
  const complete = { ...boundary("live-write-complete", 98, [0, 0, 0]), occurrenceId: "1/9/24", pairedOccurrenceId: occurrenceId };
  assert.equal(checkLockTrace([...attack, complete], options).passed, true);
  assert.equal(checkLockTrace(attack, options).problems.incomplete, 1);
  assert.equal(checkLockTrace([attack[0], complete], options).problems.noMidi, 1);
  const skipped = { ...complete, stage: "live-write-skipped", reason: "bridge-write-limit" };
  const report = checkLockTrace([...attack, skipped], options);
  assert.equal(report.passed, false);
  assert.equal(report.skips["bridge-write-limit"], 1);
  assert.equal(report.problems.failed, 1);
  assert.equal(checkLockTrace([...attack, complete, { stage: "trace-dropped", count: 2 }], options).passed, false);
});

test("slide gaps use completion time and each address needs enough samples", () => {
  const intermediate = (address, atMs) => ({ stage: "g2-write-complete", kind: "intermediate", address, atMs });
  const trace = [intermediate("a", 0), intermediate("b", 6), intermediate("a", 12), intermediate("b", 24),
    boundary("g2-write-complete", 60, "a"), intermediate("a", 100), intermediate("a", 112),
    { ...intermediate("a", 109), stage: "g2-superseded", reason: "newer-write" }];
  const options = notes({ mode: "slides", lanes: 2, samples: 1, budgetMs: 18 });
  const report = checkLockTrace(trace, options);
  assert.equal(report.passed, true);
  assert.equal(report.gapMsByAddress['"a"'].count, 2);
  assert.equal(report.gapMsByAddress['"b"'].max, 18);
  assert.equal(report.skips["newer-write"], 1);
  assert.equal(checkLockTrace(trace, { ...options, budgetMs: 17 }).passed, false);
  assert.equal(checkLockTrace(trace, { ...options, samples: 2 }).passed, false);
  assert.equal(checkLockTrace([...trace, { ...intermediate("a", 114), stage: "g2-write-failed" }], options).passed, false);
});

test("the trace command checks each capture and exits unsuccessfully if any fail", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "studio-grid-lock-trace-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const good = join(dir, "pass.log");
  const bad = join(dir, "fail.log");
  const write = (file, events) => writeFile(file, events.map((event) => `[lock-trace] ${JSON.stringify(event)}\n`).join(""));
  await Promise.all([write(good, [...attack, boundary("g2-write-complete", 101)]), write(bad, attack)]);
  const cli = fileURLToPath(new URL("./manual/check-lock-trace.mjs", import.meta.url));
  const run = (...files) => spawnSync(process.execPath, [cli, "--adapter", "g2", "--samples", "1", ...files], { encoding: "utf8" });
  assert.equal(run(good).status, 0);
  const combined = run(good, bad);
  assert.equal(combined.status, 1);
  assert.deepEqual(JSON.parse(combined.stdout).reports.map(({ passed }) => passed), [true, false]);
});
