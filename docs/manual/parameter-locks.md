# Parameter locks

Expand the strip with the chevron below the grid. The four numbered squares select the lane you see. Assigned lanes are bright, the visible lane is highlighted, and empty lanes are dim. All assigned lanes run together. Open **…**, choose an adapter, and use the dropdown on each numbered row to assign a parameter. Use **×** to clear a row and **Save** to apply your edits. All four Generic MIDI lanes share the track’s existing MIDI output and channel. After changing either setting on the track, confirm the lane defaults for the new destination.

Hold Cmd (Ctrl off macOS) and drag vertically on a column to set an absolute value. Cmd-click removes the lock. Right-click a column and choose **Slide** to glide from that lock to the next lock in the lane, including across a pattern loop. Locks use the track’s color, and light grey shows the saved default on unlocked steps. A slow fade marks the lock where a slide starts. The full light column is the playhead. A mark in the track’s color at the bottom indicates an explicit zero.

## Pattern Launcher

Expand the same strip in the Pattern Launcher to edit four global lanes. Select a lane number, then choose its adapter and destination above the rows. Generic MIDI lanes have their own **MIDI out** and **Channel**. Nord and Ableton Live lanes use their usual parameter pickers.

All four lanes run together on a 16-step loop on the main transport. The loop continues when you switch views or launch a track pattern. An empty launcher step holds the last value. Stop restores the defaults of the parameters the sequencer changed. Lane destinations and locks are saved with the set.

## Defaults and MIDI Learn

Select the lane number and expand **MIDI options**. With playback stopped, click **MIDI Learn** and move a control that sends MIDI CC. Studio Grid records the first CC it hears along with its input port and channel. **Capture observed value** becomes available after learning. It copies that value into the default field for you to review.

For an Ableton control or another destination that sends no feedback, select its **MIDI CC** and enter its **Default**. During playback, click **Save**. The next unlocked note uses the new default, and active locks and slides continue. While stopped, **Save** sends the value immediately through the track’s output and reports whether Web MIDI accepted the CC. With MIDI logging enabled, the console lists the output port, channel, CC, and value for each accepted CC send.

Incoming CC changes leave the default intact. A saved default needs confirmation in a new session. **Refresh default** fills the saved value for explicit confirmation against the device. Generic MIDI CC offers no standard query for an instrument’s current value.

On an unlocked note trigger, the lane restores its default if the value has changed. Rests and held continuations of a note keep the previous value. Locks still play on steps without notes, and active slides continue through intervening steps. Stop restores parameters the sequencer left changed. If a disconnected output or a known program change prevents a safe restore, check the instrument and confirm a default before resuming. Generic MIDI cannot detect every patch or state change. On the learned input, an identical external message within the short echo window may be indistinguishable from an outgoing echo.

## Nord Modular G2

Connect the G2’s editor USB port to the Mac. From a source checkout, run `npm run g2:build` with the Xcode command-line tools installed, then launch Studio Grid locally. Open **Settings → Adapters** and click **Connect G2** to grant Studio Grid access to the editor port. Open the parameter editor, choose **Nord G2**, and select slot **A–D**. The four lanes share that slot for parameter playback. Notes continue to use the track’s MIDI output and channel.

Select a lane and choose a **Parameter** by area and module in the dropdown. It lists Voice modules, FX modules, and Patch settings. USB playback can address parameters without assigned MIDI CCs. Module labels come from the patch where available. The picker disables parameters whose native ranges or active variation values are unavailable. Click **Save** to apply your edits. Changing the adapter or slot clears the draft assignments for that destination. **Cancel** discards the draft. Stored step locks stay in their lanes.

Studio Grid reads the selected slot automatically and keeps checking its active variation. You can connect, switch adapters or slots, and assign or clear lanes while the clock runs. Edits made on the G2 or through its editor update the lane’s default when Studio Grid can read them over USB. Locks and slides use the parameter’s native range and leave the default intact. Stop, clearing a lane, or switching its destination restores the latest default if the patch is still the same. Reassign a lane if the patch layout changed. The USB bridge can coalesce queued updates if it falls behind.

Studio Grid opens one USB connection for the session and uses it for playback and patch reads. Stopping the clock leaves the connection open. Click **Disconnect G2** to release it. Each lock writes only its addressed parameter in the slot and variation. Patch discovery is read-only. Studio Grid submits due G2 locks on the host before forwarding the step’s MIDI events to the renderer. The notes follow the sequencer clock independently, so a busy USB connection can still delay a lock after its note.

Use **Inspect patch** to view values across variations in the track’s slot. Select a parameter with a known range, enter a different value, and click **Test & Restore** for a temporary write that Studio Grid reads back and reverses. Use a parameter that playback is not currently controlling. The USB connection is exclusive. Click **Disconnect G2** before using another USB editor, then reconnect to pick up its edits. Front-panel edits still update the default while Studio Grid is connected.

