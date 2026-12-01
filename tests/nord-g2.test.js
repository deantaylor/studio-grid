import assert from "node:assert/strict";
import test from "node:test";
import { g2Crc, g2Frame, NordG2Usb } from "../server/nord-g2-usb.js";
import { parseNordG2Patch } from "../server/nord-g2-patch.js";
import { NordG2Playback } from "../server/nord-g2-playback.js";
import { ParameterPlayback } from "../public/parameter-playback.js";

function section(type, fields) {
  const data = [];
  let bit = 0;
  for (const [value, width] of fields) {
    for (let shift = width - 1; shift >= 0; shift--, bit++) {
      data[bit >> 3] ??= 0;
      data[bit >> 3] |= ((value >> shift) & 1) << (7 - (bit & 7));
    }
  }
  return Buffer.from([type, data.length >> 8, data.length & 255, ...data]);
}

const description = section(0x21, [[0, 32], [0, 32], [0, 28], [1, 8], [0, 20]]);
const moduleList = section(0x4a, [[1, 2], [1, 8], [7, 8], [4, 8], [0, 30], [0, 4]]);
const paramList = section(0x4d, [
  [1, 2], [1, 8], [2, 8], [4, 8], [2, 7],
  [0, 8], [12, 7], [34, 7], [1, 8], [56, 7], [78, 7]
]);
const name = Buffer.from([0x5a, 0, 7, 0x40, 1, 4, 0x4f, 0x73, 0x63, 0]);
const patch = Buffer.concat([description, moduleList, paramList, name]);

function withCRC(payload) {
  const framed = Buffer.concat([payload, Buffer.alloc(2)]);
  framed.writeUInt16BE(g2Crc(payload), framed.length - 2);
  return framed;
}

function embedded(payload) {
  const framed = withCRC(payload);
  const result = Buffer.alloc(16);
  result[0] = (framed.length << 4) | 2;
  framed.copy(result, 1);
  return result;
}

test("G2 framing uses the CCITT checksum observed in the hardware version reply", () => {
  assert.equal(g2Crc(Buffer.from([1, 0x0c, 0x40, 0x36, 0, 0])), 0xd712);
  const request = g2Frame(0x2c, 0x41, 0x35, 0);
  assert.equal(request.readUInt16BE(), request.length);
  assert.equal(request.subarray(2, -2).toString("hex"), "012c413500");
});

test("G2 reads correlate the slot and version and assemble short bulk transfers", async () => {
  const bulk = withCRC(Buffer.concat([
    Buffer.from([1, 9, 5]), description, Buffer.alloc(2), moduleList, paramList, name
  ]));
  const header = Buffer.alloc(16);
  header[0] = 1;
  header.writeUInt16BE(bulk.length, 1);
  const interrupts = [
    embedded(Buffer.from([1, 0x0c, 0x40, 0x36, 0, 2])),
    embedded(Buffer.from([1, 0x0c, 0x40, 0x36, 1, 5])),
    header
  ];
  const chunks = [Buffer.alloc(0), bulk.subarray(0, 11), bulk.subarray(11)];
  const commands = [];
  const device = new NordG2Usb({
    write: async (bytes) => commands.push(bytes),
    readInterrupt: async () => interrupts.shift(),
    readBulk: async () => chunks.shift()
  });
  assert.deepEqual(await device.readPatch(1), { version: 5, sections: patch });
  assert.deepEqual(commands, [g2Frame(0x2c, 0x41, 0x35, 1), g2Frame(0x29, 5, 0x3c)]);
});

test("a native lock sends one SET_PARAM for the addressed slot, module and variation", async () => {
  const commands = [];
  const device = new NordG2Usb({ write: async (bytes) => commands.push(bytes) });
  await device.writeModuleParameter({ slot: 2, version: 5, area: 1, module: 4, parameter: 1, variation: 3 }, 77);
  assert.equal(commands.length, 1);
  assert.deepEqual([...commands[0].subarray(2, -2)], [1, 0x3a, 5, 0x40, 1, 4, 1, 77, 3]);
});

test("G2 rejects responses with invalid checksums", async () => {
  const reply = embedded(Buffer.from([1, 0x0c, 0x40, 0x36, 0, 0]));
  reply[7] ^= 0x01;
  const device = new NordG2Usb({ write: async () => {}, readInterrupt: async () => reply });
  await assert.rejects(device.patchVersion(0), /invalid checksum/);
});

