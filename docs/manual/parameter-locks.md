# Parameter locks

Expand the strip with the chevron below the grid. The four numbered squares select the lane you see. Assigned lanes are bright, the visible lane is highlighted, and empty lanes are dim. All assigned lanes run together. Open **…**, choose an adapter, and use the dropdown on each numbered row to assign a parameter. Search by parameter, device, or module name within that list. Use **×** to clear a row and **Save** to apply your edits. All four Generic MIDI lanes share the track’s existing MIDI output and channel. After changing either setting on the track, confirm the lane defaults for the new destination.

Assign a parameter to the lane before editing its steps. Drag a knob or the filled part of a fader vertically to change its value. A regular drag snaps near other lock values in the lane. Hold Cmd (Ctrl off macOS) while dragging for quarter-speed adjustment without snapping. On an empty step, start the drag with Cmd or Ctrl held to create a lock from the saved default or minimum. Hold Option (Alt off macOS) and drag on any column to set the value from the pointer position. Click and hold a column while scrolling to adjust by one increment. Double-click an existing lock to remove it and its slide.

Knob readouts show MIDI CC values from 0 to 127 and raw Nord parameter values. Live readouts use the native parameter range. Devices built from the current Studio Grid Bridge source also supply Live’s formatted labels for default values.

Drag a selection box from the empty area above any lock, a gap between columns, or an unlocked column. Hold Shift to start a box from a filled lock. Drag any of the selected locks to move the group. The whole group stops when one lock reaches either end of the range, preserving the spacing between values.

Right-click a lock and choose **Slide** to glide to the next lock in the lane, including across a pattern loop. Steps along the slide pulse in sync with the starting lock and use the track color at up to 20% opacity. Light grey shows the saved default on other unlocked steps. The full light column marks the playhead. While the transport runs, lit Monome note or CC keys with a lock flash on each beat. Keys at or near full brightness briefly dim. Other lit keys flash at full brightness. Each flash lasts 8 ms at any tempo. The slide pulse repeats every two beats.

Enable **Clear parameter locks when step inactive** in **Settings → General** to remove all locks and their slide flags when a step loses its last note or active CC step. This setting defaults to off.

## Pattern Launcher

Expand the same strip in the Pattern Launcher to edit four global lanes. Select a lane number, then choose its adapter and destination above the rows. Generic MIDI lanes have their own **MIDI out** and **Channel**. Nord and Ableton Live lanes use their usual parameter pickers.

All four lanes run together on a 16-step loop on the main transport. The loop continues when you switch views or launch a track pattern. An empty launcher step holds the last value. Stop restores the defaults of the parameters the sequencer changed. Lane destinations and locks are saved with the set.

## Defaults and MIDI Learn

Select the lane number and expand **MIDI options**. With playback stopped, click **MIDI Learn** and move a control that sends MIDI CC. Studio Grid records the first CC it hears along with its input port and channel. **Capture observed value** becomes available after learning. It copies that value into the default field for you to review.

For an Ableton control or another destination that sends no feedback, select its **MIDI CC** and enter its **Default**. During playback, click **Save**. The next unlocked note uses the new default, and active locks and slides continue. While stopped, **Save** sends the value immediately through the track’s output and reports whether Web MIDI accepted the CC. With MIDI logging enabled, the console lists the output port, channel, CC, and value for each accepted CC send.

Explicit CC locks play once you save the assignment and connect its MIDI output. With no confirmed default, the parameter holds its last value on unlocked steps and when you stop. **Refresh default** fills the saved value for confirmation against the device so Studio Grid can restore it. Incoming CC changes leave the saved default intact. Generic MIDI CC offers no standard query for an instrument’s current value.

On an unlocked note trigger or when you stop, the lane restores its confirmed default if the value has changed. Rests and held continuations of a note keep the previous value. Locks still play on steps without notes, and active slides continue through intervening steps. After a MIDI disconnection or a known program change, check the instrument, refresh the default or confirm the MIDI output, then save to resume. Generic MIDI cannot detect every patch or state change. On the learned input, an identical external message within the short echo window may be indistinguishable from an outgoing echo.

