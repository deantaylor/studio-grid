# Sequencing

## Editing the Grid
- Toggle a step by clicking or pressing a cell.
- Remove an active step by pressing it again.
- Hover over an active step and click ↑ or ↓ to shift its octave (Mono, Poly, and MDTonal).
- After releasing a shifted note, hold its active cell at the new octave to edit it again.
- On a Monome, hold a note to show the octave buttons on the right edge. For a note in the rightmost column, the buttons appear on the left edge. With the control row hidden, you can also use a neighboring cell above or below the held note when that cell is outside the timing strip.
- The microtiming strip appears on the top row. For a note in the top row, the strip appears on the bottom row.
- Drag vertically between grid keys to scroll through note rows. Use ↑ and ↓ for one row or Page Up and Page Down for a full view. Use Shift-drag or right-drag between keys to draw a selection box.
- Right-click active steps for accent/slide options where supported.
- Hold an active note and press the step to the right to set slide.
- In **Conditions**, a pitch change follows the **Execution** condition by default. A separate pitch condition can trigger the transposed note on its own. If both conditions pass, the step plays once at the changed pitch.

## Chain Behavior
- You can create extended note chains across consecutive active notes.
- Removing a note inside a chain removes downstream notes.
- Removing the first note removes the full chain.
- Octave-shifting a chained note stops the chain and truncates following notes.

## Pattern Editing
- Shift + arrow keys nudges current pattern content.
- Copy/paste supports full pattern and current bar.
- Clear supports bar or full pattern.
- Follow mode pins bar view to playhead when enabled.
- Pattern scale offers `1`, `0.5`, and `0.25` for full, half, and quarter speed.
- Pattern length supports up to 128 steps.
- Auto-fill can duplicate existing bars when extending length.

## Sequencer Types
- Mono: single note per step with accent/slide
- Poly: multi-note per step with per-note accent/octave/chains
- Drum: row-based drum notes
- CC: per-step CC values
- MDTonal: Machinedrum tonal sequencing with slide support

## Patterns, Bars, and Switching
- Each device has 8 patterns.
- Pattern switches queue at end-of-pattern.
- Bar dots select a 16-step chunk. Use the chevron to follow the playhead.

## MIDI, Clock, and Transport
- Transport supports play/stop from UI and hardware interactions.
- Studio Grid uses its internal clock until it receives MIDI clock. If the
  internal sequencer is already playing, incoming clock takes over at the
  current position. When MIDI clock stops arriving, press Play to use the
  internal sequencer again.
- In MIDI settings, choose a clock input or leave **Any MIDI input** selected.
- Tempo and swing are adjustable from top bar and settings.
- Base note length supports `1/8`, `1/16`, `1/32`.
- MIDI output and channel are per-page.

On the experimental Link build, enable **Settings → MIDI → Ableton Link (experimental)**
to follow the session tempo and phase. Editing the BPM changes the shared tempo.
**Play** counts down to the next four-beat boundary. **Stop** cancels a queued
launch or stops playback. Turn on **Start/Stop Sync** to share Play and Stop with
Link peers that also enable it. Incoming Play waits for the next available
four-beat boundary. The option defaults to off, which keeps transport local.
Use **Save Config** to remember your preference. Switching between the internal
clock and Ableton Link with zero peers keeps playback running. Turning Ableton Link off
returns to automatic clock selection. MIDI clock output is unavailable while
Ableton Link is enabled.

## Scale and Transpose
- Global scale supports root + mode selection.
- The **Octave** selector transposes the selected track by up to two octaves in either direction. The centre dot selects the original octave.
- Octave overlays mirror between UI and hardware.
