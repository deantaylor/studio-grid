# Nord Modular G2 — Elektron-Style Parameter Locks via Native USB

## 1. Objective

Implement reliable Elektron-style parameter locks for the Nord Modular G2 using the application's existing native USB integration.

Parameter changes must be effective within the G2 sound engine before their associated notes trigger, while preserving musical timing and minimizing premature changes to previously sounding notes.

## 2. Non-negotiable requirements

- Support existing, unmodified Nord Modular G2 patches.
- Use native G2 USB communication exclusively for parameter-lock writes.
- Retain the existing MIDI note-on/off mechanism.
- Do not use MIDI CC for parameter locks.
- Do not require additional G2 patch modules, modulation inputs, MIDI mappings or dedicated receiver patches.
- Preserve existing USB parameter discovery, parameter writes and bidirectional state synchronization.
- Preserve existing patch configurations and Variations.
- Do not artificially restrict parameter-lock counts to historical Elektron hardware limits.
- Do not rewrite functioning subsystems unnecessarily.

## 3. Known problem

Testing has demonstrated that transmitting MIDI CC messages before note-on does not necessarily result in the G2 applying the parameter changes before voice initialization.

We are therefore moving forward exclusively with native USB parameter writes.

However, do not assume USB automatically solves the timing problem. The G2 may introduce internal parameter distribution latency, smoothing, buffering or DSP scheduling delays regardless of the incoming transport.

Successful USB transmission or parameter feedback does not necessarily confirm that the DSP has applied the parameter.

The exact internal G2 firmware behaviour remains unverified.

## 4. Audit the existing implementation first

Before making architectural changes, inspect:

- Existing G2 USB protocol implementation.
- Parameter discovery and addressing.
- Outgoing USB parameter-write queues.
- Incoming USB state notifications.
- Request/response handling and acknowledgement semantics.
- Sequencer transport and clock.
- Note scheduling and dispatch.
- Existing parameter-lock resolution.
- Threading and asynchronous task boundaries.
- Parameter smoothing, throttling, debouncing and coalescing.
- Reactive state management and UI update dependencies.

Determine whether notes and parameter locks currently originate from independent scheduling paths.

Identify whether sequencer-originated parameter writes pass through infrastructure designed for interactive knob editing.

Preserve the working USB integration wherever possible.

## 5. Unified trig architecture

Treat each sequencer trig as one logical musical event containing:

- Unique event ID.
- Track and destination identifiers.
- Intended musical timestamp.
- Note or notes.
- Velocity and duration.
- Microtiming.
- Trig conditions and probability.
- Explicit parameter locks.
- Resolved parameter state.
- Required USB parameter changes.

The note and its parameter locks must originate from the same resolved event and musical timestamp.

Separate USB and MIDI transport workers are acceptable. Independent, uncoordinated musical scheduling systems are not.

## 6. Elektron-style parameter semantics

Maintain a base parameter state for each destination.

For a note trig:

1. Resolve the underlying base parameter values.
2. Overlay the trig's explicit parameter locks.
3. Compare the resolved state against the predicted destination state.
4. Transmit only the required differences over USB.
5. Trigger the note at its scheduled time.

An unlocked note trig must restore previously locked parameters to their base values where necessary.

An empty step must not automatically restore parameters.

A lock-only trig should update its explicitly locked parameters without triggering a note. This partial-update behaviour should be clearly defined rather than assumed to match every Elektron device.

A skipped conditional trig must not transmit its associated parameter locks.

Parameter locks are absolute overrides by default.

## 7. Separate parameter-state layers

Do not represent all parameter states using one mutable value.

Maintain independent logical states:

- **Base state:** User-defined underlying sound configuration.
- **Resolved state:** Parameter values required by the current musical event.
- **Predicted state:** Values expected after scheduled outgoing writes.
- **Transmitted state:** Values successfully submitted to the USB transport.
- **Observed state:** Values reported by the G2.
- **Confirmed DSP state:** Only populate if a reliable mechanism actually confirms DSP application.

Incoming USB notifications must not inadvertently overwrite the base state with temporary sequencer locks.

Prevent feedback loops in which received parameter notifications cause redundant outgoing writes.

Distinguish user-originated hardware edits from sequencer-originated parameter changes wherever possible.

Reconcile predicted state after cancellations, failed writes, patch changes, Variation changes and reconnections.

## 8. High-resolution lookahead scheduling

Use a monotonic high-resolution clock and absolute musical deadlines.

Do not rely on independent timers for each parameter lock and note.

Resolve upcoming trigs within a configurable lookahead window.

Suggested initial lookahead: 100–250 ms, subject to the existing application architecture and measured performance.

