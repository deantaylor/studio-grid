import assert from "node:assert/strict";
import test from "node:test";
import { trigKeyLabel } from "../public/trig-ui.js";
import { ParameterEngine } from "../public/parameter-engine.js";
import { LAUNCHER_PARAMETER_PAGE } from "../public/parameter-midi.js";
import { SGridState } from "../server/state.js";
import { evaluateTrig, normalizeTrig, previewTrigIndicator } from "../server/trig-conditions.js";

const context = { iteration: 1, pre: false, nei: false, fill: false, last: false };
const passes = (rule, overrides) => evaluateTrig(normalizeTrig(rule), { ...context, ...overrides }).passed;
const noteEvents = (result) => result.midiEvents.filter(({ type }) => type === "midi_note");
const getPattern = (state, page = 1, pattern = 1) => state.pages[page].patterns[pattern];
const play = (state, count) => Array.from({ length: count }, () => state.tick());

function note(state, page, position, rule, pattern = 1, settings = {}) {
  const step = getPattern(state, page, pattern).steps[position];
  Object.assign(step, { on: true }, settings);
  if (rule) assert.ok(state.setTrig(page, pattern, position, rule));
  return step;
}

test("all A:B combinations and their inverses repeat across cycle boundaries", () => {
  for (let b = 1; b <= 8; b++) {
    for (let a = 1; a <= b; a++) {
      for (let iteration = 1; iteration <= b * 3 + 1; iteration++) {
        const expected = (iteration - 1) % b === a - 1;
        assert.equal(passes({ condition: "cycle", a, b }, { iteration }), expected);
        assert.equal(passes({ condition: "not_cycle", a, b }, { iteration }), !expected);
      }
    }
  }
});

test("NONE, reference conditions, first, last and Fill evaluate both sides", () => {
  assert.ok(passes({ condition: "none" }));
  for (const [condition, property, yes, no] of [
    ["pre", "pre", true, false], ["nei", "nei", true, false], ["first", "iteration", 1, 2],
    ["last", "last", true, false]
  ]) {
    assert.ok(passes({ condition }, { [property]: yes }));
    assert.ok(!passes({ condition }, { [property]: no }));
    assert.ok(!passes({ condition: `not_${condition}` }, { [property]: yes }));
    assert.ok(passes({ condition: `not_${condition}` }, { [property]: no }));
  }
  assert.ok(passes({ condition: "fill" }, { fill: true }));
  assert.ok(!passes({ condition: "fill" }, { fill: false }));
  assert.ok(!passes({ condition: "not_fill" }, { fill: true }));
  assert.ok(passes({ condition: "not_fill" }, { fill: false }));
});

test("PROB rolls on each encounter and respects the 0%, 50%, and 100% boundaries", (t) => {
  const draws = [0.2, 0.8, 0.5];
  const random = t.mock.method(Math, "random", () => draws.shift());
  const rule = { condition: "probability", probability: 50 };
  assert.ok(passes(rule));
  assert.ok(!passes(rule));
  assert.ok(!passes(rule), "exactly 50 fails a 50% roll");
  assert.ok(!passes({ condition: "probability", probability: 0 }));
  assert.equal(evaluateTrig(normalizeTrig({ condition: "probability", probability: 100 }), context).reference, true);
  assert.equal(random.mock.callCount(), 3);
});

test("only the chosen rule executes and old combined rules migrate to one selection", (t) => {
  const random = t.mock.method(Math, "random", () => 0.1);
  assert.ok(passes({ condition: "cycle", a: 2, b: 3, probability: 0, fill: "fill" }, { iteration: 2 }));
  assert.ok(passes({ condition: "fill", probability: 0 }, { fill: true }));
  assert.equal(random.mock.callCount(), 0);
  assert.deepEqual(normalizeTrig({ condition: "none", fill: "fill", probability: 10 }), {
    condition: "probability", probability: 10
  });
  assert.deepEqual(normalizeTrig({ condition: "none", fill: "not_fill", probability: null }), { condition: "not_fill" });
  assert.equal(normalizeTrig({ condition: "none", probability: 0 }), undefined);
});

