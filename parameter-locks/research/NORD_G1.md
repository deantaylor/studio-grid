# Nord Modular G1 — research only
Status: existing editor implementations establish feasibility of editor-style communication; no hardware tests performed. Medium/high relative complexity.
- The G1 uses a dedicated bidirectional MIDI PC/editor connection; keep it distinct from performance MIDI ports. Investigate actual model/OS and port availability. Do not assume G2 USB messages apply.
- Animatek NME is a modern JUCE/C++ G1 editor, with SysEx monitoring, patch editing and bank management. Its repository declares GPL-3.0. Original Nomad/NMEdit Java source is also available. g2ools parses G1 patch files but a file parser alone is not live device access.
- Suggested next adapter: connect via editor port, obtain loaded patch/module list and parameter cache; address by device, slot, patch topology, area/module and parameter index; send selective parameter updates using editor protocol. Confirm feedback, readback and context invalidation. Do not copy GPL code into a differently licensed host without review.
- Exact handshake, packet framing, parameter opcodes and source function locations not yet audited. Full dump vs current unsaved edits, coexistence with original editor, and safe request rates remain unverified. No claim that every parameter is readable or writable individually.
## Validation
Use spare patch, both PC MIDI directions, record handshake; read a value, change it on hardware/editor without saving, reread, write a new value, verify and restore. Change patch and ensure old IDs are rejected. Test performance MIDI concurrently. No firmware changes needed.
## References
https://github.com/animatek/Animatek-NME
https://github.com/wesen/nmedit
https://nmedit.sourceforge.net/
https://github.com/msg/g2ools (GPL-2.0-or-later)
https://animatek.net/animatek-nme-eng/

## Required scope
As with G2, the goal is editor-level enumeration of all supported editable parameters in the loaded patch, not just MIDI-assigned controls. Provide slot/patch > module > parameter discovery, native values/ranges, selective writes and restoration without requiring CC assignments or reloading the patch. Test an unassigned parameter changed without saving and verify read/write/restore against the editor. Document any inaccessible parameters and realtime limitations.
