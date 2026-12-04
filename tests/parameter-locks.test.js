import assert from "node:assert/strict";
import test from "node:test";
import { AudioEventScheduler } from "../public/scheduler.js";
import { LockTrace } from "../public/lock-trace.js";
import { ParameterEngine } from "../public/parameter-engine.js";
import { ccValue, createCCAdapter, LAUNCHER_PARAMETER_PAGE, parseControlChange } from "../public/parameter-midi.js";
import { ParameterPlayback } from "../public/parameter-playback.js";
import { SGridState } from "../server/state.js";

const lock = (value, slide = false) => ({ lock: value, slide });
const assignment = (index, options = {}) => ({
  id: `lane-${index}`, name: `Lane ${index + 1}`, outId: "synth", channel: 1,
  cc: index + 20, baseline: { value: 76, source: "manual", at: 1 }, ...options
});

test("the parameter strip shares the grid playhead's column and LED level", () => {
  const state = new SGridState();
  state.ledLevels.playhead = 12;
  state.ledLevels.step_on = 8;
  state.setPatternLength(1, 1, 32);
  const pattern = state.pages[1].patterns[1];
  assert.deepEqual(state.gridPlayhead(), { page: 1, pattern: 1, bar: 0, column: 0, level: 12 });
  state.playheads[1] = 18;
  assert.equal(state.gridPlayhead(), null);
  pattern.barView = 1;
  const playhead = state.gridPlayhead();
  assert.deepEqual(playhead, { page: 1, pattern: 1, bar: 1, column: 2, level: 12 });
  assert.equal(state.renderLED()[playhead.column], playhead.level);
  assert.equal(state.renderUIFrame()[playhead.column], playhead.level);

  state.setIsomorphicMode(1, true);
  const isomorphic = state.gridPlayhead();
  const frame = state.renderIsomorphicUIFrame();
  const ordinaryRow = Array.from({ length: 8 }, (_, row) => row)
    .find((row) => state.getIsomorphicNoteInfo(isomorphic.column, row - 1, state.pages[1]).degree !== 0);
  assert.equal(isomorphic.column, playhead.column);
  assert.equal(frame[ordinaryRow * 16 + isomorphic.column], isomorphic.level);
  state.pages[1].sequencerStopped = true;
  assert.equal(state.gridPlayhead(), null);
  state.pages[1].sequencerStopped = false;
  state.patternControlMode = true;
  state.syncPlayheads(18);
  assert.deepEqual(state.gridPlayhead(), { page: 0, pattern: 1, bar: 0, column: 2, level: 12 });
});

function core() {
  const writes = [];
  const engine = new ParameterEngine({
    normalize: ccValue,
    write: (address, value, timing) => { writes.push({ address, value, ...timing }); return true; }
  });
  engine.register("lane", "any adapter address", 76);
  return { engine, writes };
}

function visit(engine, steps, step, position = step, length = 16, hasNote = true) {
  engine.visit("lane", { step, position, length, hasNote, positionAfter: (distance) => position + distance, steps });
}

test("native targets inherit one track slot and retain step locks when the adapter changes", () => {
  const state = new SGridState();
  const native = {
    id: "g2-level", name: "Level",
    native: { area: 1, module: 2, parameter: 0, type: 4, min: 0, max: 5, topology: "a".repeat(64) },
    baseline: { value: 3, at: 1 }
  };
  assert.equal(state.setParameterDevice(1, "g2", 2), null);
  assert.match(state.setParameterAssignment(1, 0, assignment(0)), /Nord G2/);
  assert.equal(state.setParameterAssignment(1, 0, native), null);
  assert.match(state.setParameterAssignment(1, 1, { ...native, id: "same-address" }), /already assigned/);
  state.setParameterStep(1, 1, 0, 0, { lock: 10 });
  const reopened = new SGridState();
  assert.equal(reopened.loadSnapshot(state.snapshot()), true);
  let track = reopened.parameterConfig().tracks[1];
  assert.deepEqual(track.device, { adapter: "g2", slot: 2 });
  assert.equal(track.lanes[0].slot, 2);
  assert.equal(track.steps[1][0][0].lock, 5);
  assert.equal(reopened.setParameterDevice(1, "midi"), null);
  track = reopened.parameterConfig().tracks[1];
  assert.equal(track.lanes[0], null);
  assert.equal(track.steps[1][0][0].lock, 5);
});

test("empty steps hold locks and only an unlocked note step restores the default", () => {
  const { engine, writes } = core();
  const steps = { 0: lock(100), 2: lock(100), 5: lock(0), 7: lock(76) };
  for (let step = 0; step < 9; step++) {
    visit(engine, steps, step, step, 16, [2, 3, 4, 8].includes(step));
  }
  assert.deepEqual(writes.map(({ kind, value, timestamp }) => [kind, value, timestamp]), [
    ["boundary", 100, 0], ["default", 76, 3], ["boundary", 0, 5], ["boundary", 76, 7]
  ]);
  assert.equal(engine.getState("lane").baseline, 76);
});

test("slides use musical position, hit their destination exactly and wrap in traversal order", () => {
  const { engine, writes } = core();
  const steps = { 2: lock(110, true), 6: lock(30) };
  for (let step = 0; step < 8; step++) {
    visit(engine, steps, step);
    if (step === 2) engine.sample(2.5);
  }
  assert.deepEqual(writes.map(({ value }) => value), [76, 110, 100, 90, 70, 50, 30, 76]);
  writes.length = 0;
  const wrap = { 13: lock(20, true), 1: lock(100) };
  for (let position = 13; position <= 17; position++) {
    visit(engine, wrap, position % 16, position);
  }
  assert.deepEqual(writes.map(({ value }) => value), [20, 40, 60, 80, 100]);
});