test("track iterations advance with their own length and scale, including one-step tracks", () => {
  const state = new SGridState();
  state.setPatternLength(1, 1, 1);
  state.setPatternLength(2, 1, 3);
  state.setPatternTimeScale(2, 1, 2);
  note(state, 1, 0, { condition: "cycle", a: 2, b: 3 });
  note(state, 2, 0, { condition: "not_first" });
  const result = play(state, 14).map((tick) => noteEvents(tick).map(({ page }) => page));
  assert.deepEqual(result, [[], [1], [], [], [1], [], [2], [1], [], [], [1], [], [2], [1]]);
  state.resetTickCounters();
  assert.deepEqual(noteEvents(state.tick()), []);
  assert.deepEqual(noteEvents(state.tick()).map(({ page }) => page), [1]);
});

test("PRE preserves successes and failures through repeated probes; NEI reads stored results in track order", () => {
  const state = new SGridState();
  for (const [i, rule] of [
    { condition: "first" }, { condition: "not_pre" }, { condition: "pre" },
    null, { condition: "probability", probability: 0 }, { condition: "not_pre" }, { condition: "pre" }
  ].entries()) note(state, 1, i, rule);
  for (let i = 0; i < 7; i++) note(state, 2, i, { condition: i === 6 ? "not_nei" : "nei" });
  note(state, 3, 0, { condition: "nei" });
  const result = play(state, 7).map((tick) => noteEvents(tick).map(({ page }) => page));
  assert.deepEqual(result, [[1, 2, 3], [2], [1, 2], [1, 2], [], [1], [2]]);
  state.resetTickCounters();
  note(state, 1, 0, { condition: "not_pre" });
  assert.deepEqual(noteEvents(state.tick()).map(({ page }) => page), [1]);
});

test("LST follows the scheduled bar boundary for shorter and longer tracks; activation resets reference and iteration", () => {
  const state = new SGridState();
  state.setPatternLength(1, 1, 3);
  state.setPatternLength(2, 1, 24);
  for (const pos of [0, 1, 2]) note(state, 1, pos, { condition: pos === 1 ? "not_last" : "last" });
  note(state, 2, 0, { condition: "not_last" });
  note(state, 2, 7, { condition: "last" });
  note(state, 1, 0, { condition: "not_pre" }, 2);
  note(state, 1, 1, { condition: "first" }, 2);

  assert.deepEqual(noteEvents(state.tick()).map(({ page }) => page), [2]);
  state.setPattern(2, 1);
  state.setPattern(2, 2);
  const hits = play(state, 17).map((tick) => noteEvents(tick).map(({ page }) => page));
  const indices = (page) => hits.flatMap((pages, i) => pages.includes(page) ? [i + 1] : []);
  assert.deepEqual(indices(1), [1, 4, 7, 10, 13, 15, 16, 17]);
  assert.deepEqual(indices(2), [7]);
  assert.equal(state.pages[1].active_pattern, 2);
});

test("failed lock-only and note-and-lock trigs send no visits, while an accepted lock-only trig updates NEI", () => {
  const state = new SGridState();
  state.pages[1].parameterLanes[0] = { id: "lock" };
  state.setParameterStep(1, 1, 0, 0, { lock: 10 });
  state.setParameterStep(1, 1, 0, 1, { lock: 20 });
  assert.ok(state.setTrig(1, 1, 0, { condition: "fill" }));
  note(state, 1, 1, { condition: "not_fill" });
  note(state, 2, 0, { condition: "not_nei" });
  note(state, 2, 1, { condition: "nei" });
  const first = state.tick();
  assert.deepEqual(noteEvents(first).map(({ page }) => page), [2]);
  assert.deepEqual(first.parameterVisits, []);
  state.fill = true;
  const second = state.tick();
  assert.deepEqual(noteEvents(second), []);
  assert.deepEqual(second.parameterVisits, []);

  state.resetTickCounters();
  const next = state.tick();
  assert.deepEqual(noteEvents(next), []);
  assert.deepEqual(next.parameterVisits.map(({ page, step, hasNote }) => [page, step, hasNote]), [[1, 0, false]]);
});

