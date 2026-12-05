# Ableton Live — research only
Studio Grid connects to Live through the Studio Grid Bridge for Max for Live and uses explicit Live track selection in the parameter setup modal. The candidate evaluation and routing investigation below are historical.
Status: external parameter read/write and subscriptions documented in existing software; no local Live testing. Likely low/medium complexity with existing bridge.
## Preferred candidate: AbletonOSC
Existing MIDI Remote Script exposes Live Object Model through OSC. No need to develop Max for Live bridge first if installed version meets needs. Check supported Live versions, repository license (not audited here), install instructions and local security/port configuration. Use localhost by default; confirm whether script binds other interfaces.
Example OSC addresses and arguments (zero-based indices, not MIDI CC):
- /live/device/get/num_parameters track device
- /live/device/get/parameters/value track device
- /live/device/get/parameters/min track device
- /live/device/get/parameters/max track device
- /live/device/get/parameters/is_quantized track device
- /live/device/get/parameter/value track device parameter
- /live/device/set/parameter/value track device parameter value
- /live/device/start_listen/parameter/value track device parameter
Use documented stop-listen counterpart, response correlation and timeouts. Enumerate tracks/devices via README. Values are native floats/ranges, not universal 0..1. Indices can change on device reorder/delete; invalidate and rediscover rather than writing to stale addresses.
## Alternative: Max for Live
Official Live Object Model DeviceParameter exposes value, min/max, name, quantization, state and automation state. Max live.path/live.object/live.observer can resolve, get/set and observe exposed parameters. A custom bridge may give better identity/control but adds installation/development dependencies and requires Max for Live availability. Ordinary MIDI remote mappings remain fallback, not automatic introspection.
## Validation
Read value of a safe nonautomated parameter; write, observe and restore exact baseline. Repeat on third-party plugin, rack nested device and quantized parameter. Test automation/modulation, device reorder and Set change. Do not silently override automation or re-enable it globally. Check bridge latency and listener cleanup. No claim of access to every plugin parameter or effective DSP-modulated value.
## Sources
https://github.com/ideoforms/AbletonOSC
https://docs.cycling74.com/apiref/lom/deviceparameter/

## Required routing-aware parameter browser
The sequencer already knows its output port and MIDI channel. Reuse these to identify the corresponding receiving Live track; avoid requiring the user to enter routing twice. Once resolved, show only the selected track’s devices and exposed parameters: Device > Parameter (include supported nested rack chains, with a chain path to distinguish duplicates). Read the current native parameter value automatically on assignment/baseline capture. Writes use the bridge’s native parameter API, not mandatory CC mappings. Do not list unrelated tracks, return tracks or master devices in this browser.

### Discovery and ambiguity handling
1. Enumerate Live MIDI tracks and inspect `input_routing_type`, `input_routing_channel`, and their available routing lists through the Live Object Model. These expose routing descriptors including display names and identifiers. AbletonOSC documents routing-related queries; verify the installed version exposes **current** routing, not just available choices, and returns enough identity information. Extend the bridge or use Max for Live if necessary.
2. Match host output endpoint to Live input source (virtual MIDI bus or physical MIDI endpoint) and channel. Normalize naming conservatively; identifiers across applications are not necessarily comparable. Support an explicit remembered endpoint mapping if names/IDs differ. Never infer routing solely from track name, track order or MIDI activity.
3. Prefer a unique verified direct port/channel match. Treat All Ins/All Channels as broader candidates; if more than one track can receive the stream, present matching track names and routing for explicit selection, even if one match is more specific. If none can be resolved, provide manual track association and indicate it is unverified. Monitor/arm and internal MIDI routing affect actual reception; direct-input matching alone does not prove a note reaches a device. Investigate downstream routing separately rather than silently assuming it.
4. After selection, enumerate only that track’s device tree and parameters; preserve device/chain identity, parameter type/range, write capability and baseline provenance. Use native values; display formatted units if available. Device indices alone are not stable identities.
5. Observe routing, topology and Set changes where supported, otherwise refresh/poll asynchronously. If selected track/device is removed, route changes or identity cannot be verified, suspend affected writes and require explicit rebind; do not reuse old indices or baselines for another destination. Never modify Live routing automatically.

### Additional validation
- Host virtual bus A channel 3, Live tracks Bass (A/3), Pad (A/4), Drums (B/3): resolve Bass, expose only Bass devices. Select device then parameter; read/write/restore without CC mapping.
- Add another matching track or an All Ins/All Channels track: report ambiguity and require selection; no automatic multi-track writes.
- Rename/reorder tracks or devices, change input routing, remove a device, load another Set: verify identity or invalidate before further writes/restores. Test port-name mismatch, disconnection, rack nesting and manual fallback.
- Measure actual API latency, slide throughput and timing alongside MIDI playback; no claim of sample-accurate OSC/LOM delivery.

Additional sources:
https://docs.cycling74.com/apiref/lom/track/ (routing descriptors and track devices)
https://www.ableton.com/en/manual/routing-and-i-o/ (input routing and monitoring)
https://github.com/ideoforms/AbletonOSC/blob/master/README.md (routing and device API; verify version-specific coverage)
