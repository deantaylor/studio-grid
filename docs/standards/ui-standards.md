# UI Standards

## Sequencer layout

- The 880px workspace aligns the header, track tabs, track controls, note grid, parameter-lock disclosure and pattern controls.
- The workspace has 24px of top padding, 32px of bottom padding, and 16px between visible rows. The desktop title bar sits above the top padding.
- At full workspace width, the wordmark, global controls, transport, and set actions share the available space between groups. Adjacent controls in the header and track toolbar use a fixed 16px gap.
- Header values sit above their labels. Tempo and Swing share the modal heading style: Inter 18px semibold with a 22px line height. Inline control labels use 9px uppercase text.
- The version sits beneath the wordmark and follows the package version. Stable versions ending in `.0` omit that final component in the badge.
- Device tabs use the panel surface and a separate progress rail. The selected tab uses its track color. The active pattern keeps a bright outline while a queued pattern alternates between bright and dim in its track color on every eighth note. With reduced motion enabled, the cue stays steady.
- Use the existing foreground, label, surface, panel and LED tokens so the interface follows the selected white mode and device palette.

## Control behavior

- Sequencer Type and MIDI Out open dropdowns and use the shared Inter 12px medium selector style. Ordered sequencer controls use the [vertical drag icon](../../public/assets/drag-vertical.svg). Drag up to advance and down to go back, or use the arrow keys on the focused control. Numeric fields also support direct entry.
- Adjust Swing by dragging its value or using the arrow keys while focused. Drum notes accept typed values from 0 to 127 and use the same drag handle.
- Drag icons and dropdown carets stay visible and use the shared `--control-indicator` token.
- Fixed-width inputs and selectors use the same size classes, `input-xs` through `input-xl` (48, 72, 120, 144, and 192px). Choose the smallest tier that fits the longest expected value, padding, and indicator. Use the extra-large tier for device names whose lengths vary. Long names truncate and the selected name is available on hover.
- The parameter-lock toggle sits at the right end of the divider, aligned with the note scrollbar. A plus opens it and a minus closes it.
- Parameter-lock steps align with the note-grid columns and start 16px below the expanded divider. The first lane icon aligns with the top of the steps in the left gutter.
- Interface settings let users choose Faders or Knobs for parameter locks. Knobs use the 40px arc and show the current value beneath it. Drag a knob vertically to edit its lock.
- Pattern Length moves between 16, 32, 48 and 64 steps. Its context menu opens custom length entry. Pattern Scale follows the available divisions.
- Play starts at the beginning. Press it again to restart. With Ableton Link active, Play follows the shared session and preserves its phase during playback.
- Stop halts playback and resets the position. The filled transport icons use `--surface` at rest, and Play uses `--transport-playing` while the transport runs. Space toggles playback.
- Pattern and transport hover feedback is instant and limited to the icons.
