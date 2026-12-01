# Studio Grid Bridge for Max for Live

The experimental `.amxd` was withdrawn after it crashed Live 12.4.16. Remove copies of that build from Live Sets and user device libraries. The bridge remains development source until a Max-authored device has passed a smoke test inside Live.

The crash occurred in Max’s project search-path loader before the bridge started. The patch source omits the incomplete project metadata that triggered that code path. Build a replacement with Max’s native Save and Freeze workflow starting from a fresh Max MIDI Effect in a disposable Live Set. Verify it loads, opens the localhost listener, responds to **Connect Max for Live**, passes MIDI, and survives saving and reopening the test Set before publishing it.

The patch source and scripts are retained here. The automated tests verify MIDI-through wiring and exercise discovery and temporary parameter writes through a simulated Live API.

- [Cycling ’74 instructions for freezing a Max for Live device](https://docs.cycling74.com/userguide/m4l/live_freezing/)
- [Ableton’s guide to recovering a Set after a crash](https://help.ableton.com/hc/en-us/articles/115001878844-Recovering-a-Set-manually-after-a-crash)
