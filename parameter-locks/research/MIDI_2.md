# MIDI 2.0 — future research only
MIDI-CI is bidirectional capability inquiry; Property Exchange allows resource discovery and structured data access carried by SysEx. UMP and high-resolution channel voice are distinct from Property Exchange. Do not assume every MIDI 2.0 device supports PE, every resource, or universal arbitrary parameter access.
Future adapter: discover MIDI-CI peers/capabilities; negotiate supported PE, query ResourceList, inspect GET/SET/subscription support per resource; parse resource payloads and native ranges; map addresses to generic parameter IDs. Controller resources can describe mappings; discover actual value access and state support separately. Handle chunking, request correlation, timeouts, resource change notifications and device identity. Native snapshots optional. No need to add UMP transport to first pass.
## Sources
https://midi.org/midi-ci-specification
https://midi.org/midi-2-0-property-exchange
https://midi.org/common-rules-for-midi-ci-property-exchange
https://midi.org/midi-ci-property-exchange-controller-resources
https://midi.org/midi-2-0-core-specification-collection
