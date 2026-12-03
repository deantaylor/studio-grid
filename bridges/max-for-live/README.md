# Studio Grid Bridge for Max for Live

Use one Studio Grid Bridge MIDI Effect per Live Set. It passes incoming MIDI through and exposes Live API device parameters from regular tracks, return tracks, and the master track. The catalog includes devices inside rack chains. Studio Grid reads parameters in pages when you open the parameter picker. During playback it writes only to assigned parameters and listens for their value changes. The device built from the current source also tells Studio Grid when tracks, devices, or rack chains change, so the picker can refresh and saved assignments can be rechecked. Live parameters with active automation or editing disabled appear in the catalog with a disabled selection.

The bridge listens on localhost UDP port 11002. Studio Grid prefers it when connecting to Live and falls back to AbletonOSC when the device is unavailable. After loading the device, stop Studio Grid playback and choose **Reconnect** under **Settings → Adapters → Ableton Live**. Continue to assign locks through the existing **Ableton Live** parameter editor.

## Use the native device

Add the frozen `Studio Grid Bridge.amxd` to a Live MIDI track. The bundled frozen device contains the original v2 scripts and works with the quieter Studio Grid playback path. Studio Grid also limits outstanding playback writes when using that device. Build and freeze the current source to batch simultaneous lock writes, enable automatic track and device refresh, and read only the assigned parameter when binding. In Live, the frozen device was verified to start its localhost listener, expose the track catalog, and acknowledge a same-value write with feedback. A Live Set save and reopen has yet to be verified.

## Build the device in Max

Keep `Studio Grid Bridge.maxpat`, `studio-grid-live.js`, `studio-grid-network.js`, and `package.json` in the same folder.

1. In a disposable Live Set, add a fresh **Max MIDI Effect** to a MIDI track and open it in Max. Open the source patch separately in Max and replace the MIDI Effect template’s objects and connections with the source patch’s contents.
2. Save the MIDI Effect as `Studio Grid Bridge.amxd` into the source folder from Max. Confirm the two scripts resolve from that folder. Freeze and save the device in Max to bundle its dependencies.
3. In Live, check that the device status says **Listening on localhost**. Connect from Studio Grid, browse a track, and try a parameter change on a disposable device. Save and reopen the test Set and confirm the bridge reconnects.

The earlier experimental binary crashed Live 12.4.16 in the project search-path loader. Use the source and Max's native Save and Freeze workflow for this build. Verify a frozen device by reopening a disposable Set before distributing it without its companion files.

- [Cycling ’74 instructions for freezing a Max for Live device](https://docs.cycling74.com/userguide/m4l/live_freezing/)
