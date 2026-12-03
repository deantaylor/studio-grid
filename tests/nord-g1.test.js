import assert from "node:assert/strict";
import test from "node:test";
import { NordG1 } from "../public/nord-g1.js";
import { ParameterPlayback } from "../public/parameter-playback.js";
import { SGridState } from "../server/state.js";

function packet(header, payload, checksummed = false) {
  const frame = [0xf0, 0x33, header, 6, ...payload];
  if (checksummed) frame.push(frame.reduce((sum, byte) => sum + byte, 0) % 128);
  return Uint8Array.from([...frame, 0xf7]);
}

function pack(fields) {
  let bits = fields.map(([value, width]) => value.toString(2).padStart(width, "0")).join("");
  bits = bits.padEnd(Math.ceil(bits.length / 8) * 8, "0");
  return bits.padEnd(Math.ceil(bits.length / 7) * 7, "0").match(/.{7}/g).map((chunk) => parseInt(chunk, 2));
}

function editor(respond, onPatchChange, onValues) {
  const input = new EventTarget();
  input.state = "connected";
  const output = new EventTarget();
  output.state = "connected";
  const receive = (data) => input.dispatchEvent(Object.assign(new Event("midimessage"), { data }));
  output.send = (bytes, at) => respond(bytes, receive, at);
  return new NordG1(input, output, onPatchChange, 30, onValues);
}

test("G1 opens a single editor session and reads patch sections in order", async () => {
  const sent = [];
  let timestamp;
  const g1 = editor((request, receive, at) => {
    sent.push(request);
    timestamp = at;
    const header = request[2];
    const slot = header & 3;
    if (header === 0) return receive(packet(0, [1, 3, 3, 0, 0, 1, 1]));
    if (request[4] === 0x41) {
      receive(packet(0x58, [5, 0x36, 5])); // ACK from a different slot.
      return receive(packet(0x58 | slot, [12, 0x36, 12]));
    }
    const area = request[6];
    const section = request[5] === 0x4b ? 74 : 77;
    const fields = [[section, 8], [area, 1], [area, 7]];
    if (section === 74 && area) fields.push([4, 7], [8, 7], [0, 7], [0, 7]);
    if (section === 77) fields.push([8, 7], [4, 7], [83, 7], [2, 2], [1, 1]);
    const data = pack(fields);
    receive(packet(0x7c | slot, [11, ...data], true)); // Foreign patch PID.
    if (!area) return receive(packet(0x78 | slot, [12, ...data], true)); // Complete section from G1-Emu.
    receive(packet(0x74 | slot, [12, ...data.slice(0, 2)], true));
    receive(packet(0x78 | slot, [12, ...data.slice(2)], true));
  });
  assert.deepEqual(await g1.connect(), { version: "3.3", slots: 4 });
  const { pid, areas: [poly, common] } = await g1.readPatch(2);
  assert.deepEqual(common.modules, []);
  assert.equal(poly.modules[0].name, "2 Output");
  assert.deepEqual(poly.modules[0].parameters.map(({ value, max }) => [value, max]), [[83, 127], [2, 2], [1, 1]]);
  assert.deepEqual(sent, [
    Array.from(packet(0, [0, 3, 3])),
    Array.from(packet(0x5e, [0x41, 0x35], true)),
    Array.from(packet(0x5e, [12, 0x4b, 1], true)),
    Array.from(packet(0x5e, [12, 0x4c, 1], true)),
    Array.from(packet(0x5e, [12, 0x4b, 0], true))
  ]);
  assert.equal(g1.writeParameter(2, pid, { area: 1, module: 8, parameter: 0 }, 81, 125), true);
  assert.deepEqual(sent.at(-1), Array.from(packet(0x4e, [12, 0x40, 1, 8, 0, 81], true)));
  assert.equal(timestamp, 125);
  g1.close();
  assert.equal(g1.writeParameter(2, pid, { area: 1, module: 8, parameter: 0 }, 83), false);
});