test("a single lock and an inert flag do not slide, while two equal-value locks do", () => {
  const { engine, writes } = core();
  const steps = { 0: lock(14, true), 1: lock(null, true) };
  visit(engine, steps, 0);
  assert.equal(engine.getState("lane").slide, null);
  visit(engine, steps, 1);
  assert.deepEqual(writes.map(({ value }) => value), [14, 76]);
  steps[2] = lock(14);
  visit(engine, steps, 0, 16);
  assert.deepEqual(engine.getState("lane").slide, { start: 16, end: 18, from: 14, to: 14 });
  engine.sample(17);
  visit(engine, steps, 2, 18);
  assert.deepEqual(writes.map(({ value }) => value), [14, 76, 14]);
});

test("restoring mid-slide is idempotent and discards later intermediates", () => {
  const { engine, writes } = core();
  visit(engine, { 0: lock(0, true), 8: lock(127) }, 0);
  engine.sample(4);
  assert.equal(engine.restore("lane"), true);
  engine.sample(6);
  assert.equal(engine.restore("lane"), true);
  assert.deepEqual(writes.map(({ value }) => value), [0, 64, 76]);
  assert.equal(writes.at(-1).kind, "restore");
});

test("generic MIDI only accepts eligible CCs and encodes the one-based channel once", () => {
  assert.deepEqual(parseControlChange([0xbf, 119, 0]), { channel: 16, cc: 119, value: 0 });
  for (const bytes of [[0x90, 1, 1], [0xb1, 120, 40], [0xb1, 1], [0xf8]]) {
    assert.equal(parseControlChange(bytes), null);
  }
  const writes = [];
  const adapter = createCCAdapter((address, bytes) => writes.push({ address, bytes }));
  const address = assignment(0, { channel: 16 });
  adapter.write(address, 0, {});
  assert.deepEqual(writes[0].bytes, [0xbf, 20, 0]);
});

function host({ connected = () => true, send } = {}) {
  let now = 0;
  const writes = [];
  const reports = [];
  const invalidations = [];
  const playback = new ParameterPlayback({
    now: () => now, available: connected, report: (message) => reports.push(message),
    invalidate: (page) => invalidations.push(page),
    send: send || ((out, bytes) => writes.push({ out, bytes, now }))
  });
  playback.owner = true;
  return { playback, writes, reports, invalidations, time: (value) => { now = value; } };
}

function routedState() {
  const state = new SGridState();
  state.setMidiConfig(1, { outId: "synth", channel: 1 });
  return state;
}

function checkStep(state, playback, tick) {
  const { parameterVisits, midiEvents } = state.tick(false, null, tick);
  parameterVisits.forEach((event) => playback.visit(event));
  return { parameterVisits, midiEvents };
}

test("the server visits all four assigned lanes on a lock-only pattern regardless of note output", () => {
  const state = routedState();
  const { playback, writes, time } = host();
  for (let lane = 0; lane < 4; lane++) {
    const entry = assignment(lane, { cc: 23 + lane });
    assert.equal(state.setParameterAssignment(1, lane, entry), null);
    state.setParameterStep(1, 1, lane, 0, lock(lane, true));
    state.setParameterStep(1, 1, lane, 2, lock(50 + lane));
    playback.configure(state.parameterConfig(), { verified: entry.id });
  }
  const { midiEvents, parameterVisits } = checkStep(state, playback, 0);
  assert.equal(midiEvents.length, 0);
  assert.equal(parameterVisits[0].hasNote, false);
  for (let now = 60; now < 120; now += 10) {
    time(now);
    playback.sample(now / 5);
  }
  const interpolatedCCs = new Set(writes.slice(4).map(({ bytes }) => bytes[1]));
  assert.deepEqual(interpolatedCCs, new Set([23, 24, 25, 26]));
  time(120);
  checkStep(state, playback, 6);
  time(240);
  checkStep(state, playback, 12);
  assert.deepEqual(writes.slice(-4).map(({ bytes }) => bytes[2]), [50, 51, 52, 53]);
  playback.reset();
  assert.deepEqual(writes.slice(0, 4).map(({ out, bytes }) => [out, ...bytes]), [
    ["synth", 0xb0, 23, 0], ["synth", 0xb0, 24, 1], ["synth", 0xb0, 25, 2], ["synth", 0xb0, 26, 3]
  ]);
  assert.deepEqual(writes.slice(-4).map(({ bytes }) => bytes[2]), [76, 76, 76, 76]);
});

test("all four launcher lanes send on the same step to their own destinations", () => {
  const state = routedState();
  const { playback, writes } = host();
  const pages = Array.from({ length: 4 }, (_, lane) => LAUNCHER_PARAMETER_PAGE + lane);
  for (const [lane, page] of pages.entries()) {
    const entry = assignment(lane, { cc: 23 });
    const route = { outId: `output-${lane % 2}`, channel: lane + 1 };
    assert.equal(state.setParameterAssignment(page, 0, entry, route), null);
    state.setParameterStep(page, 1, 0, 0, lock(90 + lane));
    playback.configure(state.parameterConfig(), { verified: entry.id });
  }
  assert.match(state.setParameterAssignment(1, 0, assignment(10, { cc: 23 }),
    { outId: "output-0", channel: 1 }), /launcher lane/);
  assert.match(state.setParameterAssignment(pages[1], 0, assignment(10, { cc: 23 }),
    { outId: "output-0", channel: 1 }), /already assigned/);

  const first = checkStep(state, playback, 0).parameterVisits;
  assert.deepEqual(first.map(({ page, step, tick, hasNote }) => [page, step, tick, hasNote]),
    pages.map((page) => [page, 0, 0, false]));
  assert.deepEqual(writes.map(({ out, bytes }) => [out, ...bytes]), [
    ["output-0", 0xb0, 23, 90], ["output-1", 0xb1, 23, 91],
    ["output-0", 0xb2, 23, 92], ["output-1", 0xb3, 23, 93]
  ]);
  state.patternControlMode = true;
  state.setPattern(2);
  for (let step = 1; step <= 16; step++) {
    const { parameterVisits } = checkStep(state, playback, step * 6);
    assert.equal(parameterVisits[0].step, step % 16);
  }
  assert.equal(writes.length, 4);
  playback.reset();
  assert.deepEqual(writes.slice(4).map(({ bytes }) => bytes[2]), [76, 76, 76, 76]);
});