## Nord Modular G2

Connect the G2’s editor USB port to the Mac. From a source checkout, run `npm run g2:build` with the Xcode command-line tools installed, then launch Studio Grid locally. Open **Settings → Adapters** and click **Connect G2** to grant Studio Grid access to the editor port. Open the parameter editor, choose **Nord G2**, and select slot **A–D**. The four lanes share that slot for parameter playback. Notes continue to use the track’s MIDI output and channel.

Select a lane and choose a **Parameter** by area and module in the dropdown. It lists Voice modules, FX modules, and Patch settings. USB playback can address parameters without assigned MIDI CCs. Module labels come from the patch where available. The picker disables parameters whose native ranges or active variation values are unavailable. Click **Save** to apply your edits. Changing the adapter or slot clears the draft assignments for that destination. **Cancel** discards the draft. Stored step locks stay in their lanes.

Studio Grid reads the selected slot automatically and uses USB notifications to follow front-panel changes. You can connect, switch adapters or slots, and assign or clear lanes while the clock runs. A patch or variation change pauses affected lanes until the slot is read again. Stop playback to refresh the slot automatically, or read it from the parameter editor. Locks and slides use the parameter’s native range and leave the default intact. Stop, clearing a lane, or switching its destination restores the latest default if the patch is still the same. Reassign a lane if the patch layout changed. Studio Grid samples G2 slides every 5 ms. The USB bridge coalesces pending values for the same parameter and gives boundary writes priority.

Studio Grid opens one USB connection for the session and uses it for playback and patch reads. Stopping the clock leaves the connection open. Click **Disconnect G2** to release it. Each lock writes only its addressed parameter in the slot and variation. During active G2 lock playback the browser uses its cached patch, and missing slots are read after Stop. Hardware parameter tests also require Stop during active G2 lock playback.

In **Settings → Adapters → Nord G2**, **Parameter lock lead (ms)** controls how early note-linked USB locks are sent. The default is **48 ms** and the setting accepts **0–100 ms**. Changes are saved with the app preferences and apply to steps as they are prepared. At fast tempos, the available preparation time can be shorter than the requested lead. Early locks can affect the tail of a previous note. Due locks take priority over intermediate slide updates, and late USB writes do not shift the running MIDI clock or subsequent notes.

If playback starts without enough lookahead, Studio Grid gives the first explicitly locked G2 note the missing lead. Its note-off moves with it. Other tracks, lock-only steps, and subsequent steps keep their scheduled timing.

Use **Inspect patch** to view values across variations in the track’s slot. Select a parameter with a known range, enter a different value, and click **Test & Restore** for a temporary write that Studio Grid reads back and reverses. Use a parameter that playback is not currently controlling. The USB connection is exclusive. Click **Disconnect G2** before using another USB editor, then reconnect to pick up its edits. Front-panel edits still update the default while Studio Grid is connected.