test("G2 patch parsing returns base values across variations without any CC assignments", () => {
  const result = parseNordG2Patch(patch);
  assert.equal(result.activeVariation, 1);
  assert.deepEqual(result.variations, [0, 1]);
  assert.deepEqual(result.areas[1].modules, [{
    id: 4, type: 7, modes: [], name: "Osc",
    parameters: [
      { index: 0, name: "Parameter 1", values: { 0: 12, 1: 56 } },
      { index: 1, name: "Parameter 2", values: { 0: 34, 1: 78 } }
    ]
  }]);
  assert.throws(() => parseNordG2Patch(patch.subarray(0, -1)), /Truncated/);
});

test("G2 topology ignores transient module metadata and still detects changed module types", () => {
  const hash = (type, metadata) => parseNordG2Patch(Buffer.concat([
    description, section(0x4a, [[1, 2], [1, 8], [type, 8], [4, 8], [metadata, 30], [0, 4]]), paramList
  ])).topology;
  assert.equal(hash(7, 0), hash(7, 8));
  assert.notEqual(hash(7, 0), hash(9, 0));
});

test("catalogued G2 modules expose the parameter labels and raw ranges by native index", () => {
  const sections = Buffer.concat([
    description,
    section(0x4a, [[0, 2], [1, 8], [4, 8], [6, 8], [0, 30], [0, 4]]),
    section(0x4d, [[0, 2], [1, 8], [1, 8], [6, 8], [3, 7], [0, 8], [4, 7], [1, 7], [0, 7]])
  ]);
  const module = parseNordG2Patch(sections).areas[0].modules[0];
  assert.equal(module.name, "2-Out");
  assert.deepEqual(module.parameters[0], {
    index: 0, name: "Destination", min: 0, max: 5, values: { 0: 4 }
  });
});

test("native G2 tests verify a write, restore the original value, and reject stale targets", async () => {
  const { NordG2ParameterAdapter } = await import("../server/nord-g2-parameter.js");
  let current = 4;
  let version = 3;
  const writes = [];
  const usb = {
    async readPatch() {
      return { version, sections: Buffer.concat([
        description,
        section(0x4a, [[0, 2], [1, 8], [4, 8], [6, 8], [0, 30], [0, 4]]),
        section(0x4d, [[0, 2], [1, 8], [1, 8], [6, 8], [3, 7], [0, 8], [current, 7], [1, 7], [0, 7]])
      ]) };
    },
    async writeModuleParameter(address, value) {
      writes.push({ address, value });
      current = value;
    }
  };
  const adapter = new NordG2ParameterAdapter(usb);
  const baseline = await adapter.read({ slot: 0, area: 0, module: 6, parameter: 0, variation: 0 });
  assert.deepEqual(await adapter.testAndRestore(baseline, 5), { tested: 5, restored: 4 });
  assert.equal(current, baseline.value);
  assert.deepEqual(writes.map(({ value }) => value), [5, 4]);
  await assert.rejects(adapter.testAndRestore(baseline, 6), /known range/);
  version++;
  await assert.rejects(adapter.testAndRestore(baseline, 5), /patch or parameter changed/);
  assert.equal(writes.length, 2);
});