The lookahead window determines when events are prepared, not when parameter changes become effective.

Use deterministic event ordering based on:

1. Absolute dispatch deadline.
2. Event priority.
3. Stable sequence number.

Maintain transaction identifiers linking USB parameter writes to their associated note events.

Use native timestamped MIDI output for notes where supported.

## 9. USB parameter advance

Implement configurable USB parameter advance independently of note timing.

Define:

- T: intended audible note onset.
- Lnote: measured note-dispatch-to-audio latency.
- Linit: measured note-dispatch-to-voice-initialization latency, if distinguishable.
- Lusb: estimated USB parameter-write-to-DSP latency.
- Lbatch: time required to transmit and process the relevant parameter batch.
- S: additional settling and jitter allowance.

Conceptually:

    noteDispatch = T - Lnote

    voiceInit = noteDispatch + Linit

    parameterDispatch = voiceInit - Lusb - Lbatch - S

Avoid double-counting batch latency if it is already included in the measured USB-to-DSP latency.

The objective is to ensure that the required parameter values become effective before voice initialization, not merely before audible onset.

If voice initialization cannot be measured directly, establish a conservative timing model through audio-based experiments.

Expose a configurable USB parameter advance for testing.

Initial test values:

    0, 1, 2, 5, 10, 20, 40, 80 ms

These are experimental settings, not established G2 latency specifications.

Do not introduce a fixed global note delay as the default solution.

## 10. Timing-critical USB dispatch

Create a dedicated logical dispatch path for sequencer parameter locks.

Where appropriate, bypass:

- GUI-oriented parameter smoothing.
- Knob-edit debouncing.
- Unnecessary rate limiting.
- UI rendering dependencies.
- Redundant parameter writes.
- Nonessential reactive state updates.

Do not bypass protocol-required synchronization, flow control or acknowledgements.

Investigate whether the G2 USB protocol permits:

- Multiple parameter writes within a single native command.
- Safe command pipelining.
- Asynchronous parameter writes.
- Reduced request/response overhead.
- Explicit parameter-update acknowledgement.
- Atomic parameter updates.
- Timestamped or scheduled parameter commands.

Do not assume these capabilities exist. Verify them against the existing implementation and available reverse-engineered protocol documentation.

If the protocol requires serialized request/response handling, account for that in the batch scheduling model.

Do not compromise USB protocol stability to achieve faster writes.

## 11. Differential parameter updates

Transmit only parameters whose destination values need to change.

For example:

    Base:
        cutoff = 80
        resonance = 20
        decay = 60

    Previous resolved trig:
        cutoff = 25
        resonance = 20
        decay = 40

    Next unlocked note:
        cutoff = 80
        resonance = 20
        decay = 60

Required USB writes:

    cutoff = 80
    decay = 60

This reduces USB traffic and the time required to prepare each note.

Do not blindly trust the predicted-state cache following failed writes, external edits or cancelled events.

## 12. Investigate G2 receiver-side latency

Distinguish between:

- Application scheduling latency.
- USB queue latency.
- USB transmission latency.
- G2 command interpretation latency.
- Parameter feedback latency.
- DSP application latency.
- Parameter smoothing and settling.
- Note initialization latency.

A parameter acknowledgement is not proof of DSP readiness.

Investigate whether latency depends on:

- Parameter type.
- Module type.
- Voice count.
- DSP load.
- Number of simultaneous parameter changes.
- Patch complexity.
- Active USB feedback subscriptions.
- Background editor communication.

Use measured results to determine whether global, per-patch, per-module or per-parameter compensation is justified.

Avoid unnecessary complexity until evidence supports it.

## 13. Audio-based calibration

Implement or facilitate a repeatable measurement procedure.

A dedicated diagnostic patch may be used for development testing only. Production functionality must continue to support arbitrary unmodified patches.

Suggested tests:

### Test A: Sustained oscillator and gain

Alternate a remotely controlled amplifier gain between two known values.

Measure:

- Time from USB write to first audible response.
- Time from USB write to target value.
- Transition shape.
- Timing variation between repetitions.

This distinguishes pure latency from smoothing.

### Test B: Envelope attack

Alternate between short and long attack settings on successive identical notes.

Determine whether the correct attack is effective when each note initializes.

### Test C: Multiple parameter writes

Repeat the tests with batches of:

    1, 2, 4, 8, 16, 32 parameters

Measure throughput, latency, jitter and failures.

### Test D: Feedback overhead

Compare behaviour with normal USB feedback processing and temporarily reduced nonessential feedback/UI processing.

Determine whether bidirectional synchronization contributes to latency.

### Test E: Musical stress testing

