# Parameter-lock scheduling: comparative research addendum for Codex

Date: 2026-12-02. Scope: external sequencer controlling Ableton OSC, generic MIDI and existing, unmodified Nord Modular G2 patches. Existing G2 USB parameter discovery, writes and state feedback must be preserved. No custom G2 modules or CC assignments required. This is a research/design brief, not an audit of the application's source or measured hardware performance.

## Evidence and precedents

| System | Finding | Source |
|---|---|---|
| OXI One | Historical MIDI trace: note-on precedes CC by 4 ms, target reached 22 ms later due to smoothing; representative mentions separate tasks and a 1 ms nudge workaround. Not evidence of current firmware behavior. | https://legacy.oxiinstruments.com/forum/d/446-mod-cc-timing-and-smoothing |
| Squarp Hapax | Port/channel compensation ±500 ms; notes and automation share compensation; clock separately adjustable. Negative offsets implemented relative to earliest output. | https://squarp.net/hapax/manual/modesettings/ |
| FluidSynth | Since 2.2.0 equal-timestamp note-offs first and note-ons last, other events in between, some ties unspecified. | https://www.fluidsynth.org/api/group__sequencer.html ; https://github.com/FluidSynth/fluidsynth/blob/master/src/midi/fluid_seq.c |
| Subsequence | Heap key includes musical pulse, priority, stable FIFO sequence. Onset pitch bend explicitly prioritized before note-on; ordinary CCs not necessarily prioritized. | https://subsequence.live/api/subsequence/sequencer/index.html |
| Hexatrack | Elektron-inspired sparse locks, realtime core and timestamped CoreMIDI. Self-reported p99 interval error +0.043 ms versus +2.005 ms under synthetic UI load; not receiver/DSP measurement. Hardware behavior specs largely draft. | https://github.com/audiodestrukt/hexatrack |
| Tidal/SuperCollider | Complete events in timestamped OSC bundles; sender-side or receiver-side timing depending on target. Logical time separate from physical execution. | https://tidalcycles.org/docs/configuration/MIDIOSC/osc/ ; https://doc.sccode.org/Guides/ServerTiming.html |
| Ardour | Sample-relative event timing, CoreMIDI/ALSA scheduling backends. | https://discourse.ardour.org/t/question-for-devs-timing-of-midi-playback/106829 |
| Native output | ALSA timed queues; Web MIDI future timestamp and clear. | https://www.alsa-project.org/alsa-doc/alsa-lib/seq.html ; https://www.w3.org/TR/webmidi/ |
| MCL / Sektron / Mosaic | Relevant open-source external sequencers with locks; exact dispatch order not established here. Trace source before adopting. | https://github.com/jmamma/MCL ; https://github.com/emprcl/sektron ; https://github.com/subvertnormality/mosaic |
| Renoise | Note delay and row-associated effects/CC commands; not evidence of atomic external updates. | https://tutorials.renoise.com/wiki/Tracker_Interface ; https://tutorials.renoise.com/wiki/Pattern_Effect_Commands |
| G2 editor references | Native USB parameter setter and protocol implementations; no verified timed/atomic DSP commit or USB note trigger capability established. | https://github.com/BVerhue/nord_g2_editor/blob/master/Gen1/Source/Common/G2_USB.pas ; https://github.com/JanBurp/NordModularG2-Editor |

## Implementation requirements