test("four native lanes play together, sample slides, restore defaults and cancel in-flight writes", async () => {
  const baseline = [1, 2, 3, 4];
  const values = [...baseline];
  const reports = [];
  const writes = [];
  let busyOpens = 0;
  let reads = 0;
  let releaseRead;
  let holdRead;
  const usb = {
    async readPatch() {
      reads++;
      if (holdRead) await holdRead;
      return { version: 3, sections: Buffer.concat([
        section(0x21, [[0, 32], [0, 32], [0, 28], [0, 8], [0, 20]]),
        section(0x4a, [[0, 2], [4, 8], ...values.flatMap((_, i) =>
          [[4, 8], [i + 1, 8], [0, 30], [0, 4]])]),
        section(0x4d, [[0, 2], [4, 8], [1, 8], ...values.flatMap((value, i) =>
          [[i + 1, 8], [3, 7], [0, 8], [value, 7], [1, 7], [0, 7]])])
      ]) };
    },
    async writeModuleParameter({ module }, value) {
      writes.push(value);
      values[module - 1] = value;
    }
  };
  const topology = parseNordG2Patch((await usb.readPatch()).sections).topology;
  const lanes = baseline.map((value, index) => ({
    id: String(index),
    slot: 2,
    native: { area: 0, module: index + 1, parameter: 0, type: 4, min: 0, max: 5, topology },
    baseline: { value },
    live: { version: 3, variation: 0, value }
  }));
  const host = new NordG2Playback({
    async connect(run) {
      if (busyOpens > 0) {
        busyOpens--;
        throw Object.assign(new Error("USB is temporarily busy"), { code: "G2_USB_BUSY" });
      }
      return run(usb);
    },
    report: (error) => reports.push(error)
  });
  let now = 0;
  const playback = new ParameterPlayback({
    now: () => now,
    invalidate() {},
    report: (error) => reports.push(error),
    sendG2({ lane, value, restore, useDefault }) {
      host.enqueue(lanes[lane], value, { restore, useDefault });
      return true;
    }
  });
  playback.owner = true;
  const steps = lanes.map(() => ({ 0: { lock: 0, slide: true }, 2: { lock: 4 } }));
  playback.configure({ tracks: [{ lanes, pattern: 0, steps: [steps], length: 4 }], reserved: [], swing: 50 });
  const visit = (step, hasNote = false) => playback.visit({
    page: 0, pattern: 0, step, length: 4, hasNote, tick: step * 6, baseTick: step * 6, stepTicks: 6, swingTicks: 0
  });
  const drain = async () => { while (host.operation) await host.operation; };
  visit(0);
  await drain();
  assert.deepEqual(values, [0, 0, 0, 0]);
  const savedDefaults = await host.runExclusive((device) => host.readDefaults(device, 2));
  assert.deepEqual(savedDefaults.areas[0].modules.map((module) => module.parameters[0].values[0]), baseline);
  assert.deepEqual(values, [0, 0, 0, 0]);
  now = 100;
  playback.sample(6);
  await drain();
  assert.deepEqual(values, [2, 2, 2, 2]);
  visit(2);
  await drain();
  assert.deepEqual(values, [4, 4, 4, 4]);
  host.release(lanes[0]);
  const refreshed = await host.runExclusive((device) => host.readDefaults(device, 2));
  assert.deepEqual(refreshed.areas[0].modules.map((module) => module.parameters[0].values[0]), baseline);
  assert.deepEqual(values, [1, 4, 4, 4]);
  // Front-panel or editor changes become the new default, even with active locks.
  values[2] = 5;
  const edited = await host.runExclusive((device) => host.readDefaults(device, 2));
  assert.deepEqual(edited.areas[0].modules.map((module) => module.parameters[0].values[0]), [1, 2, 5, 4]);
  visit(3);
  await drain();
  assert.deepEqual(values, [1, 4, 5, 4]);
  const beforeNote = writes.length;
  visit(3, true);
  await drain();
  visit(3, true);
  await drain();
  assert.deepEqual(writes.slice(beforeNote), [2]);
  assert.deepEqual(values, [1, 2, 5, 4]);
  host.stop();
  playback.reset();
  await drain();
  assert.deepEqual(values, [1, 2, 5, 4]);

  holdRead = new Promise((resolve) => { releaseRead = resolve; });
  visit(0);
  host.stop();
  playback.reset();
  releaseRead();
  await drain();
  assert.deepEqual(values, [1, 2, 5, 4]);

  const jumps = lanes.map(() => ({ 0: { lock: 0 }, 1: { lock: 5 } }));
  playback.configure({ tracks: [{ lanes, pattern: 0, steps: [jumps], length: 4 }], reserved: [], swing: 50 });
  await host.runExclusive((device) => host.readDefaults(device, 2));
  const preparedReads = reads;
  busyOpens = 2;
  writes.length = 0;
  visit(0);
  playback.sample(3);
  await drain();
  visit(1);
  playback.sample(9);
  await drain();
  assert.deepEqual(writes, [0, 0, 0, 0, 5, 5, 5, 5]);
  assert.equal(reads, preparedReads);
  assert.deepEqual(reports, []);
});