test("launcher assignments and slides round-trip independently from track patterns", () => {
  const state = new SGridState();
  const page = LAUNCHER_PARAMETER_PAGE;
  const route = { outId: "synth", channel: 9 };
  assert.equal(state.setParameterAssignment(page, 0, assignment(0), route), null);
  assert.equal(state.setParameterDevice(page + 1, "live", 0, { index: 2, name: "Return" }), null);
  assert.equal(state.setParameterAssignment(page + 1, 0, {
    id: "live", native: { device: 1, deviceName: "Delay", parameter: 2, parameterName: "Feedback" }
  }), null);
  state.setParameterStep(page, 1, 0, 15, lock(12, true));
  state.setParameterStep(page, 1, 1, 0, lock(13));
  state.setParameterStep(page, 1, 0, 16, lock(14));

  const saved = state.snapshot();
  const reopened = new SGridState();
  assert.equal(reopened.loadSnapshot(saved), true);
  const { tracks } = reopened.parameterConfig();
  assert.deepEqual(tracks[page].route, route);
  assert.deepEqual(tracks[page].steps[1], [{ 15: lock(12, true) }]);
  assert.equal(tracks[page + 1].lanes[0].liveTrack.name, "Return");
  assert.equal(reopened.pages.length, 9);
  const { launcherParameters: _launcherParameters, ...oldSet } = saved;
  assert.equal(reopened.loadSnapshot(oldSet), true);
  assert.deepEqual(reopened.parameterConfig().tracks[page].lanes, [null]);
});

test("a MIDI CC lock holds at rests and restores once on the track’s next unlocked note", () => {
  const state = routedState();
  const { playback, writes } = host();
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99));
  state.toggleStep(2, 6, 0);
  state.toggleStep(3, 6, 0);
  playback.configure(state.parameterConfig(), { verified: lane.id });
  const visits = [0, 6, 12, 18].map((tick) => checkStep(state, playback, tick).parameterVisits[0]);
  assert.deepEqual(visits.map(({ hasNote }) => hasNote), [false, false, true, true]);
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [99, 76]);
});

test("a held note in a chain leaves the lock active until the next trigger", () => {
  const state = routedState();
  const { playback, writes } = host();
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99));
  for (const step of [0, 1, 3]) state.toggleStep(step, 6, 0);
  state.getPattern().steps[0].chain = true;
  playback.configure(state.parameterConfig(), { verified: lane.id });
  const visits = [0, 6, 12, 18].map((tick) => checkStep(state, playback, tick).parameterVisits[0]);
  assert.deepEqual(visits.map(({ hasNote }) => hasNote), [true, false, false, true]);
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [99, 76]);
});

test("saving a MIDI default during playback preserves the lock until the next unlocked trigger", () => {
  const state = routedState();
  const { playback, writes } = host();
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99));
  state.toggleStep(2, 6, 0);
  state.toggleStep(3, 6, 0);
  playback.configure(state.parameterConfig(), { verified: lane.id });
  checkStep(state, playback, 0);
  state.setParameterAssignment(1, 0, { ...lane, baseline: { ...lane.baseline, value: 45 } });
  playback.configure(state.parameterConfig(), { verified: lane.id });
  checkStep(state, playback, 6);
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [99]);
  checkStep(state, playback, 12);
  checkStep(state, playback, 18);
  playback.reset();
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [99, 45]);
});

test("saved baselines require confirmation for restoration and external feedback invalidates dedup", () => {
  const state = routedState();
  const { playback, writes, time } = host();
  const lane = assignment(0, { inputId: "feedback", inputChannel: 1, inputCC: 20, echo: true });
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99));
  state.setParameterStep(1, 1, 0, 1, lock(99));
  state.setParameterStep(1, 1, 0, 2, lock(99));
  playback.configure(state.parameterConfig());
  const step = checkStep(state, playback, 0).parameterVisits[0];
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [99]);
  assert.equal(playback.status(1, 0).defaultConfirmed, false);
  playback.configure(state.parameterConfig(), { verified: lane.id });
  assert.equal(playback.status(1, 0).defaultConfirmed, true);
  playback.visit(step);
  assert.equal(playback.receive("feedback", [0xb0, 20, 99]), null);
  assert.ok(playback.receive("other", [0xb0, 20, 99]));
  checkStep(state, playback, 6);
  assert.equal(writes.length, 1);
  time(40);
  playback.receive("feedback", [0xb0, 20, 99]);
  playback.visit(step);
  assert.equal(writes.length, 1);
  playback.receive("feedback", [0xb0, 20, 27]);
  checkStep(state, playback, 12);
  assert.equal(playback.status(1, 0).observed.value, 27);
  playback.reset();
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [99, 99, 76]);
});

test("explicit MIDI locks play without a default and unlocked notes and Stop leave the last value held", () => {
  const state = routedState();
  const { playback, writes } = host();
  const lane = assignment(0, { baseline: null });
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(0));
  Object.assign(state.pages[1].patterns[1].steps[1], { on: true, degree: 2 });
  playback.configure(state.parameterConfig());
  assert.equal(playback.status(1, 0).valid, true);
  checkStep(state, playback, 0);
  checkStep(state, playback, 6);
  playback.reset();
  assert.deepEqual(writes.map(({ bytes }) => bytes), [[0xb0, 20, 0]]);
});

