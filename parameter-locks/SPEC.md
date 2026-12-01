# Parameter locks — first-pass specification
## Goal
Machinedrum-inspired reversible parameter sequencing, backed by an independently reusable parameter engine. Generic MIDI CC first; device-specific protocols and full native snapshots later, subject to research and approval.
## UI
Use UI-reference.png and existing design language. Four assignable parameter lanes per track; four circles select visible lane, all four play simultaneously. Ellipsis opens configuration modal for all four assignments. White full rectangle = playhead (presentation only); grey fill = captured default; red fill = explicit lock; dark background = remaining range. Lock fill uses absolute value, not offset. Distinguish an explicit lock equal to default or zero visually. Show slide flag with a small consistent indicator. Unknown baseline must be visibly unknown, not zero.
Cmd+drag creates/edits lock (vertical absolute value, clamped to range); Cmd+left click removes lock. Distinguish click from drag using existing gesture threshold; releasing drag must not delete. Right click opens context menu, Slide toggles flag for that step and lane. Editing while stopped does not send parameter changes by default (proposed). Preserve independent locks and flags per lane/pattern. Removing a lock may retain inert slide flag (proposed).
Modal: lane/name, adapter type, destination MIDI port/channel/CC, optional feedback input, Learn mapping, capture observed default or enter manually, current/default/source display, refresh default, clear assignment. Reuse track MIDI output/channel as defaults; allow override. No automatic device identification needed in the generic MIDI first pass. Future adapter-specific forms must use routing-aware discovery (see below); do not show unsupported adapters as functional.
## Future adapter requirements (research only in first pass)
- Routing-aware parameter browser: use the sequencer track’s existing output port and MIDI channel to infer its destination. For Ableton, resolve the receiving Live track and show only its devices (including supported nested rack chains); select Device > Parameter, then read the current value automatically. If multiple tracks match or mapping is uncertain, ask the user to select/confirm a track; never guess. Revalidate routing and device identity on changes; do not silently retarget existing locks. Generic MIDI remains available.
- Nord Modular G1/G2: editor-level discovery and selective read/write/restore of editable parameters of the loaded patch, including parameters without any MIDI CC assignment. G2 All Controllers Request only returns assigned CC values; it is a fallback, not fulfillment of this requirement. Prefer G2 USB editor protocol and G1 PC MIDI editor protocol, subject to research and verification. Browser hierarchy: instrument > slot/patch > area/module > parameter (variation context where applicable).
- These are requirements for later approved adapters, not first-pass implementation work. See research/ABLETON.md, research/NORD_G1.md and research/NORD_G2.md.
## Playback
Locks execute on every visited sequencer step regardless of note triggers. Unlocked steps restore captured default unless traversed by active slide. Slides from flagged locked steps to next lock of same lane, including wraparound; at least two distinct locked steps required. Linear in musical time, destination exact. Stop cancels slides and restores modified parameters. All four lanes independent. See PLAYBACK.md.
## First-pass deliverables
1. Repository assessment and short integration plan; identify existing scheduler, MIDI routing, persistence and UI components.
2. Independent core and generic CC adapter, with documented public API and injectable transport.
3. Functional four-lane UI, modal, persistence and gestures.
4. Lock/slide scheduling, default restoration and bandwidth control.
5. Automated tests from TEST_CASES.md; hardware validation procedure, known limitations and changed-file summary.
6. Device research is supplied separately; no device-specific implementation now.
## Acceptance
Four independent assignments per track; correct locks without notes; slides including wraparound; immutable baseline; safe unknown handling; stop restores; no unrelated regressions; core tests run headlessly; existing MIDI output and timing preserved. Do not equate MIDI transmission with verified device state.
