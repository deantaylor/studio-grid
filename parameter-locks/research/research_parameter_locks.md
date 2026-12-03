# Elektron-style parameter locks for an external software sequencer

Engineering research and implementation brief for Codex | 1 December 2026

## 1. Objective and hard constraints
Implement convincing Elektron-style step parameter overrides for Ableton Live (existing OSC integration), generic MIDI devices, and Nord Modular G2. The G2 integration already reads parameters and listens to state changes over USB. **Existing G2 patches must work without modification, extra modules, reserved CC assignments, or a custom receiver patch.** Preserve existing discovery, routing, editing, synchronization and sequencing functionality. Inspect the repository before choosing implementation details; this document is a proposal, not a diagnosis of inspected code.

The central distinction is between a logical atomic trig and physical atomic application. The software can guarantee deterministic resolution and dispatch ordering; it cannot guarantee arbitrary external instruments apply multiple parameters at one DSP sample. A parameter must be effective by the relevant note initialization deadline, not merely sent at the same timestamp as note-on. Sending parameters too early can change the preceding sounding note. Find the smallest reliable advance, independently for each destination.

## 2. Musical semantics
- Store sparse absolute overrides on a trig; absence of a lock is distinct from a lock of zero. Editing the base sound changes unlocked trigs, not explicitly locked values.
- Note trig: resolve base values plus overrides, send necessary changes, trigger note. Empty step: no event and no automatic reset. Unlocked subsequent note: restore previously overridden parameters to base values.
- Lock-only trig: update parameters without note-on; retain effective values until next relevant event. Make partial-update versus restore-unspecified behavior configurable if needed; Elektron models differ.
- Evaluate probability/conditions exactly once per occurrence; a skipped event must neither send locks nor update predicted state. Apply swing, microtiming and track-rate changes to the complete logical trig.
- Optional preset/sample selection must be resolved before parameter overrides; patch changes invalidate mappings and caches. Do not copy entire presets into every step or imitate legacy hardware lock-lane limits.
- Separate intentional parameter slides/LFO modulation from transport timing and receiver smoothing. A lock establishes a parameter target, not a guarantee of immunity from modulation.
- Polyphonic external devices usually expose shared patch parameters; existing voices may change too. Do not promise per-voice snapshots, nor assume arbitrary G2 patches respond to MIDI notes or parameters in the same manner.

## 3. Audit the existing application first
Locate transport clock, step scheduler, note and CC send paths, OSC adapter, G2 USB write/read/listener code, queues, UI state store, parameter IDs and patch identity. Trace a single locked note from grid to outbound messages. Determine whether independent timers, awaits, UI batching/debouncing, polling, USB command-response serialization, asynchronous callbacks, or out-of-order state feedback cause the observed issue. Determine whether the existing G2 connection can write parameters and how a successful write is reported; reading and subscribing alone do not prove write capability. If write support is absent, implement it using the established G2 protocol/library rather than inventing opcodes. Verify whether the existing transport supports note messages over USB; otherwise use the current MIDI note path. Do not assume USB editor messages and MIDI notes share ordering.

## 4. Core architecture
Pattern model -> chronological trig resolver -> destination-aware planner -> deadline queues -> transport adapters -> receiver -> feedback reconciliation.

Suggested language-neutral types (adapt to repository conventions):
```
Trig { id, musicalPosition, microtiming, condition, notes[], velocity,
       duration, kind: note|lock|empty, locks: Map<ParameterId, NativeValue> }
ResolvedEvent { occurrenceId, generation, targetId, onset, desiredChanges,
                notes[], velocity, noteOffDeadlines[] }
TargetState { base, predicted, lastSent, observed, pendingWrites, patchIdentity }
TargetProfile { parameterLatency, noteLatency, settlingMargin, transportCost,
                timingMode, feedbackPolicy, latePolicy }
```
Use stable parameter IDs and native quantization/ranges. G2 identity should include device, slot, patch generation, voice/FX area, module, parameter and applicable variation context, according to existing protocol. Ableton IDs must survive or detect device reorder/replacement. MIDI state is scoped to actual device/port/channel/controller (and any NRPN context), not UI track. Define deterministic arbitration when tracks share a destination.