test("an explicit assignment can resume MIDI writes after a program change without supplying a default", () => {
  const state = routedState();
  const { playback, writes } = host();
  const lane = assignment(0, { baseline: null, inputId: "feedback" });
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(50));
  const config = state.parameterConfig();
  playback.configure(config);
  const step = checkStep(state, playback, 0).parameterVisits[0];
  playback.receive("feedback", [0xc0, 2]);
  playback.configure(config);
  playback.visit(step);
  assert.equal(playback.status(1, 0).suspended, true);
  assert.equal(writes.length, 1);
  playback.configure(config, { verified: lane.id });
  playback.visit(step);
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [50, 50]);
});

test("disconnect and program change fence pending slides and require an explicit new validation", () => {
  let attached = true;
  const { playback, writes, reports } = host({ connected: () => attached });
  const state = routedState();
  const lane = assignment(0, { inputId: "synth in" });
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99, true));
  state.setParameterStep(1, 1, 0, 4, lock(32));
  playback.configure(state.parameterConfig(), { verified: lane.id });
  const step = checkStep(state, playback, 0).parameterVisits[0];
  attached = false;
  playback.refreshPorts();
  playback.reset();
  assert.match(reports[0], /restoration is unresolved/);
  assert.equal(reports.length, 1);
  attached = true;
  playback.refreshPorts();
  playback.configure(state.parameterConfig());
  playback.visit(step);
  assert.equal(writes.length, 1);
  playback.configure(state.parameterConfig(), { verified: lane.id });
  playback.visit(step);
  playback.receive("synth in", [0xb0, 20, 19]);
  assert.equal(playback.status(1, 0).observed.value, 19);
  assert.deepEqual(playback.receive("synth in", [0xc0, 2]), {
    inputId: "synth in", channel: 1, contextChanged: true
  });
  assert.equal(playback.status(1, 0).observed, null);
  playback.reset();
  assert.equal(writes.length, 2);
});

test("assignment conflicts are rejected and saved data retains lock-only patterns and zero", () => {
  const state = routedState();
  const lane = assignment(0, { baseline: { value: 0, source: "manual", at: 1 } });
  assert.equal(state.setParameterAssignment(1, 0, lane), null);
  state.setMidiConfig(2, { outId: "synth", channel: 1 });
  assert.match(state.setParameterAssignment(2, 0, { ...lane, id: "duplicate" }), /already assigned/);
  state.setSequencerType(2, "cc");
  state.setCCNumber(2, 21);
  assert.match(state.setParameterAssignment(1, 1, assignment(1)), /existing CC sequencer/);
  state.setParameterStep(1, 1, 0, 3, lock(0, true));
  state.setParameterStep(1, 1, 2, 3, { slide: true });
  assert.equal(state.deviceHasData(1), true);
  const exported = JSON.parse(JSON.stringify(state.snapshot()));
  const loaded = routedState();
  loaded.loadSnapshot(exported);
  assert.deepEqual(loaded.pages[1].parameterLanes[0].baseline, lane.baseline);
  const pat = loaded.pages[1].patterns[1];
  assert.deepEqual(pat.parameterSteps[0][3], lock(0, true));
  assert.deepEqual(pat.parameterSteps[2][3], lock(null, true));
  loaded.clearStep(pat, 3);
  assert.deepEqual(pat.parameterSteps[0][3], lock(0, true));
  loaded.shiftPattern(1, 1, { dx: 1 });
  assert.deepEqual(pat.parameterSteps[0][4], lock(0, true));
  const copied = loaded.barSnapshot(1, 1, 0);
  loaded.applyBarSnapshot(1, 2, 0, copied);
  assert.deepEqual(loaded.pages[1].patterns[2].parameterSteps[0][4], lock(0, true));
  loaded.clearBar(1, 2, 0);
  assert.equal(loaded.patternHasData(1, 2), false);
  loaded.loadSnapshot({ pages: [null, { patterns: [] }] });
  assert.equal(loaded.pages[1].parameterLanes[0], null);
});

test("intermediates share a port budget while notes, endpoints and restoration retain their existing paths", () => {
  const state = routedState();
  const { playback, time, writes } = host();
  for (let page = 1; page <= 8; page++) {
    state.setMidiConfig(page, { outId: "synth", channel: page });
    for (let lane = 0; lane < 4; lane++) {
      const entry = assignment((page - 1) * 4 + lane, { channel: page, cc: 20 + lane });
      assert.equal(state.setParameterAssignment(page, lane, entry), null);
      state.setParameterStep(page, 1, lane, 0, lock(0, true));
      state.setParameterStep(page, 1, lane, 15, lock(127));
      playback.configure(state.parameterConfig(), { verified: entry.id });
    }
  }
  checkStep(state, playback, 0);
  for (let now = 10; now < 1000; now += 10) {
    time(now);
    playback.sample(now / 4);
  }
  const intermediates = writes.slice(32);
  assert.ok(intermediates.length >= 120 && intermediates.length <= 125);
  for (let window = 0; window < 1000; window += 100) {
    assert.ok(intermediates.some(({ now }) => now >= window && now < window + 100));
  }
  time(1000);
  for (let step = 1; step <= 15; step++) checkStep(state, playback, step * 6);
  assert.deepEqual(writes.slice(-32).map(({ bytes }) => bytes[2]), Array(32).fill(127));
  playback.reset();
  assert.deepEqual(writes.slice(-32).map(({ bytes }) => bytes[2]), Array(32).fill(76));
});

