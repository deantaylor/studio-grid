# Elektron Machinedrum — research only
Status: official OS 1.63 manual documents kit/pattern and status queries; live edit buffer behavior unverified. Medium complexity for CC + kit parsing; higher for full state and firmware variants.
## Documented wire commands (hex)
Prefix F0 00 20 3C 02 00, suffix F7. Between them:
- 70 02: query current kit number; 72 02 kk: response.
- 70 04: query current pattern number; 72 04 pp: response.
- 53 kk: kit request (00..3F); 52 ...: kit dump.
- 68 pp: pattern request; 67 ...: pattern dump.
- 62 aa vv: selective LFO setting; aa=(LFO number << 3)|parameter index; consult manual for semantics before use.
Status requests identify slots, not live individual parameter values. Do not send load/save/receive-position commands for baseline acquisition. Kit and pattern contain different state; parameter locks can override kit values during playback. Use official CC table for track/machine/effect writes; validate base channel and mapping. No assumption of universal individual SysEx getter.
## Existing implementations
MCL MegaCommand firmware is a relevant working controller/sequencer. Study kit serialization, CC mapping, status queries and firmware-specific code. Repository includes license; exact terms not verified here. MDX is a separate firmware project with its own format documentation: do not require or assume custom firmware. Audit exact source locations, packing, checksum, versions and license before copying code.
## Crucial hardware test
On spare kit, capture dump A. Adjust one parameter without saving, request same kit again -> B. Compare decoded target value; then send a known CC and request C. If B/C do not reflect current edits, saved kit cannot establish reliable live baseline. Test kit change, pattern locks, effects, and hardware MIDI feedback. Restore selectively via CC, not kit reload; confirm no unrelated changes. Record OS, model, base channel and raw responses. Test stock OS first.
## Sources
https://www.elektron.se/wp-content/uploads/2024/09/machinedrum_manual_OS1.63.pdf (Appendix B/C, parameter locks/slides)
https://github.com/jmamma/MCL
https://jmamma.github.io/MCL/sections/midi-setup.html
https://github.com/jmamma/MDX (separate firmware)