test("removing an active note clears its conditions even when a parameter lock stays", () => {
  const state = new SGridState();
  const pat = getPattern(state);
  const rule = { condition: "fill", pitch: { condition: "first", semitones: 12 } };
  state.pages[1].parameterLanes[0] = { id: "lock" };
  state.setParameterStep(1, 1, 0, 0, { lock: 10 });
  state.setParameterStep(1, 1, 0, 1, { lock: 20 });
  assert.ok(state.setTrig(1, 1, 1, { condition: "fill" }));
  note(state, 1, 0, rule);
  for (const pressed of [1, 0]) state.handleGridKey(0, 6, pressed);
  assert.equal(pat.steps[0].on, false);
  assert.equal(pat.steps[0].trig, undefined);
  assert.equal(pat.parameterSteps[0][0].lock, 10);
  assert.deepEqual(pat.steps[1].trig, { condition: "fill" });
  assert.deepEqual(state.tick().parameterVisits.map(({ step, hasNote }) => [step, hasNote]), [[0, false]]);
});

test("removing one note from a chord clears the step conditions and leaves the other notes", () => {
  const state = new SGridState();
  state.pages[1].sequencerType = "poly";
  const step = note(state, 1, 0, { condition: "fill" }, 1, { notes: [0, 2] });
  for (const pressed of [1, 0]) state.handleGridKey(0, 6, pressed);
  assert.equal(step.on, true);
  assert.deepEqual(step.notes, [2]);
  assert.equal(step.trig, undefined);
});

test("pitch conditions offset chords up or down independently without changing the saved sequence", () => {
  const state = new SGridState();
  state.pages[1].sequencerType = "poly";
  state.setPatternLength(1, 1, 2);
  note(state, 1, 0, { pitch: { condition: "first", semitones: 12 } }, 1, { notes: [0, 2] });
  note(state, 1, 1, { condition: "probability", probability: 100, pitch: { condition: "fill", semitones: -5 } }, 1, { notes: [0, 2] });
  const before = state.snapshot();
  const pitches = (tick) => noteEvents(tick).map(({ pitch }) => pitch);
  assert.deepEqual(pitches(state.tick()), [60, 64]);
  assert.deepEqual(pitches(state.tick()), [48, 52]);
  state.fill = true;
  assert.deepEqual(pitches(state.tick()), [48, 52]);
  assert.deepEqual(pitches(state.tick()), [43, 47]);
  assert.deepEqual(state.snapshot(), before);
});

test("a pitch change without its own condition shares the execution result", (t) => {
  const trig = normalizeTrig({ condition: "probability", probability: 50, pitch: { semitones: 12 } });
  const random = t.mock.method(Math, "random", () => 0.25);
  assert.deepEqual(evaluateTrig(trig, context), { passed: true, reference: true, transpose: 12 });
  assert.equal(random.mock.callCount(), 1);
  random.mock.mockImplementation(() => 0.75);
  assert.deepEqual(evaluateTrig(trig, context), { passed: false, reference: false, transpose: 0 });
  assert.equal(random.mock.callCount(), 2);
  assert.equal(previewTrigIndicator(trig, context), false);
});

test("an explicit pitch condition can trigger a note outside its execution condition", () => {
  const state = new SGridState();
  state.setPatternLength(1, 1, 1);
  note(state, 1, 0, { condition: "first", pitch: { condition: "fill", semitones: 12 } });
  assert.deepEqual(noteEvents(state.tick()).map(({ pitch }) => pitch), [48]);
  assert.deepEqual(noteEvents(state.tick()), []);
  state.fill = true;
  assert.deepEqual(noteEvents(state.tick()).map(({ pitch }) => pitch), [60]);
  state.resetTickCounters();
  assert.deepEqual(noteEvents(state.tick()).map(({ pitch }) => pitch), [60]);
});