test("the scheduler commits locks and notes with the same future deadline", () => {
  let now = 0;
  const executed = [];
  const scheduler = new AudioEventScheduler(() => now);
  scheduler.setTickTimeResolver((tick, clock) => clock.at + tick);
  scheduler.start(({ type }, at) => executed.push([type, at]));
  try {
    scheduler.enqueue([{ type: "parameter_step", tick: 0, page: 1 }, { type: "note_on", tick: 0 }], { at: 0.1 });
    scheduler.tick();
    assert.deepEqual(executed, []);
    scheduler.removeParameterSteps(1);
    now = 0.085;
    scheduler.tick();
    assert.deepEqual(executed, [["note_on", 0.1]]);
    scheduler.enqueue([
      { type: "note_off", tick: 0, offsetMs: 2 },
      { type: "parameter_step", tick: 0, page: 1 },
      { type: "note_on", tick: 0 }
    ], { at: 0.2 });
    now = 0.185;
    scheduler.tick();
    assert.deepEqual(executed.slice(1), [["parameter_step", 0.2], ["note_on", 0.2], ["note_off", 0.202]]);
  } finally {
    scheduler.stop();
  }
});

test("locks follow the first microtimed chord note and an early step is visited once", () => {
  const state = routedState();
  const pattern = state.pages[1].patterns[1];
  state.setSequencerType(1, "poly");
  state.setParameterAssignment(1, 0, assignment(0));
  state.setParameterStep(1, 1, 0, 0, lock(30));
  state.setParameterStep(1, 1, 0, 1, lock(60));
  Object.assign(pattern.steps[0], { on: true, notes: [0, 1], noteMicros: { 0: 4, 1: 8 } });
  Object.assign(pattern.steps[1], { on: true, notes: [2, 3], noteMicros: { 2: -4, 3: 6 } });

  const first = state.tick(false, null, 0);
  assert.deepEqual(first.parameterVisits.map(({ step, baseTick, tick }) => [step, baseTick, tick]), [[0, 0, 4], [1, 24, 20]]);
  assert.deepEqual(first.midiEvents.map(({ triggerTick, tick }) => [triggerTick, tick]), [[0, 4], [0, 8], [24, 20]]);
  const next = state.tick(false, null, 6);
  assert.equal(next.parameterVisits.some(({ step }) => step === 1), false);
  assert.deepEqual(next.midiEvents.map(({ tick }) => tick), [30]);
});

test("launcher locks follow early and late notes on the matching output and channel", () => {
  const state = routedState();
  const launcher = LAUNCHER_PARAMETER_PAGE;
  state.setParameterAssignment(launcher, 0, assignment(0), { outId: "synth", channel: 1 });
  state.setParameterAssignment(launcher + 1, 0, assignment(1), { outId: "synth", channel: 2 });
  for (const page of [launcher, launcher + 1]) {
    state.setParameterStep(page, 1, 0, 0, lock(20));
    state.setParameterStep(page, 1, 0, 1, lock(80));
  }
  const pattern = state.pages[1].patterns[1];
  Object.assign(pattern.steps[0], { on: true, degree: 0, micro: 5 });
  Object.assign(pattern.steps[1], { on: true, degree: 1, micro: -6 });
  const first = state.tick(false, null, 0);
  assert.deepEqual(first.parameterVisits.map(({ page, step, tick, baseTick, pairedPage }) => [page, step, tick, baseTick, pairedPage]), [
    [launcher, 0, 5, 0, 1], [launcher + 1, 0, 0, 0, undefined], [launcher, 1, 18, 24, 1]
  ]);
  assert.deepEqual(first.midiEvents.map(({ triggerTick, tick }) => [triggerTick, tick]), [[0, 5], [24, 18]]);
  assert.deepEqual(state.tick(false, null, 6).parameterVisits.map(({ page, tick }) => [page, tick]), [[launcher + 1, 24]]);
});

test("pattern fences discard future attacks and locks but keep releases for submitted notes", () => {
  const scheduler = new AudioEventScheduler(() => 0);
  scheduler.enqueue([
    { type: "note_on", page: 1, tick: 23, offsetMs: 8 },
    { type: "note_off", page: 1, tick: 24, timing: { onTime: 50 } },
    { type: "note_off", page: 1, tick: 24, timing: {} },
    { type: "parameter_step", page: LAUNCHER_PARAMETER_PAGE, pairedPage: 1, tick: 24 },
    { type: "parameter_step", page: 1, tick: 22 },
    { type: "note_on", page: 2, tick: 24 }
  ], { tickMs: 5 });
  assert.equal(scheduler.cancelTracks([1], 24), 3);
  assert.deepEqual(scheduler.queue.map(({ type, page, tick }) => [type, page, tick]), [
    ["note_off", 1, 24], ["parameter_step", 1, 22], ["note_on", 2, 24]
  ]);
  scheduler.clear();
  assert.equal(scheduler.queue.length, 0);
});

test("the lock trace stays bounded and reports dropped records after backpressure", () => {
  const received = [];
  let blocked = true;
  const trace = new LockTrace((records, dropped) => {
    if (blocked) return false;
    received.push({ records, dropped });
  }, { limit: 1, now: () => 10 });
  trace.record("first", {});
  trace.record("full", {});
  trace.flush();
  blocked = false;
  trace.record("recovered", { occurrenceId: "1/1/0" });
  trace.flush();
  assert.deepEqual(received, [{ records: [{ stage: "recovered", atMs: 10, occurrenceId: "1/1/0" }], dropped: 2 }]);
});

test("a changed tempo changes wall time without changing the slide's musical value", () => {
  const state = routedState();
  const { playback, writes, time } = host();
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setPatternLength(1, 1, 3);
  state.setPatternTimeScale(1, 1, 2);
  state.setSwing(75);
  state.setParameterStep(1, 1, 0, 2, lock(20, true));
  state.setParameterStep(1, 1, 0, 1, lock(100));
  playback.configure(state.parameterConfig(), { verified: lane.id });
  const visits = [];
  for (let step = 0; step <= 4; step++) {
    visits.push(...state.tick(false, null, step * 6).parameterVisits);
  }
  assert.deepEqual(visits.map(({ step, tick }) => [step, tick]), [[0, 0], [1, 58], [2, 96]]);
  playback.visit(visits[2]);
  const midpoint = 96 + (96 + 10) / 2;
  time(90);
  playback.sample(midpoint);
  state.setTempo(75);
  time(150);
  playback.sample(midpoint);
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [20, 60]);
  // The first intermediate remains current until the actual destination visit.
  playback.sample(96 + 106);
  assert.equal(writes.at(-1).bytes[2], 60);
});

