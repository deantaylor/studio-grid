import { createHash } from "node:crypto";
import { nordG2Modules } from "./nord-g2-modules.js";

// The G2 patch stream uses typed, length-prefixed sections with MSB-first fields.
const AREAS = ["FX", "Voice", "Patch"];
const PATCH_RANGES = {
  1: Array.from({ length: 16 }, (_, index) => [0, index < 8 ? 127 : 1]),
  2: [[0, 127], [0, 1]]
};
const PATCH_GROUPS = {
  1: ["Morph controls", ["Wheel", "Velocity", "Keyboard", "Aftertouch", "Sustain pedal", "Control pedal", "Pitch stick", "Global wheel", ...Array.from({ length: 8 }, (_, n) => `Morph ${n + 1} mode`)]],
  2: ["Output", ["Level", "Mute"]],
  3: ["Glide", ["Mode", "Time"]],
  4: ["Pitch bend", ["Enabled", "Range"]],
  5: ["Vibrato", ["Mode", "Depth", "Rate"]],
  6: ["Arpeggiator", ["Enabled", "Rate", "Direction", "Octaves"]],
  7: ["Keyboard", ["Octave shift", "Sustain"]]
};

function bits(bytes) {
  let offset = 0;
  return (width) => {
    if (offset + width > bytes.length * 8) throw new Error("Truncated Nord G2 patch section.");
    let value = 0;
    for (let bit = 0; bit < width; bit++, offset++) {
      value = value * 2 + ((bytes[offset >> 3] >> (7 - (offset & 7))) & 1);
    }
    return value;
  };
}

function readNames(bytes, target) {
  if (bytes.length < 2) throw new Error("Truncated Nord G2 module names.");
  for (let entry = 0, offset = 2; entry < bytes[1]; entry++) {
    if (offset >= bytes.length) throw new Error("Truncated Nord G2 module name.");
    const id = bytes[offset++];
    const limit = Math.min(offset + 16, bytes.length);
    let end = offset;
    while (end < limit && bytes[end] !== 0) end++;
    target.set(id, bytes.toString("latin1", offset, end).trim());
    offset = end < limit ? end + 1 : end;
  }
}

export function parseNordG2Patch(sections) {
  const modules = AREAS.map(() => new Map());
  const names = AREAS.map(() => new Map());
  const parameters = AREAS.map(() => new Map());
  let activeVariation = null;
  const variations = new Set();
  const midiAssignments = new Map();
  const topology = createHash("sha256");
  for (let offset = 0; offset < sections.length;) {
    if (offset + 3 > sections.length) throw new Error("Truncated Nord G2 patch header.");
    const type = sections[offset];
    const size = sections.readUInt16BE(offset + 1);
    offset += 3;
    if (offset + size > sections.length) throw new Error("Truncated Nord G2 patch data.");
    const bytes = sections.subarray(offset, offset + size);
    if (type === 0x52) topology.update(sections.subarray(offset - 3, offset + size));
    offset += size;
    if (type === 0x21) {
      if (bytes.length !== 15) throw new Error("Invalid Nord G2 patch description.");
      activeVariation = ((bytes[11] & 0x0f) << 4) | (bytes[12] >> 4);
      continue;
    }
    if (type === 0x60) {
      const read = bits(bytes);
      const count = read(7);
      for (let index = 0; index < count; index++) {
        const cc = read(7);
        const address = [read(2), read(8), read(7)].join("/");
        if (!midiAssignments.has(address)) midiAssignments.set(address, []);
        midiAssignments.get(address).push(cc);
      }
      continue;
    }
    if (type !== 0x4a && type !== 0x4d && type !== 0x5a) continue;
    const read = bits(bytes);
    const area = read(2);
    if (area >= AREAS.length) throw new Error("Invalid Nord G2 parameter area.");
    if (type === 0x5a) {
      readNames(bytes, names[area]);
      continue;
    }
    const count = read(8);
    if (type === 0x4a) {
      for (let index = 0; index < count; index++) {
        const moduleType = read(8);
        const id = read(8);
        read(30);
        const modes = Array.from({ length: read(4) }, () => read(6));
        modules[area].set(id, { id, type: moduleType, modes });
      }
      continue;
    }
    const variationCount = read(8);
    if (variationCount > 10) throw new Error("Invalid Nord G2 variation count.");
    for (let index = 0; index < count; index++) {
      const id = read(8);
      const values = Array.from({ length: read(7) }, () => ({}));
      for (let v = 0; v < variationCount; v++) {
        const variation = read(8);
        if (variation > 9) throw new Error("Invalid Nord G2 variation.");
        variations.add(variation);
        for (const parameter of values) parameter[variation] = read(7);
      }
      parameters[area].set(id, values);
    }
  }
  if (activeVariation === null) throw new Error("No patch description in Nord G2 reply.");
  // The G2 can vary editor flags and padding in module records between reads.
  // Identify modules and parameter shapes by address, type, and modes.
  topology.update(JSON.stringify(AREAS.map((_, area) => [
    [...modules[area]].sort(([a], [b]) => a - b),
    [...parameters[area]].sort(([a], [b]) => a - b).map(([id, values]) => [id, values.length])
  ])));
  return {
    activeVariation,
    topology: topology.digest("hex"),
    variations: Array.from(variations).sort((a, b) => a - b),
    areas: AREAS.map((name, area) => ({
      id: area, name,
      modules: Array.from(parameters[area], ([id, values]) => {
        const module = modules[area].get(id);
        const group = area === 2 ? PATCH_GROUPS[id] : null;
        const definition = nordG2Modules[module?.type];
        const metadata = definition?.[1]?.length === values.length ? definition[1] : null;
        return {
          id, type: module?.type ?? null, modes: module?.modes ?? [],
          name: names[area].get(id) || group?.[0] || definition?.[0] || `Module ${id}`,
          parameters: values.map((samples, index) => {
            const details = metadata?.[index];
            const range = details?.slice(1) || (area === 2 ? PATCH_RANGES[id]?.[index] : null);
            const midiCC = midiAssignments.get(`${area}/${id}/${index}`);
            return {
              index, name: group?.[1][index] || details?.[0] || `Parameter ${index + 1}`,
              ...(range && { min: range[0], max: range[1] }),
              ...(midiCC && { midiCC }),
              values: samples
            };
          })
        };
      }).filter((module) => module.parameters.length)
    }))
  };
}