test("negative microtiming evaluates once and schedules accepted notes and locks before the boundary", (t) => {
  const state = new SGridState();
  state.pages[1].sequencerType = "poly";
  state.pages[1].parameterLanes[0] = { id: "lock" };
  state.setPatternLength(1, 1, 2);
  state.setParameterStep(1, 1, 0, 1, { lock: 20 });
  note(state, 1, 1, { condition: "probability", probability: 50 }, 1, { notes: [0, 2], noteMicros: { 0: -12, 2: 5 } });
  const random = t.mock.method(Math, "random", () => 0.25);
  const [early, boundary] = play(state, 2);
  assert.deepEqual(noteEvents(early).map(({ tick, pitch }) => [tick, pitch]), [[12, 48]]);
  assert.deepEqual(early.parameterVisits.map(({ step, tick }) => [step, tick]), [[0, 0], [1, 12]]);
  assert.deepEqual(noteEvents(boundary).map(({ tick, pitch }) => [tick, pitch]), [[29, 52]]);
  assert.deepEqual(boundary.parameterVisits, []);
  assert.equal(random.mock.callCount(), 1);
  random.mock.mockImplementation(() => 0.75);
  const [skippedEarly, skippedBoundary] = play(state, 2);
  assert.deepEqual(noteEvents(skippedEarly), []);
  assert.deepEqual(noteEvents(skippedBoundary), []);
  assert.deepEqual(skippedBoundary.parameterVisits, []);
  assert.equal(random.mock.callCount(), 2);
});

test("ties, note chains and parameter slides cannot play a skipped trig in advance", () => {
  const state = new SGridState();
  note(state, 1, 0, null, 1, { chain: true });
  note(state, 1, 1, { condition: "probability", probability: 0 }, 1, { chain: true });
  note(state, 1, 2, null);
  const [a, b, c] = play(state, 3).map(noteEvents);
  assert.equal(a[0].durMs, state.gateDurationMs(state.stepDurationMs()));
  assert.deepEqual(b, []);
  assert.equal(c.length, 1);

  const engine = new ParameterEngine({ normalize: Number, write: () => true });
  engine.register("lane", "address", 50);
  engine.visit("lane", {
    step: 0, length: 4, hasNote: true, position: 0, positionAfter: (distance) => distance,
    steps: { 0: { lock: 0, slide: true }, 2: { lock: 100 } },
    trigs: { 2: normalizeTrig({ condition: "first" }) }
  });
  assert.equal(engine.getState("lane").slide, null);
});