test("a queued G2 slide cannot suppress a boundary or default with the same value", () => {
  const { engine, writes } = core();
  engine.register("lane", { adapter: "g2" }, 76);
  engine.write("lane", 32, "intermediate");
  engine.write("lane", 32, "boundary");
  engine.write("lane", 76, "intermediate");
  engine.write("lane", 76, "default");
  assert.deepEqual(writes.map(({ kind }) => kind), ["intermediate", "boundary", "intermediate", "default"]);
});

test("a failed transmission is never recorded as sent and does not retry automatically", () => {
  const state = routedState();
  let attempts = 0;
  const { playback, reports } = host({ send: () => { attempts++; throw Error("MIDI unavailable"); } });
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99));
  playback.configure(state.parameterConfig(), { verified: lane.id });
  checkStep(state, playback, 0);
  checkStep(state, playback, 6);
  assert.equal(attempts, 1);
  assert.equal(playback.status(1, 0).lastSent, null);
  assert.equal(playback.status(1, 0).valid, false);
  assert.match(reports[0], /transmission failed/);
});

test("deleting a lock cancels its slide and adding a new lock starts without slide", () => {
  const state = routedState();
  const { playback, writes, time } = host();
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99, true));
  state.setParameterStep(1, 1, 0, 4, lock(32));
  playback.configure(structuredClone(state.parameterConfig()), { verified: lane.id });
  checkStep(state, playback, 0);
  time(120);
  playback.sample(24);
  assert.equal(writes.length, 2);

  state.setParameterStep(1, 1, 0, 0, { lock: null });
  const steps = state.pages[1].patterns[1].parameterSteps[0];
  assert.equal(steps[0], undefined);
  playback.configure(structuredClone(state.parameterConfig()));
  time(240);
  playback.sample(48);
  assert.equal(writes.length, 2);

  state.setParameterStep(1, 1, 0, 0, { lock: 22 });
  assert.deepEqual(steps[0], lock(22));
});

test("pattern switches and reassignment restore the old target before the next lock", () => {
  const state = routedState();
  const { playback, writes } = host();
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(99, true));
  state.setParameterStep(1, 1, 0, 4, lock(32));
  state.setParameterStep(1, 2, 0, 0, lock(55));
  playback.configure(structuredClone(state.parameterConfig()), { verified: lane.id });
  checkStep(state, playback, 0);
  state.pages[1].active_pattern = 2;
  playback.configure(structuredClone(state.parameterConfig()));
  playback.sample(72);
  playback.visit({ page: 1, pattern: 2, step: 0, length: 16, tick: 96, baseTick: 96, stepTicks: 24, swingTicks: 0 });
  state.setMidiConfig(1, { outId: "other", channel: 4 });
  playback.configure(structuredClone(state.parameterConfig()));
  const replacement = { ...lane, baseline: { value: 60, source: "manual", at: 2 } };
  state.setParameterAssignment(1, 0, replacement);
  playback.configure(structuredClone(state.parameterConfig()), { verified: lane.id });
  playback.visit({ page: 1, pattern: 2, step: 0, length: 16, tick: 120, baseTick: 120, stepTicks: 24, swingTicks: 0 });
  assert.deepEqual(writes.map(({ out, bytes }) => [out, bytes[2]]), [
    ["synth", 99], ["synth", 76], ["synth", 55], ["synth", 76], ["other", 55]
  ]);
});

test("saving a confirmed default previews it immediately on the track route", () => {
  const state = routedState();
  state.setMidiConfig(1, { outId: "track-port", channel: 7 });
  const { playback, writes } = host();
  const lane = assignment(0, { outId: "old-override", channel: 3 });
  assert.equal(state.setParameterAssignment(1, 0, { ...lane, baseline: null }), null);
  assert.equal(playback.configure(state.parameterConfig(), { verified: lane.id, preview: true }), false);
  assert.deepEqual(writes, []);

  const baseline = { value: 0, source: "manual", at: 2 };
  assert.equal(state.setParameterAssignment(1, 0, { ...lane, baseline }), null);
  assert.equal(playback.configure(state.parameterConfig(), { verified: lane.id, preview: true }), true);
  assert.equal(playback.configure(state.parameterConfig(), { verified: lane.id, preview: true }), true);
  const unavailable = host({ connected: () => false });
  assert.equal(unavailable.playback.configure(state.parameterConfig(), { verified: lane.id, preview: true }), false);
  assert.deepEqual(unavailable.writes, []);
  assert.deepEqual(writes.map(({ out, bytes }) => [out, ...bytes]), [
    ["track-port", 0xb6, 20, 0], ["track-port", 0xb6, 20, 0]
  ]);
  assert.equal(playback.status(1, 0).lastSent, 0);
  playback.reset();
  assert.equal(writes.length, 2);
});

test("older lane output overrides migrate to the track route and leave the old default stale", () => {
  const state = routedState();
  const snapshot = state.snapshot();
  snapshot.pages[1].parameterLanes = [assignment(0, { outId: "old-override", channel: 9 })];
  state.loadSnapshot(snapshot);
  const lane = state.parameterConfig().tracks[1].lanes[0];
  assert.equal(lane.outId, "synth");
  assert.equal(lane.channel, 1);
  assert.equal(lane.stale, true);
  assert.equal(lane.baseline.value, 76);
  const saved = state.snapshot().pages[1].parameterLanes[0];
  assert.equal("outId" in saved, false);
  assert.equal("channel" in saved, false);
});