Maintain independent base (user intent), predicted (planned future state), last-sent (transport accepted, not necessarily applied), and observed (receiver feedback). Sequencer-generated echoes must not overwrite base values. Use pending-write correlation where protocol permits; if feedback has no IDs, use bounded matching by parameter/value/time and handle ambiguity explicitly. External edits update base according to documented ownership policy; locked events retain their explicit override. Quantize before comparing to avoid redundant writes. Resync on patch/variation changes, reconnect, failed writes, external edits or cancelled plans. Do not assume an acknowledgement establishes DSP application.

```
resolve(trig, base, predicted):
    if empty or condition fails: return no event
    desired = (base if note else predicted) merged with trig.locks
    changes = diff(predicted, desired) over sequencer-managed parameters
    return logical event(onset, changes, notes)
```
Initialize the managed set from parameters actually used by locks or explicitly owned by the sequencer; do not dump all discovered G2 parameters on every note. Retain ownership long enough to restore previous locks. Commit predicted state only to the appropriate planning generation; rebuild it from last-sent/observed state after cancellation. Order events by actual musical timestamp, not grid index.

## 5. Real-time scheduling
Use a monotonic high-resolution clock and absolute transport deadlines; never accumulate actual callback delays into the next step. Start with 100–250 ms planning horizon and 1–5 ms queue servicing interval if appropriate to platform; use native timestamped output APIs where available, not UI-thread timers. Horizon is NOT parameter advance. Precompute outside audio-critical threads. Queue per physical transport to account for contention; ensure stable ordering on equal deadlines and reserve capacity for note-offs and clock. Do not sleep on UI/audio threads or await readback in the real-time note path by default.

For target audio onset T, dispatch note at T minus measured note-path latency. Parameter dispatch must be early enough that the last required write is effective before note initialization. Estimate parameter path latency, batch serialization, queue delay, receiver settling and differential jitter. Keep units consistent and avoid counting serialization twice if included in measured end-to-end latency. Calibrate with audio, not just send timestamps. For separate paths, estimate distribution of differential latency (parameter effective time minus note initialization time) at representative load; select smallest advance meeting target reliability. Apply explicit late policies: preserve rhythm and log missed lock by default; optional bounded note delay or skip for strict mode. Avoid sending stale future writes after stop/seek; generation IDs, bounded transport queue horizon, note-off cleanup and resync are required. Changes dispatched before cancellation cannot necessarily be undone; restore safely according to stop policy.

Multiple upcoming events may have overlapping preparation windows. Direct-write targets cannot stage future values safely: do not let preparation for B overwrite values required by A before A initializes. Detect conflicts, prioritize imminent events, reduce redundant writes, clamp advance where feasible and report infeasible timing. Under dense patterns no scheduler can guarantee both exact note timing and exact lock application when receiver bandwidth is insufficient.

## 6. Nord Modular G2: unchanged patch support (primary requirement)
Use existing USB editor parameter mapping and feedback. Do NOT require CtrlRcv, Sample & Hold, gate delay, commit CC, morph changes or patch rewiring. Native USB parameter writes potentially bypass per-patch MIDI CC assignments and DIN bandwidth for parameter traffic; actual throughput, serialization and hardware application latency are unknown. Existing USB feedback is a major asset for synchronization but not proof of atomicity or real-time scheduling.

Recommended adapter:
1. Reuse discovered parameter IDs, values, slot/variation context and existing setters. Check which parameters are writable in real time; exclude topology changes, unsupported or disruptive operations unless explicitly requested.
2. Diff desired state against predicted state, prioritize note-initialization-sensitive locks, and enqueue only necessary USB writes. Reuse protocol-supported batching only if verified. Inspect whether individual requests require responses before next write and whether UI throttling affects the same path.
3. Dispatch USB writes at calibrated advance relative to current MIDI note route. Use an ordered USB queue; prevent background polling/readbacks from starving playback. Do not infer cross-transport ordering from sequential function calls.
4. Observe USB responses and asynchronous changes to maintain state, correlate writes and measure response latency. Distinguish host enqueue, transfer complete, protocol response, observed value and audible DSP application. A response may precede or follow DSP application; measure before using it as a barrier. Optional bounded acknowledgement-gated mode only if semantics are verified; otherwise use feedback diagnostically.
5. Send the note on its musical deadline. If timing margin is insufficient, expose diagnostics rather than silently delaying every note. Test 0, 1, 2, 5, 10, 20, 50 ms lead, then tune. These are experimental sweep values, not G2 specifications.
6. Handle hardware knob edits, patch/slot/variation changes, disconnects, and morph interactions without corrupting base values or applying old module IDs to a new patch.