test("G1 forwards direct edits and unsolicited parameter sections only in the loaded context", async () => {
  let deliver;
  const updates = [];
  const levels = (value) => pack([[77, 8], [1, 1], [1, 7], [8, 7], [4, 7], [value, 7], [2, 2], [1, 1]]);
  const session = editor((request, receive) => {
    deliver = receive;
    if (request[2] === 0) return receive(packet(0, [1, 3, 3, 0, 0, 1, 1]));
    if (request[4] === 0x41) return receive(packet(0x58, [12, 0x36, 12]));
    const area = request[6];
    const modules = pack(area ? [[74, 8], [1, 1], [1, 7], [4, 7], [8, 7], [0, 7], [0, 7]] :
      [[74, 8], [0, 1], [0, 7]]);
    return receive(packet(0x78, [12, ...(request[5] === 0x4c ? levels(76) : modules)], true));
  }, () => {}, (slot, pid, values, snapshot) => updates.push([slot, pid, values[0].value, snapshot]));
  await session.connect();
  await session.readPatch(0);
  assert.deepEqual(updates, []);
  assert.equal((await session.readParameterValues(0, 1))[0].value, 76);
  assert.deepEqual(updates, []);
  deliver(packet(0x4c, [12, 0x40, 1, 8, 0, 77], true));
  deliver(packet(0x78, [11, ...levels(78)], true));
  deliver(packet(0x78, [12, ...levels(78).slice(0, 3)], true));
  const section = levels(79);
  deliver(packet(0x74, [12, ...section.slice(0, 3)], true));
  deliver(packet(0x78, [12, ...section.slice(3)], true));
  deliver(packet(0x50, [0, 0x38, 0, 13], true));
  deliver(packet(0x78, [12, ...levels(80)], true));
  assert.deepEqual(updates, [[0, 12, 77, undefined], [0, 12, 79, true]]);
  session.close();
});

test("G1 rejects a read interrupted by a patch change", async () => {
  const changed = [];
  const g1 = editor((request, receive) => {
    if (request[2] === 0) receive(packet(0, [1, 3, 3, 0, 0, 1, 2]));
    else receive(packet(0x50, [0, 0x38, 0, 5], true));
  }, (slot) => changed.push(slot));
  assert.equal((await g1.connect()).slots, 1);
  await assert.rejects(() => g1.readPatch(1), /available/);
  await assert.rejects(() => g1.readPatch(0), /different patch/);
  assert.deepEqual(changed, [0]);
  g1.close();
});

test("G1 persists the track adapter and slot and retains the track MIDI route", () => {
  const state = new SGridState();
  state.setMidiConfig(1, { outId: "performance", channel: 4 });
  assert.equal(state.setParameterDevice(1, "g1", 2), null);
  assert.match(state.setParameterAssignment(1, 0, { cc: 74 }), /valid Nord G1 parameter/);
  const native = { area: 1, module: 8, parameter: 0, type: 4, min: 0, max: 127, topology: "b".repeat(64) };
  const assignment = { id: "g1-level", name: "Level", native, baseline: { value: 83, at: 1 } };
  assert.equal(state.setParameterAssignment(1, 0, assignment), null);
  assert.equal(state.setParameterDevice(2, "g2", 2), null);
  assert.equal(state.setParameterAssignment(2, 0, { ...assignment, id: "g2-level" }), null);
  const reopened = new SGridState();
  assert.ok(reopened.loadSnapshot(state.snapshot()));
  assert.deepEqual(reopened.parameterConfig().tracks[1].device, { adapter: "g1", slot: 2 });
  assert.equal(reopened.midi[1].outId, "performance");
  assert.equal(reopened.midi[1].channel, 4);
  const lane = reopened.parameterConfig().tracks[1].lanes[0];
  assert.equal(lane.adapter, "g1");
  assert.equal(lane.slot, 2);
  assert.deepEqual(lane.native, native);
  assert.equal(lane.baseline.value, 83);
});

test("all four G1 lanes use the native port path and restore together", () => {
  const state = new SGridState();
  state.setParameterDevice(1, "g1", 0);
  const writes = [];
  const playback = new ParameterPlayback({
    send: () => assert.fail("Sent a G1 value to the track's performance output"),
    sendG2: () => assert.fail("Sent a G1 value to the G2 adapter"),
    sendG1: (lane, value) => (writes.push([lane.native.parameter, value]), true),
    available: () => false, now: () => 0, invalidate: () => {}, report: assert.fail
  });
  playback.owner = true;
  for (let parameter = 0; parameter < 4; parameter++) {
    const native = { area: 1, module: 8, parameter, type: 4, min: 0, max: 127, topology: "b".repeat(64) };
    const assignment = { id: `g1-${parameter}`, name: "Level", native, baseline: { value: 83, at: 1 } };
    assert.equal(state.setParameterAssignment(1, parameter, assignment), null);
    state.setParameterStep(1, 1, parameter, 0, { lock: 90 + parameter });
    state.setParameterStep(1, 1, parameter, 1, { lock: 30 + parameter });
  }
  const config = state.parameterConfig();
  for (const lane of config.tracks[1].lanes) lane.live = { version: 1 };
  playback.configure(config);
  for (const visit of state.tick(false, null, 0).parameterVisits) playback.visit(visit);
  for (let tick = 1; tick < 24; tick++) playback.sample(tick);
  for (const visit of state.tick(false, null, 6).parameterVisits) playback.visit(visit);
  for (let tick = 25; tick < 48; tick++) playback.sample(tick);
  playback.releaseAdapter("g1");
  assert.deepEqual(writes, [
    [0, 90], [1, 91], [2, 92], [3, 93], [0, 30], [1, 31], [2, 32], [3, 33],
    [0, 83], [1, 83], [2, 83], [3, 83]
  ]);
});