test("removing a lock twice leaves it empty, including an explicit zero with a slide", () => {
  const state = routedState();
  const pattern = state.pages[1].patterns[1];
  assert.equal(state.setParameterAssignment(1, 0, assignment(0)), null);
  const remove = { lock: null };
  state.setParameterStep(1, 1, 0, 3, lock(0, true));
  state.setTrig(1, 1, 3, { condition: "first" });
  state.setParameterStep(1, 1, 0, 3, remove);
  assert.equal(pattern.parameterSteps[0][3], undefined);
  assert.equal(pattern.steps[3].trig, undefined);
  state.setParameterStep(1, 1, 0, 3, remove);
  assert.equal(pattern.parameterSteps[0][3], undefined);
});

test("minimizing restores the default and preserves programmed locks without replaying muted steps", () => {
  const state = routedState();
  const lane = assignment(0);
  assert.equal(state.setParameterAssignment(1, 0, lane), null);
  state.setParameterStep(1, 1, 0, 0, lock(10, true));
  state.setParameterStep(1, 1, 0, 4, lock(100));
  Object.assign(state.pages[1].patterns[1].steps[0], { on: true, degree: 2 });
  const { playback, writes, invalidations, time } = host();
  playback.configure(state.parameterConfig(), { verified: lane.id });
  playback.setEnabled(false);
  const { midiEvents, parameterVisits: [first] } = checkStep(state, playback, 0);
  assert.equal(midiEvents.length, 1);
  assert.equal(writes.length, 0);

  playback.setEnabled(true);
  playback.visit(first);
  assert.equal(playback.status(1, 0).automating, true);
  const before = invalidations.length;
  playback.setEnabled(false);
  playback.setEnabled(false);
  playback.sample(48);
  playback.visit(first);
  assert.equal(playback.status(1, 0).automating, false);
  assert.equal(playback.status(1, 0).defaultConfirmed, true);
  assert.equal(invalidations.length, before + 1);
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [10, 76]);

  playback.setEnabled(true);
  time(40);
  playback.sample(48);
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [10, 76]);
  playback.visit({ ...first, step: 4, tick: 96, baseTick: 96 });
  assert.deepEqual(writes.map(({ bytes }) => bytes[2]), [10, 76, 100]);
  assert.deepEqual(state.pages[1].patterns[1].parameterSteps[0][0], lock(10, true));
});

test("minimizing restores each native route to its default while transport continues", () => {
  const writes = [];
  const record = (adapter, value, restore) => (writes.push([adapter, value, restore]), true);
  const playback = new ParameterPlayback({
    send() {}, now: () => 0, available: () => true, invalidate() {}, report: assert.fail,
    sendG1: (_lane, value, { kind }) => record("g1", value, kind === "restore"),
    sendG2: ({ value, restore }) => record("g2", value, restore),
    sendLive: (_lane, value, { kind }) => record("live", value, kind === "restore")
  });
  playback.owner = true;
  const tracks = ["g1", "g2", "live"].map((adapter) => ({
    device: { adapter }, pattern: 1, steps: [null, [{ 0: lock(99) }]],
    lanes: [{
      adapter, id: adapter, slot: 0, liveTrack: { index: 0 },
      native: { area: 0, module: 1, device: 0, parameter: 0, min: 0, max: 127 },
      baseline: { value: 76 }, live: { version: 1 }
    }]
  }));
  playback.configure({ tracks, reserved: [] });
  tracks.forEach((_, page) => playback.visit({ page, pattern: 1, step: 0, length: 16, tick: 0 }));
  playback.setEnabled(false);
  tracks.forEach((_, page) => playback.visit({ page, pattern: 1, step: 0, length: 16, tick: 24 }));
  assert.deepEqual(writes, [
    ["g1", 99, false], ["g2", 99, false], ["live", 99, false],
    ["g1", 76, true], ["g2", 76, true], ["live", 76, true]
  ]);
});

test("a Live slide cannot start from a lock rejected by the write limit", () => {
  const writes = [];
  const engine = new ParameterEngine({
    normalize: ccValue,
    write: (_address, value, { kind }) => (writes.push([kind, value]), value !== 20)
  });
  engine.register("lane", { adapter: "live" }, 76);
  const steps = { 0: lock(20, true), 4: lock(80) };
  visit(engine, steps, 0);
  engine.sample(2);
  assert.deepEqual(writes, [["boundary", 20]]);
  visit(engine, steps, 4);
  assert.deepEqual(writes, [["boundary", 20], ["boundary", 80]]);
});

test("clearing an active step removes its locks and slide flags only when enabled", () => {
  const state = new SGridState();
  const pattern = state.pages[1].patterns[1];
  state.toggleStep(0, 6);
  state.setParameterStep(1, 1, 0, 0, lock(0, true));
  state.toggleStep(0, 6);
  assert.deepEqual(pattern.parameterSteps[0][0], lock(0, true));

  state.clearParameterLocksWhenStepInactive = true;
  state.toggleStep(0, 6);
  state.setParameterStep(1, 1, 1, 0, lock(100));
  state.setParameterStep(1, 1, 1, 1, lock(40));
  state.setTrig(1, 1, 0, { condition: "probability", probability: 50 });
  state.toggleStep(0, 6);
  assert.equal(pattern.parameterSteps[0][0], undefined);
  assert.equal(pattern.parameterSteps[1][0], undefined);
  assert.equal(pattern.steps[0].trig, undefined);
  assert.deepEqual(pattern.parameterSteps[1][1], lock(40));
});

test("clearing locks follows the last poly note and preserves a lock during a pitch move", () => {
  const state = new SGridState();
  const pattern = state.pages[1].patterns[1];
  state.setSequencerType(1, "poly");
  state.clearParameterLocksWhenStepInactive = true;
  state.toggleStep(0, 6);
  state.toggleStep(0, 5);
  state.setParameterStep(1, 1, 0, 0, lock(20));
  state.toggleStep(0, 5);
  assert.deepEqual(pattern.parameterSteps[0][0], lock(20));
  assert.equal(state.moveSteps([{ x: 0, y: 6 }], 0, -1).ok, true);
  assert.deepEqual(pattern.parameterSteps[0][0], lock(20));
  state.toggleStep(0, 5);
  assert.equal(pattern.parameterSteps[0][0], undefined);
});

