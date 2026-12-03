# Studio Grid Bridge with batched writes

This unfrozen Max for Live MIDI Effect uses the companion JavaScript files in this folder. Keep the four device files together. Open `Studio Grid Bridge.amxd` on a dedicated empty MIDI track because this native patch has no MIDI pass-through. Run one Studio Grid Bridge per Live Set.

To make a standalone device, open the effect in Max, confirm both scripts resolve from this folder, then freeze and save it. To use the version of the patch with MIDI pass-through, see the source and build instructions in the parent directory.

Batched playback requires the matching Studio Grid app changes. After loading the device, reconnect Studio Grid to Live under Settings → Adapters → Ableton Live.