Test dense patterns, overlapping notes, microtiming, multiple tracks, conditional trigs and rapid parameter restoration.

Collect sufficient repeated measurements to calculate:

- Median latency.
- p95 latency.
- p99 latency.
- Maximum observed latency.
- Parameter-lock failure rate.
- Note timing jitter.
- Parameter settling duration.

Calibrate against recorded audio where possible.

## 14. Logging and diagnostics

For every resolved trig, optionally record:

    event_id
    musical_timestamp
    parameter_count
    parameter_queue_timestamp
    first_usb_write_timestamp
    last_usb_write_timestamp
    usb_completion_timestamp
    parameter_feedback_timestamp
    note_scheduled_timestamp
    note_dispatch_timestamp
    observed_audio_onset
    observed_parameter_response
    deadline_miss
    cancellation_status

Use the same monotonic time reference wherever possible.

Clearly distinguish measured timestamps from estimated ones.

Logging must not introduce significant timing overhead into normal playback.

## 15. Handle premature parameter changes

Native USB writes may immediately affect previously sounding notes.

For example, preparing the next trig's filter cutoff 20 ms early could modify the tail of the current note.

The goal is therefore not maximum parameter advance. It is the smallest reliable parameter advance that ensures correct voice initialization.

For arbitrary existing G2 patches, atomic prepare-and-commit behaviour cannot be assumed.

If a receiving parameter cannot be updated in time without audibly modifying the previous note, document this as a receiver-side limitation.

Investigate whether native USB protocol capabilities offer a better solution before considering more intrusive alternatives.

Do not modify user patches to work around this limitation.

## 16. Scheduling conflicts and overload

Parameter batches for successive trigs may overlap when sequencing densely.

Implement deterministic conflict handling.

Do not allow preparation for a later trig to overwrite parameters still required by an earlier trig.

Avoid transmitting stale or superseded parameter events.

Detect when the required USB preparation time exceeds the available scheduling interval.

Provide diagnostics for:

- Missed parameter deadlines.
- USB queue congestion.
- Overlapping parameter transactions.
- Unsupported timing density.
- Failed or incomplete parameter batches.

Do not silently introduce arbitrary note delays or discard musically important parameter changes.

Define an explicit overload policy.

## 17. Acceptance criteria

The implementation should demonstrate:

- Correct per-trig parameter resolution.
- Correct restoration of base parameters.
- Parameter-only lock trigs.
- Correct conditional execution.
- Stable note timing.
- Deterministic scheduling.
- Minimal redundant USB writes.
- No parameter feedback loops.
- No corruption of existing patches or Variations.
- Compatibility with existing unmodified G2 patches.
- Reliable synchronization between native USB parameter changes and MIDI notes.
- Measurable improvement over the existing implementation.
- Clearly documented limitations under high parameter density.

## 18. Relevant architectural references

Use these as implementation references rather than blindly reproducing their designs:

- FluidSynth: explicit same-timestamp event priority.
- Subsequence: timestamp, priority and stable FIFO event ordering.
- Hexatrack: timestamped MIDI scheduling and Elektron-inspired sequencing.
- Squarp Hapax: destination-specific timing compensation.
- SuperCollider: separation of logical musical time from physical execution time.
- Open-source Nord G2 editors: native USB communication and reverse-engineered protocol behaviour.

References:

https://www.fluidsynth.org/api/group__sequencer.html

https://subsequence.live/api/subsequence/sequencer/index.html

https://github.com/audiodestrukt/hexatrack

https://doc.sccode.org/Guides/ServerTiming.html

https://github.com/BVerhue/nord_g2_editor

https://github.com/JanBurp/NordModularG2-Editor

## 19. Implementation order

1. Audit existing source code.
2. Identify the actual scheduling and USB dispatch paths.
3. Add timing instrumentation.
4. Establish a baseline through repeatable tests.
5. Implement unified trig resolution if not already present.
6. Implement deterministic scheduling and configurable USB parameter advance.
7. Separate base, resolved, predicted, transmitted and observed parameter states.
8. Optimize USB dispatch and differential updates.
9. Investigate receiver-side latency and protocol capabilities.
10. Calibrate timing compensation.
11. Run regression and musical stress tests.
12. Document measured performance and remaining limitations.

Do not perform a broad rewrite without evidence that it is necessary.

## Final engineering principle

One musical trig should produce one coordinated parameter-and-note transaction, even though its physical execution spans two different transports.

Resolve → Schedule → Transmit USB parameters → Allow measured settling → Trigger MIDI note.

The objective is musically reliable Elektron-style parameter locking on existing Nord Modular G2 patches, not an unsupported claim of sample-accurate atomicity.