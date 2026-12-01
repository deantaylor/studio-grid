import { g1Modules } from "./nord-g1-modules.js";

const HELLO = 0;
const PATCH = 0x17;
const PARAMETER = 0x13;
const checksum = (bytes) => bytes.reduce((sum, byte) => sum + byte, 0) & 127;

function encode(command, slot, payload) {
  const bytes = [0xf0, 0x33, (command << 2) | slot, 6, ...payload];
  if (command === PATCH || command === PARAMETER) bytes.push(checksum(bytes));
  return [...bytes, 0xf7];
}

function decode(bytes) {
  if (bytes.length < 6 || bytes[0] !== 0xf0 || bytes[1] !== 0x33 ||
      bytes[3] !== 6 || bytes.at(-1) !== 0xf7 || bytes.slice(1, -1).some((byte) => byte > 127)) return null;
  const command = bytes[2] >> 2;
  const hasChecksum = command === 0x14 || (command === PARAMETER && bytes.length === 12) ||
    (command >= 0x1c && command <= 0x1f);
  if (hasChecksum && bytes.at(-2) !== checksum(bytes.slice(0, -2))) return null;
  return { command, slot: bytes[2] & 3, payload: bytes.slice(4, hasChecksum ? -2 : -1) };
}

function sectionReader(bytes) {
  let offset = 0;
  const end = Math.floor(bytes.length * 7 / 8) * 8;
  return (width) => {
    if (offset + width > end) throw new Error("The Nord G1 returned a truncated patch section.");
    let value = 0;
    for (let bit = 0; bit < width; bit++, offset++) {
      value = (value << 1) | ((bytes[Math.floor(offset / 7)] >> (6 - offset % 7)) & 1);
    }
    return value;
  };
}

function readModules(bytes) {
  const read = sectionReader(bytes);
  read(9); // Section type and area.
  const count = read(7);
  const modules = new Map();
  for (let i = 0; i < count; i++) {
    const type = read(7);
    const id = read(7);
    read(14); // Position.
    const name = g1Modules[type]?.[0] || `Module type ${type}`;
    modules.set(id, { id, type, name, parameters: [] });
  }
  return modules;
}

function readValues(bytes, modules) {
  const read = sectionReader(bytes);
  if (read(8) !== 77) throw new Error("Expected a Nord G1 parameter section.");
  const area = read(1);
  const count = read(7);
  const values = [];
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    const id = read(7);
    const type = read(7);
    const module = modules.get(id);
    const definitions = g1Modules[type]?.[1];
    if (!module || module.type !== type || seen.has(id)) throw new Error("The Nord G1 patch changed during the read.");
    seen.add(id);
    if (!definitions) throw new Error(`The patch contains an unsupported G1 module type (${type}).`);
    for (const [index, name, min, max] of definitions) {
      // Master Oscillator keyboard tracking is stored in seven bits.
      const width = type === 97 && index === 2 ? 7 : Math.max(1, 32 - Math.clz32(max));
      values.push({ area, module: id, index, name, min, max, value: read(width) });
    }
  }
  return values;
}

function collectSection({ command, payload }, partial) {
  // The G1 emulator marks a complete single-packet section as last only.
  const chunks = command & 1 || (!partial && command === 0x1e) ? [] : partial;
  if (!chunks) return {};
  chunks.push(...payload.slice(1));
  if (chunks.length > 20000) throw new Error("The Nord G1 patch section exceeds the supported size.");
  return command & 2 ? { complete: chunks } : { partial: chunks };
}

export class NordG1 {
  constructor(input, output, onPatchChange, timeout = 2500, onValues = () => {}, onClose = () => {}) {
    this.input = input;
    this.output = output;
    this.timeout = timeout;
    this.onPatchChange = onPatchChange;
    this.contexts = new Map();
    this.passive = new Map();
    this.receive = ({ data }) => {
      const message = decode(data);
      if (!message) return;
      const { command, slot, payload } = message;
      if (command === 0x14 && payload[1] === 0x38 && payload.length >= 4) {
        const changed = payload[2];
        this.contexts.delete(changed);
        this.passive.delete(changed);
        if (this.reading === changed || this.polling === changed) this.cancel?.(new Error("The Nord G1 loaded a different patch."));
        this.onPatchChange(changed);
      } else if (command === PARAMETER && payload[1] === 0x40 && payload.length === 6) {
        const [pid, , area, module, index, value] = payload;
        onValues(slot, pid, [{ area, module, index, value }]);
      } else {
        this.accept?.(message);
        if (command >= 0x1c && slot !== this.reading && slot !== this.polling) {
          const context = this.contexts.get(slot);
          if (!context || (payload[0] & 63) !== (context.pid & 63)) return;
          let values;
          try {
            const { complete, partial } = collectSection(message, this.passive.get(slot));
            if (partial) this.passive.set(slot, partial);
            else this.passive.delete(slot);
            if (complete?.length >= 3) {
              const read = sectionReader(complete);
              if (read(8) === 77) values = readValues(complete, context.modules[read(1)]);
            }
          } catch {
            // A stale or incomplete dump cannot update live defaults.
            this.passive.delete(slot);
          }
          if (values?.length) onValues(slot, context.pid, values, true);
        }
      }
    };
    this.disconnected = () => {
      if (input.state === "disconnected" || output.state === "disconnected") this.close();
    };
    this.onClose = onClose;
    input.addEventListener("midimessage", this.receive);
    input.addEventListener("statechange", this.disconnected);
    output.addEventListener("statechange", this.disconnected);
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.cancel?.(new Error("The Nord G1 editor connection closed."));
    this.input.removeEventListener("midimessage", this.receive);
    this.input.removeEventListener("statechange", this.disconnected);
    this.output.removeEventListener("statechange", this.disconnected);
    this.onClose();
  }

