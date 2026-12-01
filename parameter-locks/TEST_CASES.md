# Acceptance tests (fake transport + deterministic musical clock)
1. Baseline 76, locks step 2=100, 4=32, 5=64: outputs at steps 1..6 logically 76,100,76,32,64,76. Redundant baseline transmission optional only with valid state cache.
2. Same sequence with all note triggers off: identical parameter behavior.
3. Explicit lock 0 and lock equal to baseline remain locks; Cmd+click removes only selected lane lock.
4. Baseline 76, step 3=110 slide, step 7=30: 1..8 = 76,76,110,90,70,50,30,76. Check sub-step updates and exact destination.
5. Wrap 16 steps: 14=20 slide to 2=100 gives 14,15,16,1,2 = 20,40,60,80,100.
6. Single lock with slide, or flag on unlocked step: no slide; default resumes normally.
7. Tempo change at halfway point: same value at same musical position, altered wall-clock duration; no jumps or burst.
8. Two different locks with identical values and slide: constant through intermediate unlocked steps.
9. Stop midway through slide: restore 76 once, no later stale write. Repeated stop idempotent. Verify pending queue ordering.
10. Four assigned lanes: independent baselines/locks/slides, switching visible lane does not alter playback. Separate ports/channels with same CC do not collide.
11. Unknown baseline: no reversible writes; unknown not shown as zero. Manual baseline 0 valid. Learned CC assignment alone does not establish hardware readback.
12. Learn accepts eligible source CC; ignores notes, channel-mode messages, wrong input and known echo. Cancel learn preserves previous assignment.
13. Repeated outgoing changes and incoming echo preserve baseline. External feedback updates current only; next required write not incorrectly deduplicated.
14. Disconnect during slide, reassign or known program/context change: no stale restore to wrong target; report unresolved restoration. Reconnection requires validation.
15. Cmd drag release not interpreted as click; right-click slide toggle; persist/reload four lanes, explicit zero, flags and mapping; stale persisted baseline labeled.
16. Concurrent baseline acquisition/write: no write before valid baseline. Failed transmission not reported confirmed. Duplicate destination ownership rejected or explicitly resolved.
17. Stress many active slides and notes/clock: per-port rate budget enforced, obsolete intermediates coalesced, endpoints retained, existing timing regression within host's established tolerance. No UI blocking.
18. Run existing test suite. Document actual hardware test separately: connect MIDI out and feedback in, assign known safe CC, manually establish baseline, play locks/slide with no notes, stop, verify instrument display or sound, record MIDI trace. Do not claim physical verification from fake transport.

## Deferred adapter acceptance tests (not first-pass implementation)
19. Ableton: virtual port A/channel 3 matches Bass (A/3), not Pad (A/4) or Drums (B/3). Only Bass devices and their exposed parameters are selectable; direct read/write/restore without CC mapping.
20. Multiple matching Live tracks, wildcard inputs or unresolved endpoint mapping: require explicit choice/association; never send to all matches automatically. Route/device/Set changes suspend stale assignments; no writes to reused indices.
21. Nord G1/G2: discover editable live patch module parameters including at least one with no CC assignment; read unsaved value, write and restore without patch reload. Verify other parameters unchanged. G2 assigned-CC dump alone fails this test.
