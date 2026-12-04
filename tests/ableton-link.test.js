import assert from "node:assert/strict";
import test from "node:test";
import { linkBeatAtTime, linkTimeAtBeat, nextLinkBoundary, sampleLinkClock } from "../server/link-clock.js";

test("Link launch leaves time to prepare and schedules subdivisions from session tempo", () => {
  const reads = [1000, 1000.4];
  const sample = sampleLinkClock({ beat: 3.95, tempo: 120 }, () => reads.shift());
  assert.deepEqual(sample, { beat: 3.95, bpm: 120, atMs: 1000.2 });
  assert.equal(nextLinkBoundary(sample, 4, 20), 4);
  assert.equal(nextLinkBoundary(sample, 4, 32), 8);
  assert.equal(linkTimeAtBeat(sample, 4.25) - linkTimeAtBeat(sample, 4), 125);
});

test("Link discards timing reads interrupted by a stall or a tempo change", () => {
  const reads = [1000, 1003];
  assert.equal(sampleLinkClock({ beat: 1, tempo: 120 }, () => reads.shift()), null);
  const tempos = [120, 132];
  const link = { beat: 1, get tempo() { return tempos.shift(); } };
  assert.equal(sampleLinkClock(link, () => 1000), null);
});

test("seeding a local Link clock preserves the next internal step deadline", () => {
  const internalNextStep = { beat: 6.25, atMs: 1250, bpm: 120 };
  const now = 1200;
  const seededClock = { beat: linkBeatAtTime(internalNextStep, now), atMs: now, bpm: 120 };
  assert.ok(Math.abs(linkTimeAtBeat(seededClock, internalNextStep.beat) - internalNextStep.atMs) < 1e-6);
  assert.ok(Math.abs(linkTimeAtBeat(seededClock, internalNextStep.beat + 0.25) - 1375) < 1e-6);
});
