# Studio Grid Bridge for Max for Live

Use one Studio Grid Bridge MIDI Effect per Live Set. It passes incoming MIDI through and exposes Live API device parameters from regular tracks, return tracks, and the master track. The catalog includes devices inside rack chains. Studio Grid reads parameters in pages when you open the parameter picker. During playback it writes only to assigned parameters and listens for their value changes. The device built from the current source also tells Studio Grid when tracks, devices, or rack chains change, so the picker can refresh and saved assignments can be rechecked. Live parameters with active automation or editing disabled appear in the catalog with a disabled selection.

Studio Grid connects to Live through the bridge on localhost UDP port 11002. After loading the device, stop Studio Grid playback and choose **Reconnect** under **Settings → Adapters → Ableton Live**. Continue to assign locks through the existing **Ableton Live** parameter editor.

The current source exposes each MIDI track’s input route and its mixer sends. Rebuild and freeze the device to use MIDI route matching and assign sends as parameter-lock targets.

## Use the native device

Add the repo’s frozen [Studio Grid Bridge.amxd](<Studio Grid Bridge.amxd>) to a Live MIDI track. The device bundles its original v2 scripts and can be loaded on its own. Studio Grid limits outstanding playback writes when using this device. Build and freeze the current source to batch simultaneous lock writes, refresh tracks and devices automatically, read only the assigned parameter when binding, and show Live-formatted default values. In Live, the frozen device was verified to start its localhost listener, expose the track catalog, and acknowledge a same-value write with feedback. A Live Set save and reopen has yet to be verified.

If Live lists tracks but times out when you select one, reload the bridge from this file. An older copy of `studio-grid-network.js` in the Max project’s `code` folder can answer the handshake while dropping device and parameter requests.

## Build the device in Max

Keep `Studio Grid Bridge.maxpat`, `studio-grid-live.js`, `studio-grid-network.js`, and `package.json` in the same folder.

1. In a disposable Live Set, add a fresh **Max MIDI Effect** to a MIDI track and open it in Max. Open the source patch separately in Max and replace the MIDI Effect template’s objects and connections with the source patch’s contents.
2. Save the MIDI Effect as `Studio Grid Bridge.amxd` into the source folder from Max. Confirm the two scripts resolve from that folder. Freeze and save the device in Max to bundle its dependencies.
3. In Live, check that the device status says **Listening on localhost**. Connect from Studio Grid, browse a track, and try a parameter change on a disposable device. Save and reopen the test Set and confirm the bridge reconnects.

The earlier experimental binary crashed Live 12.4.16 in the project search-path loader. Use the source and Max's native Save and Freeze workflow for this build. Verify a frozen device by reopening a disposable Set before distributing it without its companion files.

- [Cycling ’74 instructions for freezing a Max for Live device](https://docs.cycling74.com/userguide/m4l/live_freezing/)