- [Nord Modular G2 specifications](https://www.nordkeyboards.com/legacy-products/nord-modular-g2/specifications/)
- [G2 USB protocol reference](https://github.com/JanBurp/NordModularG2-Editor/blob/main/docs/technical/usb-protocol.md)
- [G2 patch format reference](https://github.com/JanBurp/NordModularG2-Editor/blob/main/docs/technical/patch-format.md)

## Nord Modular G1

In **Settings → Adapters**, select both directions of the G1’s dedicated PC MIDI connection and click **Connect G1**. Grant MIDI SysEx access if prompted. Open the parameter editor, choose **Nord G1**, and select the slot. Studio Grid reads the slot automatically. Use the lane dropdowns to choose parameters from the Poly Voice and Common Voice groups. Edits received from the G1 update the lane’s default. Studio Grid also checks for changes that the device does not broadcast. With **G1-Emu PC Port**, these checks run during playback too. On physical G1 ports, automatic checks run while stopped. The refresh icon rereads the slot while stopped.

All four lanes can send parameter locks through the PC MIDI output. Notes use the track’s MIDI output and channel. Stop playback to restore modified parameters, or clear a lane to restore its default and remove the assignment. Studio Grid suspends writes when the patch context changes and reads the new patch before resuming eligible lanes.

- [Nord Modular editor protocol](https://nmedit.sourceforge.net/documentation/libnmprotocol.html)
- [Animatek NME editor source](https://github.com/animatek/Animatek-NME)

## Opening a set with disconnected adapters

Studio Grid prompts when a set has lanes assigned to a disconnected Nord. **Reconnect** opens adapter settings. Close Settings after connecting to continue loading. **Continue without locks** opens the set and keeps the affected lanes inactive until their adapters reconnect. Their assignments and step edits stay in the set. **Cancel** leaves the current set open.

## Ableton Live parameter discovery

The experimental Max for Live device was withdrawn after a startup crash. [Bridge status](../../bridges/max-for-live/README.md)

Enable the AbletonOSC control surface once in Live. Studio Grid detects it automatically on localhost and shows its status in **Settings → Adapters**. In the parameter setup modal, choose **Ableton Live**, select the **Live track**, then select a device parameter for each lane. The browser supports top-level devices and saves the selections with the set.

The lane displays the native default and range. Lock values from 0 to 127 span that range. Studio Grid sends locks and slides through OSC and restores the current default on the next unlocked note or when you stop. Edits received from Live update the default. Live’s automation and parameter permissions can affect whether writes take effect.

When a saved target is removed, moved, or renamed, Studio Grid pauses its locks and prompts you to **Choose new target** or **Keep inactive**. Keeping the lane inactive preserves its assignment and step edits. Give the target track and device unique names so Studio Grid can verify their positions. AbletonOSC addresses targets by index. Studio Grid checks their identities in the background, so a change can take a fraction of a second to detect.

- [AbletonOSC installation and API](https://github.com/ideoforms/AbletonOSC)

## Engine API

`public/parameter-engine.js` operates on caller-supplied musical positions and opaque addresses. It accepts an adapter with `normalize(value, address)` and `write(address, value, { kind, timestamp })`. Return true from `write` only if the due write was accepted by the transport. `timestamp` is the caller's musical position where available. The engine keeps transport acceptance separate from observation.

- `register(id, address, validatedBaseline)` creates a parameter. Use null if the baseline is unavailable or unconfirmed. Call `restore(id)` before replacing or unregistering a parameter when its old context is still valid.
- `visit(id, { step, length, hasNote, position, positionAfter, steps })` evaluates a visited step. Set `hasNote` for a new note trigger on that track. `positionAfter(distance)` translates forward step count to absolute musical position, accounting for scale, swing, and wrap. Supply a sparse map of steps with `lock` and `slide` fields.
- `sample(position)` evaluates in-progress slides. `cancel(id)` discards a slide, `suspend(id)` disables writes when context is uncertain, and `restore(id)` cancels the slide and restores a modified parameter when possible.
- `observe(id, observation)` records external feedback and invalidates write deduplication. `getState(id)` exposes the runtime state. The host owns persistence, validation, lifecycle fences, and any asynchronous readback.

`public/parameter-midi.js` provides MIDI CC normalization, parsing and byte encoding. Its transport is injected. Web MIDI supplies complete messages. Studio Grid submits MIDI CC locks first and uses the same Web MIDI timestamp for notes at that step boundary. Notes with explicit microtiming retain their own timestamps. Slide intermediates are limited to 25 updates per second per lane and 125 per second per output. Late intermediates are coalesced. Boundary and restoration traffic may still arrive in bursts on a shared physical connection.

## Hardware verification

1. Connect a MIDI output and, optionally, an appropriate feedback input. Use a known ordinary CC with an instrument display or an audible effect, and record the MIDI output trace.
2. Confirm a known default on the instrument. Program two lock values, flag the first as a slide, and leave all note steps empty. Verify the values and the slide on the instrument. Repeat with the two locks on opposite sides of a pattern wrap.
3. Stop mid-slide. Verify the instrument returns to the default and the trace shows no later slide messages. Change the instrument control externally and check that feedback displays the new observation while the saved default stays the same.
4. Repeat with four assignments on a track. Switch the displayed lane and check that every mapped CC continues in the trace. Repeat with notes and clock on the same output and record the timing.