- [Nord Modular G2 specifications](https://www.nordkeyboards.com/legacy-products/nord-modular-g2/specifications/)
- [G2 USB protocol reference](https://github.com/JanBurp/NordModularG2-Editor/blob/main/docs/technical/usb-protocol.md)
- [G2 patch format reference](https://github.com/JanBurp/NordModularG2-Editor/blob/main/docs/technical/patch-format.md)

## Nord Modular G1

In **Settings → Adapters**, select both directions of the G1’s dedicated PC MIDI connection and click **Connect G1**. Grant MIDI SysEx access if prompted. Open the parameter editor, choose **Nord G1**, and select the slot. Studio Grid reads the slot automatically. Use the lane dropdowns to choose parameters from the Poly Voice and Common Voice groups. Edits received from the G1 update the lane’s default. Studio Grid also checks for changes that the device does not broadcast. With **G1-Emu PC Port**, these checks run during playback too. On physical G1 ports, automatic checks run while stopped. The refresh icon rereads the slot while stopped.

All four lanes can send parameter locks through the PC MIDI output. Notes use the track’s MIDI output and channel. When a lock accompanies a note, the editor message and the note use the same MIDI timestamp. Stop playback to restore modified parameters, or clear a lane to restore its default and remove the assignment. Studio Grid suspends writes when the patch context changes and reads the new patch before resuming eligible lanes.

- [Nord Modular editor protocol](https://nmedit.sourceforge.net/documentation/libnmprotocol.html)
- [Animatek NME editor source](https://github.com/animatek/Animatek-NME)

## Opening a set with disconnected adapters

Studio Grid prompts when a set has lanes assigned to a disconnected Nord. **Reconnect** opens adapter settings. Close Settings after connecting to continue loading. **Continue without locks** opens the set and keeps the affected lanes inactive until their adapters reconnect. Their assignments and step edits stay in the set. **Cancel** leaves the current set open.

## Ableton Live parameter discovery

Add the frozen Studio Grid Bridge Max for Live device to a Live MIDI track. Check the connection in **Settings → Adapters → Ableton Live**. [Studio Grid Bridge setup](../../bridges/max-for-live/README.md)

In the parameter setup modal, choose **Ableton Live** and select the **Live track**. For each lane, select a device first, then choose a parameter from that device. The bridge exposes devices inside rack chains. Studio Grid saves the selections with the set.

With the current bridge, Studio Grid matches the sequencer track’s MIDI output to Live tracks set to that exact input port and channel. A single exact match is preselected. If several tracks share that route, choose one from the list. A Studio Grid track with no MIDI output can browse every Live track. The Pattern Launcher defaults to Live’s Main track. Enable **Allow parameter locks to control all tracks** under **Settings → Adapters → Ableton Live** to browse the full Live Set from any lane. Saved assignments keep their existing targets.

Live’s return-send knobs appear under **Mixer Sends** in the parameter picker, labeled by return track. MIDI route matching and send targets require a device built and frozen from the current bridge source.

The lane displays the native default and range. Lock values from 0 to 127 span that range. Studio Grid sends locks and slides through the bridge and restores the current default on the next unlocked note or when you stop. Studio Grid filters feedback from its own writes before using Live’s reported changes to update the default. Live’s automation and parameter permissions can affect whether writes take effect.

Studio Grid schedules note-linked Live locks 40 ms ahead of their notes by default. From a source checkout, use `STUDIO_GRID_LIVE_LOCK_LEAD_MS=8 npm run electron` to test an 8 ms lead. The setting accepts 0–100 ms and leaves MIDI note timestamps unchanged.

When Studio Grid detects that a saved target was removed, moved, or renamed, it pauses those locks and prompts you to **Choose new target** or **Keep inactive**. Keeping the lane inactive preserves its assignment and step edits. Give the target track and device unique names so Studio Grid can verify their positions. During playback, the bridge addresses the verified Live parameter directly by its Live object ID.

## Engine API

`public/parameter-engine.js` operates on caller-supplied musical positions and opaque addresses. It accepts an adapter with `normalize(value, address)` and `write(address, value, { kind, timestamp })`. Return true from `write` only if the due write was accepted by the transport. `timestamp` is the caller's musical position where available. The engine keeps transport acceptance separate from observation.

- `register(id, address, validatedBaseline)` creates a parameter. Use null if the baseline is unavailable or unconfirmed. Generic MIDI can pass `allowWithoutBaseline` for explicit locks. Call `restore(id)` before replacing or unregistering a parameter when its old context is still valid.
- `visit(id, { step, length, hasNote, position, positionAfter, steps })` evaluates a visited step. Set `hasNote` for a new note trigger on that track. `positionAfter(distance)` translates forward step count to absolute musical position, accounting for scale, swing, and wrap. Supply a sparse map of steps with `lock` and `slide` fields.
- `sample(position)` evaluates in-progress slides. `cancel(id)` discards a slide, `suspend(id)` disables writes when context is uncertain, and `restore(id)` cancels the slide and restores a modified parameter when possible.
- `observe(id, observation)` records external feedback and invalidates write deduplication. `getState(id)` exposes the runtime state. The host owns persistence, validation, lifecycle fences, and any asynchronous readback.

`public/parameter-midi.js` provides MIDI CC normalization, parsing and byte encoding. Its transport is injected. Web MIDI supplies complete messages. Generic MIDI CC locks and their paired notes share a Web MIDI timestamp, with the lock submitted first. Notes with explicit microtiming retain their own timestamps. Slide intermediates share a paced budget of 125 updates per second per MIDI output. Each sample uses the current slide value, so the app does not queue older intermediate values. Boundary and restoration traffic may still arrive in bursts on a shared physical connection.

## Hardware verification

### Measure lock and note timing

From a source checkout, run `npm start | tee /tmp/studio-grid-locks.log` and open `http://localhost:3000/?lockTrace` in a Web MIDI-capable browser. Use one Studio Grid output window. Play the test pattern, stop, and run `node tests/manual/summarize-lock-trace.mjs /tmp/studio-grid-locks.log`. The summary reports the last G2 write per paired note, late sends, incomplete G2 batches, p50, p95 and p99 timing differences, and peak MIDI bytes scheduled in any 10 ms window per port. Renderer and server trace records use the host's monotonic clock with a common time origin. `midi-submit` reports Web MIDI submission and its timestamp. G2 and OSC completion records report host transport completion. Feedback can corroborate an update, while the audio recording establishes when it took effect.

### Repeatable G2 and Live regression checks

Run `npm run test:locks:e2e` to start an isolated Studio Grid server and play test sets over its normal WebSocket connection. The runner simulates the G2 USB helper and runs the Max for Live bridge scripts against a simulated Live API. It tests four lanes per adapter simultaneously at 120 and 180 BPM, verifies device values against scheduled note attacks, checks lock-only slides and restores defaults on Stop. It also reloads the same assignments between runs. It uses local sockets and requires no hardware, DAW, browser, or manual capture. The normal CI test command and `npm run test:locks` also run this check.

### Parameter lock load tests

The load runner sends four new lock values on every sixteenth note on up to eight tracks. It reports late, missing, and incorrect values against the scheduled note deadlines, along with p50, p95, p99, and worst-case timing. The default profile sends 1,024 locks at 240 BPM. Live runs also collect parameter observer feedback and query the final and restored values. Simulated G2 runs measure when the helper applies each value and read back the patch after Stop. Exit code 1 means a timing, delivery, or restoration check failed. Exit code 2 means the run could not complete.

```sh
npm run --silent locks:load
npm run --silent locks:load -- --adapter live --latency-ms 80
npm run --silent locks:load -- --adapter g2 --tracks 8 --bpm 240
```

To run against a real Live Set, open it with Studio Grid Bridge active and pass `--live-targets` with a JSON array containing one entry per Studio Grid track. Each entry names a Live track, its device, and four writable parameters. Use a test Set because it receives temporary parameter changes. The runner reads the original values and verifies restoration on Stop. Choose parameters that can represent a different value on every test step.

```json
[{"track":"Load Test","device":"Test Rack","parameters":["Macro 1","Macro 2","Macro 3","Macro 4"]}]
```

```sh
npm run --silent locks:load -- --live-targets /tmp/live-targets.json --tracks 1 --lead-ms 40
```

On real Live runs, timing measures when feedback reaches Studio Grid's normal Live parameter observer. The report also shows time from submitting a write to receiving the batch reply and time from submitting it to receiving its matching observer feedback. The runner uses scheduled note deadlines as its reference and sends no MIDI notes to Live. Actual audio onset timing requires an audio measurement.

For a physical G2, build the macOS helper with `npm run g2:build` and pass `--g2-targets`. The JSON contains one entry per sequencer track. Number the slots A through D from 0 to 3, and specify four `[area, module ID, parameter index]` addresses per entry. Use test patches because the runner temporarily writes their current variation. Each address needs a known native range with enough distinct values for the requested steps.

```json
[{"slot":0,"parameters":[[1,7,1],[1,7,2],[1,7,3],[1,7,4]]}]
```

```sh
npm run --silent locks:load -- --adapter g2 --g2-targets /tmp/g2-targets.json --tracks 1 --bpm 120
```

The G2 sends no acknowledgement for an individual parameter write. The report compares USB completion times with scheduled note deadlines, checks the final values by reading the patches, and verifies restoration with a fresh USB connection. It sends no MIDI notes to the G2.

### Manual hardware traces

Use a fresh trace file for each hardware run. Keep one adapter and one sequencer track active. For a **notes** run, start at 120 BPM with a note on every step and alternate two distinct values on every tested lane, with slides off. Choose lock values that differ from the starting defaults. Capture at least 32 attacks, including the first after transport starts. Repeat with four lanes and at the tempos and clock sources you use. This pattern expects every note to receive one new boundary write per lane.

```sh
npm run locks:trace -- --adapter g2 --lanes 4 /tmp/g2-48ms.log
npm run locks:trace -- --adapter live --lanes 4 /tmp/live-40ms.log /tmp/live-20ms.log
```

The notes check fails on missing MIDI submissions, incomplete or skipped lock batches, writes that complete after their note deadline, and lost trace records. Each capture gets its own result, and the command exits nonzero if any fail. Use `--samples` to set the required attack count and `--budget-ms` to set the maximum lateness beyond the scheduled note. A negative offset means the final write completed ahead of the note. For G2, the report also shows queue time and USB helper time. For Live, write time includes the bridge's reply.

For a **slides** run, use a lock-only pattern with two distant locks on a wide-range parameter. Enable Slide on both locks so the sweep repeats in both directions. Use one lane first. Set the largest acceptable gap between completed intermediate writes. The example uses 22 ms as a trial budget, close to the observed 20 ms median of a single-parameter G2 editor sweep. This budget is a test target.

```sh
npm run locks:trace -- --adapter g2 --mode slides --samples 32 --budget-ms 22 /tmp/g2-slide.log
```

The slides check requires that many measured intervals on every tested lane. It also reports skipped samples by reason. Use the same command with `--adapter live` for the Live bridge. Compare equal-length runs with the same patch or Live Set. For note timing, sweep the configured lead and record audio alongside MIDI. Choose the smallest lead that passes the trace check and gives consistent attacks without changing the preceding tails more than you can accept. G2 USB completion and Live bridge replies are host-side timing measurements. Use the audio to confirm when the synth or device applied the lock.

### Audio verification

1. Start with an unmodified G2 patch. Choose one audible parameter and alternate between two values on consecutive notes. Record the MIDI and audio returns on the same timeline. Capture an unlocked run and a locked run at 120 BPM. Use the same patch, note pattern and audio settings for both.
2. Record several hundred attacks per run. Compare wrong attacks, the preceding note's tail, and onset jitter. Repeat with short and long releases, a chord, microtiming, and more locks. Repeat at 60 and 180 BPM when measuring a timing limit. Separate G2 slot and variation results.
3. Repeat with a Generic MIDI destination, separating DIN from virtual MIDI. For Live OSC, use a test Live Set, note the instrument and audio buffer size, and record its MIDI and instrument output. Keep the note and lock deadlines aligned for this baseline.
4. Compare the trace with the audio. Check whether late USB writes coincide with patch reads or superseded boundaries. For MIDI, peak bytes indicate a scheduled burst; they do not measure wire arrival. For Live, UDP completion indicates delivery to the local socket, and parameter feedback can arrive at a different time from audio application. Use the findings to decide whether a separate destination timing adjustment is warranted.

### Check Generic MIDI behavior

1. Connect a MIDI output and, optionally, an appropriate feedback input. Use a known ordinary CC with an instrument display or an audible effect, and record the MIDI output trace.
2. Confirm a known default on the instrument. Program two lock values, flag the first as a slide, and leave all note steps empty. Verify the values and the slide on the instrument. Repeat with the two locks on opposite sides of a pattern wrap.
3. Stop mid-slide. Verify the instrument returns to the default and the trace shows no later slide messages. Change the instrument control externally and check that feedback displays the new observation while the saved default stays the same.
4. Repeat with four assignments on a track. Switch the displayed lane and check that every mapped CC continues in the trace. Repeat with notes and clock on the same output and record the timing.
