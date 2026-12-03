import assert from "node:assert/strict";
import test from "node:test";
import { ExternalMidiClock, PPQN } from "../public/midi-clock.js";

test("the readout holds 120.0 through pulse jitter and follows a sustained tenth of a BPM", () => {
  const clock = new ExternalMidiClock();
  let time = 0;
  for (let pulse = 0; pulse < PPQN * 20; pulse++) {
    time += 60000 / (120 * PPQN);
    const observed = time + Math.sin(pulse * 0.9) * 1.4 + Math.sin(pulse * 0.19) * 0.5;
    clock.pulse(observed);
    if (clock.displayBpm != null) assert.equal(clock.displayBpm.toFixed(1), "120.0");
  }
  assert.equal(clock.ready, true);
  assert.equal(clock.displayBpm, 120);
  for (let pulse = 0; pulse < PPQN * 8; pulse++) {
    time += 60000 / (120.1 * PPQN);
    clock.pulse(time + Math.sin(pulse * 0.9) * 1.4);
  }
  assert.equal(clock.displayBpm, 120.1);
});

test("pulse intervals are filtered after warmup and the phase reacquires after a gap", () => {
  const clock = new ExternalMidiClock();
  for (let pulse = 0; pulse <= PPQN; pulse++) clock.pulse(pulse * 20);
  assert.equal(clock.ready, true);
  assert.equal(clock.pulse(510), 30);
  assert.equal(clock.intervalMs, 20.25);
  clock.pulse(1000);
  assert.equal(clock.ready, false);
  assert.equal(clock.phaseMs, 1000);
  clock.pulse(1015);
  assert.equal(clock.intervalMs, 15);
});