No existing-patch solution can introduce a true prepare/commit latch if firmware offers no such feature. Investigate protocol-supported bulk writes or barriers, but do not assume they exist. A custom G2 patch could implement latching, but is explicitly out of scope. An existing patch without note-triggered sound or with autonomous sequencing is still controllable, but cannot be made to behave like a conventional note-triggered synth without changing it. Shared parameters can alter tails and all active voices; this is a physical receiver constraint.

The virtual keyboard uses the system USB command `0x56`. BVerhue's editor sends `0x00` and the pitch for key-down and `0x01` and the pitch for key-up. The message carries no slot, channel, or velocity. Cube G2 reports that the firmware can hold one editor note at a time and plays the keyboard-enabled slots. This is worth testing for a single-slot mono route. Verify key release and parameter-to-attack timing on hardware first. [Keyboard call site](https://github.com/BVerhue/nord_g2_editor/blob/870d4a879c23d99647934123c727d33b437575de/Gen3/UI/UnitKeyboard.pas#L141-L154) · [Cube G2 playback code](https://github.com/cubeg2/cube-g2-editor/blob/aac7bab764aad51d99c20be7690407be097e30ef/Sources/G2EditorCore/DeviceConnection.swift#L2244-L2281)

An optional same-MIDI-port route can reuse a patch's existing CC assignment. USB `0x22` can assign a free CC and the patch stores assignments in section `0x60`, which Studio Grid already reads. Verify the destination after every load or reconnect. If the assignment is missing, recreate it only after confirming the patch and parameter and checking that the CC is still free on the MIDI route. Saving the edited patch preserves the assignment. [USB assignment commands](https://github.com/JanBurp/NordModularG2-Editor/blob/main/docs/technical/usb-protocol.md#knob--midi-assignment-sub-commands) · [Patch format](https://github.com/JanBurp/NordModularG2-Editor/blob/main/docs/technical/patch-format.md#4-section-types)

## 7. Generic MIDI adapter
Use an ordered stream per physical port: changed CC/NRPN values before note-on. Standard DIN MIDI is 31,250 bits/s, 10 framed bits per byte, 0.32 ms/byte, 0.96 ms per full three-byte CC or note-on. Eight full CC messages consume 7.68 ms, twelve 11.52 ms, plus note-on and other traffic. Running status may reduce cost; account for actual driver behavior and other channels/messages. USB MIDI and virtual MIDI require separate measured models. For chords, note-ons serialize too. Reserve bandwidth for clock and note-offs; NRPN/RPN multi-message sequences must not be interleaved destructively. Use destination-specific mappings, not universal assumptions about CC74 or attack. Differential updates and restoration of base parameters are essential because external CC values persist. High-resolution controls only where supported. No generic MIDI atomic multi-parameter commit exists for arbitrary receivers.

## 8. Ableton Live adapter
Retain current OSC mapping/discovery and parameter listeners. Inspect exact OSC implementation/version and note route. AbletonOSC exposes /live/device/set/parameter/value with track, device, parameter, value. The original 2023 paper describes historical 100 ms Remote Script handling; this is not a measurement of current installations. Separate OSC/Live Object Model and MIDI processing paths can have different latency and jitter. OSC bundles do not guarantee simultaneous DSP application; verify receiver support for bundles/time tags before relying on them. Test OSC parameter lead 0–150 ms while keeping notes on grid. Large leads can alter prior notes.

Alternative where compatible: direct MIDI CC to instrument/plugin and notes through same virtual MIDI stream; mapping via Live GUI may still use a separate path. Optional advanced integration: a Max for Live receiver accepting timestamped complete events, with local queue and live.remote~ for compatible mapped parameters. This can improve scheduling, but is not a prerequisite for existing OSC support. Verify audio-buffer latency, scheduler priority, clock alignment, parameter ownership/automation implications, plugin smoothing and MIDI note scheduling. A generic M4L device cannot guarantee arbitrary downstream plugins initialize every parameter atomically. Use event IDs/generations and clock synchronization if sender and receiver clocks differ. Do not rewrite the Ableton integration before measurements show need.

