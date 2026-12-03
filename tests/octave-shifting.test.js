import assert from "node:assert/strict";
import { setTimeout } from "node:timers/promises";
import { test } from "node:test";
import { SGridState } from "../server/state.js";

test("only the shifted cell responds to octave edits after release", () => {
  const state = new SGridState();
  const layout = { uiMode: true };
  state.playheads[1] = 1;
  const step = state.getPattern().steps[0];
  Object.assign(step, { on: true, degree: 0, accent: true, micro: -3 });

  assert.equal(state.setStepOctave(0, 7, 1, layout)?.octave, 1);
  assert.equal(step.accent, true);
  assert.equal(step.micro, -3);
  assert.deepEqual(state.octaveOverlaySnapshot()[1], []);
  assert.deepEqual(state.octaveOverlaySnapshot(layout)[1], [{ x: 0, y: 0, octave: 1 }]);
  assert.equal(state.renderUIFrame()[7 * 16], 0);
  assert.equal(state.renderLED()[6 * 16], 0);
  assert.ok(state.renderUIFrame()[0] > 0);
  assert.equal(state.getStepInfo(0, 7, layout).on, false);
  assert.equal(state.setStepOctave(0, 7, 1, layout), null);
  assert.equal(state.setStepOctave(0, 0, -1, layout)?.octave, 0);
  assert.deepEqual(state.octaveOverlaySnapshot(layout)[1], []);
  assert.equal(state.getStepInfo(0, 7, layout).on, true);
});

test("the old cell follows normal playhead brightness in both layouts", () => {
  const state = new SGridState();
  Object.assign(state.getPattern().steps[1], { on: true, degree: 0 });
  state.setStepOctave(1, 7, 1, { uiMode: true });

  for (const playheadLevel of [15, 1]) {
    state.ledLevels.playhead = playheadLevel;
    state.playheads[1] = 1;
    assert.equal(state.renderUIFrame()[7 * 16 + 1], playheadLevel);
    assert.equal(state.renderLED()[6 * 16 + 1], playheadLevel);

    state.playheads[1] = 2;
    assert.equal(state.renderUIFrame()[7 * 16 + 1], 0);
    assert.equal(state.renderLED()[6 * 16 + 1], 0);
  }
});

test("a poly octave edit follows the scrolled row and changes only the target note", () => {
  const state = new SGridState();
  state.setSequencerType(1, "poly");
  assert.equal(state.setNoteViewOffset(1, 2), true);
  const step = state.getPattern().steps[0];
  Object.assign(step, { on: true, notes: [1, 4], noteOctaves: { 1: 1, 4: 0 }, accented: [1] });

  assert.equal(state.setStepOctave(0, 0, -1)?.octave, 0);
  assert.deepEqual(step.noteOctaves, { 1: 0, 4: 0 });
  assert.deepEqual(step.notes, [1, 4]);
  assert.deepEqual(step.accented, [1]);
  const reloaded = new SGridState();
  reloaded.loadSnapshot(state.snapshot());
  assert.equal(reloaded.getStepInfo(0, 0).on, false);
  assert.equal(reloaded.setStepOctave(0, 0, 1), null);
  reloaded.setNoteViewOffset(1, 1);
  const shiftedRow = reloaded.rowForNote(1, 0);
  assert.equal(reloaded.getStepInfo(0, shiftedRow).on, true);
  assert.equal(reloaded.setStepOctave(0, shiftedRow, 1)?.octave, 1);
  reloaded.setNoteViewOffset(1, 2);
  assert.equal(reloaded.getStepInfo(0, 0).on, true);
});

test("notes entered directly into another octave have no octave-shift indication", () => {
  const state = new SGridState();
  const layout = { uiMode: true };
  state.handleGridKey(2, 0, 1, layout);
  state.handleGridKey(2, 0, 0, layout);
  const step = state.getPattern().steps[2];
  assert.equal(step.octave, 1);
  assert.equal(state.hasOctaveShifts(), false);
  assert.deepEqual(state.octaveOverlaySnapshot(layout)[1], []);

  assert.equal(state.setStepOctave(2, 0, -1, layout)?.octave, 0);
  state.handleGridKey(3, 0, 1, layout);
  state.handleGridKey(3, 0, 0, layout);
  assert.equal(state.getPattern().steps[3].octave, 1);
  assert.equal(state.hasOctaveShifts(), true);
  assert.deepEqual(state.octaveOverlaySnapshot(layout)[1], [{ x: 2, y: 7, octave: -1 }]);
});

test("a shifted note plays once and can be deleted from its active cell", () => {
  const state = new SGridState();
  Object.assign(state.getPattern().steps[0], { on: true, degree: 0 });
  state.setStepOctave(0, 7, 1, { uiMode: true });
  const { midiEvents } = state.tick(false, state.stepDurationMs(1), 0);
  assert.deepEqual(midiEvents.filter((event) => event.type === "midi_note").map((event) => event.pitch), [60]);
  state.handleGridKey(0, 0, 1, { uiMode: true });
  state.handleGridKey(0, 0, 0, { uiMode: true });
  assert.equal(state.getPattern().steps[0].on, false);
});

test("Monome octave buttons can shift the same held note more than once", async () => {
  const state = new SGridState();
  state.playheads[1] = 1;
  const step = state.getPattern().steps[0];
  Object.assign(step, { on: true, degree: 4 });
  state.handleGridKey(0, 2, 1);
  await setTimeout(175);

  assert.equal(state.handleGridKey(15, 3, 1)?.octave, 1);
  state.handleGridKey(15, 3, 0);
  assert.equal(state.handleGridKey(15, 2, 1)?.octave, 2);
  state.handleGridKey(15, 2, 0);
  state.handleGridKey(0, 2, 0);
  assert.equal(state.renderLED()[2 * 16], 0);
  assert.equal(state.editHeldNote("octave_down"), null);
  assert.equal(state.setStepOctave(0, 2, -1), null);

  state.setNoteViewOffset(1, 14);
  state.handleGridKey(0, 2, 1);
  await setTimeout(175);
  assert.equal(state.getHeldNoteEdit()?.options.sourceOctave, 2);
  assert.equal(state.handleGridKey(15, 3, 1)?.octave, 1);
  state.handleGridKey(15, 3, 0);
  state.handleGridKey(0, 2, 0);

  assert.equal(step.on, true);
  assert.equal(step.octave, 1);
  assert.equal(step.accent, false);
});