  writeParameter(slot, pid, { area, module, parameter }, value, timestamp) {
    if (this.closed || !this.device) return false;
    this.output.send(encode(PARAMETER, slot, [pid, 0x40, area, module, parameter, value]), timestamp);
    return true;
  }

  request(command, slot, payload, match) {
    if (this.closed || this.accept) throw new Error("The Nord G1 editor connection is unavailable or busy.");
    return new Promise((resolve, reject) => {
      const finish = (error, value) => {
        clearTimeout(timer);
        this.accept = this.cancel = null;
        if (error) reject(error);
        else resolve(value);
      };
      const timer = setTimeout(() => finish(new Error("The Nord G1 did not reply. Check both PC MIDI connections and try again.")), this.timeout);
      this.cancel = finish;
      this.accept = (message) => {
        if (message.slot !== slot) return;
        try {
          const value = match(message);
          if (value !== undefined) finish(null, value);
        } catch (error) {
          finish(error);
        }
      };
      try {
        this.output.send(encode(command, slot, payload));
      } catch (error) {
        finish(error);
      }
    });
  }

  async connect() {
    this.device = await this.request(HELLO, 0, [0, 3, 3], ({ command, payload }) => {
      if (command !== HELLO || payload[0] !== 1) return;
      if (payload[3] === 127) throw new Error("The Nord G1 is in update mode.");
      if (payload.length < 7) throw new Error("The Nord G1 did not provide a device identity.");
      return { version: `${payload[1]}.${payload[2]}`, slots: payload[6] === 2 ? 1 : 4 };
    });
    return this.device;
  }

  readSection(slot, pid, area, request, section) {
    let chunks = null;
    return this.request(PATCH, slot, [pid, request, area], ({ command, payload }) => {
      if (command < 0x1c || command > 0x1f || (payload[0] & 63) !== (pid & 63)) return;
      const { complete: bytes, partial } = collectSection({ command, payload }, chunks);
      chunks = partial;
      if (!bytes || bytes.length < 3) return;
      const read = sectionReader(bytes);
      if (read(8) === section && read(1) === area) return bytes;
    });
  }

  async readParameterValues(slot, area) {
    const context = this.contexts.get(slot);
    if (!context?.modules[area]?.size || this.accept) return [];
    this.polling = slot;
    try {
      const values = await this.readSection(slot, context.pid, area, 0x4c, 77);
      return this.contexts.get(slot) === context ? readValues(values, context.modules[area]) : [];
    } finally {
      this.polling = null;
    }
  }

  async readPatch(slot) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= (this.device?.slots ?? 0) || this.reading != null) {
      throw new Error("Select an available Nord G1 slot.");
    }
    this.reading = slot;
    try {
      const pid = await this.request(PATCH, slot, [0x41, 0x35], ({ command, payload }) =>
        command === 0x16 && payload[1] === 0x36 && payload.length >= 3 ? payload[0] : undefined);
      const areas = [];
      const context = { pid, modules: [] };
      for (const [id, name] of [[1, "Poly Voice"], [0, "Common Voice"]]) {
        const modules = readModules(await this.readSection(slot, pid, id, 0x4b, 74));
        context.modules[id] = modules;
        if (modules.size) {
          const values = readValues(await this.readSection(slot, pid, id, 0x4c, 77), modules);
          for (const { module, ...parameter } of values) modules.get(module).parameters.push(parameter);
        }
        areas.push({ id, name, modules: [...modules.values()] });
      }
      this.passive.delete(slot);
      this.contexts.set(slot, context);
      return { pid, areas };
    } finally {
      this.reading = null;
    }
  }
}