## 9. Diagnostics and acceptance tests
Instrument every occurrence with monotonic timestamps: planned onset, resolution, queue enqueue, actual write start/finish, USB/OSC response or observed update, note dispatch, note-off, destination, patch generation, number of writes, queue depth, missed deadline. Use asynchronous bounded logging. Record audio loopback and MIDI monitor when possible; align clocks or use common recording reference. Feedback timestamps are not substitutes for audio timing.

Hardware test matrix: G2 unmodified patches (mono, poly, short percussion, long release, multiple slots/variations), generic DIN and virtual MIDI, Ableton OSC with several instruments and buffer sizes. Alternate attack 0/200 ms or conspicuously different oscillator/filter targets; select parameters that actually affect the patch and verify native ranges. Sweep lead times and lock counts (1, 4, 8, 16 where supported) at 60/120/180 BPM, dense trigs, chords, microtiming, concurrent UI edits, and under load. Run at least hundreds of events per profile. Measure p50/p95/p99 differential lateness, wrong-attack rate, audio onset jitter, preceding-tail changes, missed events and transport saturation. Suggested provisional goal: >=99% correct initialization in supported test workload and <=3 ms p95 added note timing error relative to unlocked baseline; tune from measurements, do not claim guarantees. Document supported density and failure behavior.

Unit/integration tests: explicit zero vs absent; base restoration; empty steps; lock-only updates; condition skip; same-value suppression; actual chronological order; two tracks sharing destination; overlapping preparation windows; failed/late writes; cancellation and stale feedback; patch change; reconnect; external knob edits; note-off cleanup; tempo/seek/pattern changes. Fake clock and fake adapters must simulate delays, reordering and feedback. Verify unmodified G2 patch checksum/topology remains unchanged except intentional parameter edits (do not automatically save edited patches). No parameter-state drift after repeated pattern loops.

## 10. Implementation sequence for Codex
A. Audit repository and report exact existing control paths, timing primitives and failure hypotheses with file/line references. Add tracing and reproduce before invasive changes.
B. Add logical trig resolver, explicit base/override/predicted/observed state and deterministic tests. Preserve current UI and file compatibility.
C. Add per-target deadline planning and ordered transport queues; make lead configurable. Implement generic MIDI serialization estimates and G2 USB differential writes/feedback reconciliation using existing integration.
D. Calibrate real G2 and Ableton paths; avoid hardcoded unmeasured latency. Provide diagnostics and failure policy. Keep patch compatibility mandatory.
E. Only if measured OSC limitations warrant it, prototype optional M4L receiver. Never require patch changes on G2.

Deliver actual code changes, tests, migration notes, timing traces and a limitations report. If physical hardware is unavailable, state that explicitly and supply reproducible measurement instructions rather than claiming hardware validation.

## 11. Evidence and references
- Nord official G2 specifications: https://www.nordkeyboards.com/legacy-products/nord-modular-g2/specifications/ — USB editor and MIDI capabilities; does not establish USB parameter latency.
- Open-source G2 editor: https://github.com/BVerhue/nord_g2_editor — reference for protocol implementation; inspect relevant version and existing app code before reuse.
- AbletonOSC source/API: https://github.com/ideoforms/AbletonOSC — parameter endpoint and listener architecture.
- Original AbletonOSC paper (2023): https://nime.org/proceedings/2023/nime2023_60.pdf — historical implementation context, not a current latency benchmark.
- Cycling '74 live.remote~: https://docs.cycling74.com/reference/live.remote~ — remote parameter control and smoothing; verify version-specific latency semantics.
- OSC specification: https://opensoundcontrol.stanford.edu/spec-1_0.html — ordered bundle semantics, not DSP atomicity.
- Elektron manuals: https://www.elektron.se/support — device-specific lock behavior; do not assume identical lock-only reset semantics across models.

No application source, G2 USB traces, firmware internals, patch files or audio measurements were available for this brief. Timing values are initial hypotheses or wire-rate arithmetic, not measured performance. The design intentionally favors compatibility with existing patches over theoretical atomicity.