test("set history, clipboard, shifts and note moves preserve conditions and load legacy steps", () => {
  const state = new SGridState();
  state.setPatternLength(1, 1, 32);
  const rule = { condition: "not_cycle", a: 2, b: 7, pitch: { condition: "first", semitones: -12 } };
  const expected = normalizeTrig(rule);
  note(state, 1, 0, rule);
  state.setParameterStep(1, 1, 0, 17, { lock: 0 });
  assert.ok(state.setTrig(1, 1, 17, rule));
  state.setParameterStep(LAUNCHER_PARAMETER_PAGE, 1, 0, 0, { lock: 5 });
  assert.ok(state.setTrig(LAUNCHER_PARAMETER_PAGE, 1, 0, rule));
  const before = state.snapshot();
  state.copySteps([{ x: 0, y: 6 }], 1, 0);
  assert.deepEqual(getPattern(state).steps[1].trig, expected);
  state.moveSteps([{ x: 1, y: 6 }], 1, 0);
  assert.deepEqual(getPattern(state).steps[2].trig, expected);
  assert.equal(getPattern(state).steps[1].trig, undefined);
  const after = state.snapshot();
  const reopened = new SGridState();
  assert.ok(reopened.loadSnapshot(JSON.parse(JSON.stringify(before))));
  assert.equal(getPattern(reopened).steps[2].trig, undefined);
  assert.deepEqual(getPattern(reopened).steps[17].trig, expected);
  assert.deepEqual(reopened.parameterConfig().tracks[LAUNCHER_PARAMETER_PAGE].trigs[1][0], expected);
  assert.ok(reopened.loadSnapshot(after));
  assert.deepEqual(getPattern(reopened).steps[2].trig, expected);

  reopened.applyBarSnapshot(1, 1, 0, reopened.barSnapshot(1, 1, 1));
  assert.deepEqual(getPattern(reopened).steps[1].trig, expected);
  assert.equal(getPattern(reopened).parameterSteps[0][1].lock, 0);
  reopened.applyPatternSnapshot(2, 1, reopened.patternSnapshot(1, 1));
  reopened.shiftPattern(2, 1, { dx: 1 });
  assert.deepEqual(getPattern(reopened, 2).steps[2].trig, expected);
  reopened.setParameterStep(2, 1, 0, 2, { lock: null });
  assert.equal(getPattern(reopened, 2).steps[2].trig, undefined);

  const legacy = structuredClone(before);
  delete legacy.pages[1].patterns[1].steps[0].trig;
  assert.ok(reopened.loadSnapshot(legacy));
  assert.equal(getPattern(reopened).steps[0].trig, undefined);
  assert.equal(noteEvents(reopened.tick()).length, 1);
});

test("negative trigs at the same musical time evaluate in track order", () => {
  const state = new SGridState();
  note(state, 1, 1, { condition: "first" }, 1, { micro: -12 });
  note(state, 2, 1, { condition: "nei" }, 1, { micro: -12 });
  assert.deepEqual(noteEvents(state.tick()).map(({ page, tick }) => [page, tick]), [[1, 12], [2, 12]]);
  assert.deepEqual(noteEvents(state.tick()), []);
});

test("grid labels use compact condition text and flag inversions", () => {
  assert.deepEqual(trigKeyLabel({ condition: "fill" }), { text: "FILL", inverted: false });
  assert.deepEqual(trigKeyLabel({ condition: "not_fill" }), { text: "FILL", inverted: true });
  assert.deepEqual(trigKeyLabel({ condition: "probability", probability: 10 }), { text: "10%", inverted: false });
  assert.deepEqual(trigKeyLabel({ condition: "not_cycle", a: 2, b: 2 }), { text: "2:2", inverted: true });
  assert.deepEqual(trigKeyLabel({ condition: "none", pitch: { condition: "not_first" } }), { text: "1ST", inverted: true });
});

test("grid dots preview predictable steps and keep actual outcomes through the playing bar", (t) => {
  const state = new SGridState();
  state.setPatternLength(1, 1, 32);
  state.fill = true;
  note(state, 1, 1, { condition: "probability", probability: 50 });
  note(state, 1, 2, { condition: "fill" });
  note(state, 1, 3, { condition: "none", pitch: { condition: "not_first", semitones: 12 } });
  note(state, 1, 17, { condition: "cycle", a: 2, b: 2 });
  const random = t.mock.method(Math, "random", () => 0.1);

  state.tick();
  assert.deepEqual(state.activeTrigSteps(1, 1, 0), [2]);
  assert.equal(random.mock.callCount(), 0);
  state.tick();
  assert.deepEqual(state.activeTrigSteps(1, 1, 0), [1, 2]);
  state.tick();
  state.fill = false;
  assert.deepEqual(state.activeTrigSteps(1, 1, 0), [1, 2]);
  assert.equal(random.mock.callCount(), 1);
  play(state, 14);
  assert.deepEqual(state.activeTrigSteps(1, 1, 0), []);
  assert.deepEqual(state.activeTrigSteps(1, 1, 1), []);
  play(state, 16);
  assert.deepEqual(state.activeTrigSteps(1, 1, 0), [3]);
  state.resetTickCounters();
  assert.deepEqual(state.activeTrigSteps(1, 1, 0), []);
});