1. Audit current playback paths before refactoring. Trace note-on, note-off, lock resolution, USB writes, OSC writes, MIDI CC, UI smoothing/debounce, queue insertion, worker wakeups and feedback callbacks. Capture monotonic timestamps and event IDs. Identify whether the current failure is wrong order, jitter, delayed receiver application, smoothing, queue contention or state corruption.
2. Represent each executed trig as one immutable logical transaction (onset, notes, velocity, duration, target, resolved overrides, generation ID). Resolve conditions exactly once. Empty or skipped trigs do not write parameters. Unlocked note trigs restore base values; lock-only behavior should be explicit/configurable. Keep note-offs independent.
3. Maintain base/desired/predicted/observed states separately, keyed by physical target plus parameter identity. A lock-write echo must not overwrite base state. Use patch identity, slot, area/module/parameter/variation where relevant. Invalidate on patch changes, reconnect or cancelled writes; distinguish feedback caused by our writes from external edits. Do not equate feedback with DSP application.
4. Use absolute monotonic deadlines with a configurable planning horizon and smaller cancellable dispatch horizon. One logical scheduler, bounded transport-specific queues/workers; do not block the common scheduler on USB or OSC acknowledgements. Stable sort by deadline, dependency/priority and sequence. Preserve multi-message RPN/NRPN transactions and per-port bandwidth. Handle simultaneous competing locks on a shared destination explicitly; they cannot both become independent voice states unless receiver supports it.
5. Separate immediate stepped lock writes from interactive knob coalescing, rate limiting, interpolation and smoothing. Preserve transport safety limits, but never silently replace a required pre-note lock with a delayed UI update. Explicit slides are a separate feature.
6. Use native future timestamps for MIDI where available. For legacy DIN reserve wire time (0.32 ms/byte, 0.96 ms/full 3-byte message), including other tracks/clock/note-off. USB transport is not DIN; measure instead of using DIN formula. Compensate note and parameter paths independently. A fixed parameter lead is an approximation, not an atomic commit.
7. G2: reuse native USB parameter writes and existing feedback, send notes through existing note route. Investigate actual queue/ACK semantics, round-trip times, single/batch command availability, endpoint contention and whether any existing protocol supports note triggering or timed apply. Do not assume it does. No patch modifications. Prefer measured deadline-based lead with a bounded acknowledgement policy if appropriate; never let a slow ACK stall unrelated notes or shift the entire transport. Treat outstanding commands and background polling as potential contention. Preserve arbitrary patch compatibility, acknowledging that some patches are not MIDI-note-triggered and some parameters affect all voices or ongoing sound.
8. Ableton: identify OSC implementation/version and note route. OSC bundle timestamps only help if receiver honors them; remote API calls may be serviced asynchronously. Test existing path first; optional Max for Live/direct MIDI or plugin integration can improve timing, not a requirement for generic compatibility. Do not assume any host mapping is sample accurate.

## Deadline model

For desired audible onset T, measured note path latency Ln (including transmission where applicable), parameter path latency Lp (including its workload), receiver settling margin S:

    noteDispatch = T - Ln
    parameterDispatch = T - Lp - S

These are first-order deadlines; account separately for queue reservations, multi-write completion and latency distributions. Compare DSP parameter-effective time against the voice initialization time, not just audio onset. Choose smallest reliable advance. Early global updates may affect previous notes; no sender-only solution guarantees atomic external changes. Do not silently delay note onset to wait for late controls: choose explicit policy (on-time note with logged lock miss, skip, or bounded delay for diagnostic/opt-in mode).

## Test and calibration plan

- Unit tests: sparse override, explicit zero, unlocked reset, empty and failed condition no-op, partial lock trig, microtiming order, deterministic ties, NRPN order, patch replacement, feedback echo, transport cancellation and note-off safety.
- Fake receiver: inject latency/jitter, queue contention, ACK loss, out-of-order feedback. Ensure other destinations stay on time and predicted state is reconciled after cancellation.
- MIDI loopback: collect message timestamps under idle and UI/USB load; vary number of locks (1/4/8/16), tempo, track count, clock traffic. Verify all required messages precede note-on. Measure p50/p95/p99 and missed deadlines.
- G2 audio test: unmodified existing note-responsive patch with exposed attack or oscillator parameter. Alternate strongly contrasting locks and unlocked notes; repeat at 0/1/2/5/10/20 ms leads (expand as necessary), record audio plus sender log and feedback. Test sustained/overlapping notes for early parameter bleed. Test all four slots as supported, active variation changes, device edits and background feedback load. Measure parameter effect onset where observable; USB ACK is not sufficient proof.
- Ableton: same experiment across audio buffer sizes, OSC traffic and CPU load; compare OSC vs MIDI control where available. Record actual sound. Historical AbletonOSC paper timing should not be assumed current.
- Suggested initial acceptance targets (not guaranteed specifications): zero ordering errors in deterministic tests; p99 MIDI dispatch error under 1 ms on supported timestamp backend; no stuck notes or base-state contamination; report audible lock failures, early bleed and note onset jitter independently. Select actual lead budgets from measured distributions and musical tolerance.

## Deliverables requested from Codex

A. Audit current code with concrete file/line references and timing trace. B. Explain root cause before implementing changes. C. Propose minimal changes using existing transport/USB infrastructure. D. Add deterministic tests and real-device diagnostic logging. E. Document per-destination measured limits, conflicts, late-event policy and configurable compensation. F. Only then consider larger transport refactoring or optional receiver integration.

Do not claim universal sample-accurate locking on arbitrary hardware. The goal is reliable musical behavior, minimal early parameter bleed and stable rhythmic onset. No new G2 patch requirements.
