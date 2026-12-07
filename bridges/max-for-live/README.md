# Studio Grid Bridge for Max for Live

Use one [Studio Grid Bridge device](studiogrid_bridge.amxd) per Live Set. The frozen device exposes Live parameters from regular tracks, return tracks, and the master track, including devices inside racks. Live parameters with active automation or editing disabled appear in the catalog with a disabled selection.

1. Save `studiogrid_bridge.amxd` under **User Library → Presets** in Ableton Live.
2. In your Live Set, create a dedicated MIDI track for the bridge. Drag the device from the User Library onto that track and leave it enabled.
3. When the device says **Listening on localhost**, stop Studio Grid playback and choose **Reconnect** under **Settings → Adapters → Ableton Live**. Open the **Ableton Live** parameter editor to browse devices and assign parameter locks.

The bridge listens on localhost UDP port 11002. If the device reports that the port is already in use, check for another instance of the bridge in an open Live Set.

To edit the device, open it in Max and unfreeze it. The JavaScript sources are in this folder. Freeze and save the device in Max before distributing it. [Cycling ’74 instructions for freezing a Max for Live device](https://docs.cycling74.com/userguide/m4l/live_freezing/)