test("Monome flicker brightens normal locked keys and dims keys near full brightness", () => {
  const state = new SGridState();
  state.setParameterAssignment(1, 0, assignment(0));
  state.toggleStep(0, 6);
  state.toggleStep(1, 6);
  state.setParameterStep(1, 1, 0, 0, lock(0));
  state.setParameterStep(1, 1, 0, 2, lock(10));
  state.setParameterStep(1, 1, 1, 3, lock(100));
  state.toggleStep(4, 6);
  state.setStepAccent(4, 6, true);
  state.setParameterStep(1, 1, 0, 4, lock(20));
  state.toggleStep(5, 6);
  state.setParameterStep(1, 1, 0, 5, lock(30));
  state.ledLevels.playhead = 15;
  state.playheads[1] = 5;
  const frame = state.renderMonomeFrame();
  assert.ok(frame[6 * 16] > 0 && frame[6 * 16] < 15);
  assert.equal(frame[6 * 16 + 4], 14);
  assert.equal(frame[6 * 16 + 5], 15);
  const flicker = frame.slice();
  state.flickerParameterLocks(flicker);
  assert.equal(flicker[6 * 16], 15);
  assert.equal(flicker[6 * 16 + 1], frame[6 * 16 + 1]);
  assert.equal(flicker[6 * 16 + 2], frame[6 * 16 + 2]);
  assert.equal(flicker[6 * 16 + 3], frame[6 * 16 + 3]);
  assert.equal(flicker[6 * 16 + 4], 3);
  assert.equal(flicker[6 * 16 + 5], 3);
});

test("editing an existing lock keeps queued step visits and uses the latest value", () => {
  const state = routedState();
  const { playback, writes, invalidations } = host();
  const lane = assignment(0);
  state.setParameterAssignment(1, 0, lane);
  state.setParameterStep(1, 1, 0, 0, lock(20));
  playback.configure(state.parameterConfig(), { verified: lane.id });
  invalidations.length = 0;
  state.setParameterStep(1, 1, 0, 0, { lock: 90 });
  playback.configure(state.parameterConfig());
  assert.deepEqual(invalidations, []);
  checkStep(state, playback, 0);
  assert.equal(writes.at(-1).bytes[2], 90);
});

test("G2 slide samples reach the USB worker without the generic lane interval", () => {
  let now = 0;
  const writes = [];
  const playback = new ParameterPlayback({
    send() {}, now: () => now, available: () => true, invalidate() {}, report: assert.fail,
    sendG2: ({ value }, _lane, { kind }) => (writes.push([now, value, kind]), true)
  });
  playback.owner = true;
  const lane = {
    adapter: "g2", id: "g2", slot: 0,
    native: { area: 0, module: 1, parameter: 0, min: 0, max: 127 },
    baseline: { value: 76 }, live: { version: 1 }
  };
  playback.configure({ tracks: [{ device: { adapter: "g2" }, pattern: 1,
    steps: [null, [{ 0: lock(0, true), 1: lock(120) }]], lanes: [lane] }], reserved: [] });

  const step = { page: 0, pattern: 1, step: 0, length: 16, tick: 0, baseTick: 0, stepTicks: 24, swingTicks: 0 };
  playback.visit(step);
  now = 5;
  playback.sample(1);
  now = 10;
  playback.sample(2);
  playback.sample(2.01);
  now = 15;
  playback.visit({ ...step, step: 1, tick: 24, baseTick: 24 });
  assert.deepEqual(writes, [[0, 0, "boundary"], [5, 5, "intermediate"], [10, 10, "intermediate"], [15, 120, "boundary"]]);
});

test("parameter locks leave the Monome launcher frame untouched", () => {
  const state = new SGridState();
  state.setParameterAssignment(1, 0, assignment(0));
  state.setParameterStep(1, 1, 0, 3, lock(0));
  state.patternControlMode = true;
  const frame = state.renderPatternControlLED();
  const original = frame.slice();
  state.flickerParameterLocks(frame);
  assert.deepEqual(frame, original);
});

test("CC, G1 and Live use consecutive slide samples within 40 ms", () => {
  let now = 0;
  const writes = [];
  const playback = new ParameterPlayback({
    send: (_port, bytes) => writes.push(["midi", bytes[2], now]),
    sendG1: (_lane, value) => (writes.push(["g1", value, now]), true),
    sendLive: (_lane, value) => (writes.push(["live", value, now]), true),
    g1OutputId: () => "editor",
    now: () => now, available: () => true, invalidate() {}, report: assert.fail
  });
  playback.owner = true;
  const tracks = ["midi", "g1", "live"].map((adapter) => ({
    device: { adapter }, pattern: 1, steps: [null, [{ 0: lock(0, true), 1: lock(120) }]],
    lanes: [adapter === "midi" ? assignment(0) : {
      adapter, id: adapter, slot: 0, liveTrack: { index: 0 },
      native: { area: 0, module: 1, device: 0, parameter: 0, min: 0, max: 127 },
      baseline: { value: 76 }, live: { version: 1 }
    }]
  }));
  playback.configure({ tracks, reserved: [] }, { verified: assignment(0).id });
  tracks.forEach((_, page) => playback.visit({
    page, pattern: 1, step: 0, length: 16, tick: 0, baseTick: 0, stepTicks: 24, swingTicks: 0
  }));
  for (now = 10; now <= 30; now += 10) playback.sample(now / 5);
  for (const adapter of ["midi", "g1", "live"]) {
    assert.deepEqual(writes.filter(([route]) => route === adapter).map(([, value, at]) => [value, at]),
      [[0, 0], [10, 10], [20, 20], [30, 30]]);
  }
});
