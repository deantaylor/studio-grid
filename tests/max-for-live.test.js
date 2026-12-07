import assert from "node:assert/strict";
import dgram from "node:dgram";
import { setTimeout as delay } from "node:timers/promises";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { MaxForLiveBridge } from "../server/max-for-live.js";

const deviceFolder = new URL("../bridges/max-for-live/", import.meta.url);

test("the distributed Max device connects its Live and Node scripts", async () => {
  const device = await readFile(new URL("studiogrid_bridge.amxd", deviceFolder));
  assert.equal(device.toString("ascii", 0, 4), "ampf");
  const patchStart = device.indexOf("{\n");
  const patchEnd = device.indexOf(0, patchStart);
  assert.ok(patchStart > 0 && patchEnd > patchStart);
  const { patcher } = JSON.parse(device.toString("utf8", patchStart, patchEnd));
  assert.ok(patcher.lines.some(({ patchline }) => patchline.source[0] === "live" && patchline.destination[0] === "node"));
  for (const [id, name] of [["live", "studio-grid-live.js"], ["node", "studio-grid-network.js"]]) {
    const { box } = patcher.boxes.find((entry) => entry.box.id === id);
    assert.ok(box.text.includes(name));
    assert.ok((await readFile(new URL(name, deviceFolder))).length);
  }
});

test("the companion discovers a nested parameter and reads back both the test and restored values", async (t) => {
  const socket = dgram.createSocket("udp4");
  try {
    await new Promise((resolve, reject) => {
      socket.once("error", reject);
      socket.bind(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    socket.close();
    return t.skip("Loopback UDP is disabled by the sandbox");
  }
  t.after(() => socket.close());

  const frequency = { name: "Frequency", value: 120.5, min: 20, max: 20000,
    is_quantized: 0, is_enabled: 1, state: 0, automation_state: 0 };
  const writes = [];
  const observers = new Map();
  const layoutObservers = new Map();
  const reads = [];
  const extra = Array.from({ length: 49 }, (_, i) => 200 + i);
  const objects = new Map([
    [1, { tracks: ["id", 21, "id", 22], return_tracks: ["id", 23], master_track: ["id", 24] }],
    [21, { name: "Bass", devices: ["id", 31, "id", 100], mixer_device: ["id", 81], has_midi_input: 1,
      input_routing_type: [JSON.stringify({ input_routing_type: { display_name: "IAC Bus 1" } })],
      input_routing_channel: ["dictionary", "bass-channel"] }],
    [22, { name: "Audio", devices: ["id", 32] }],
    [23, { name: "Reverb", devices: [] }],
    [24, { name: "Main", devices: [] }],
    [31, { name: "Instrument Rack", can_have_chains: 1, chains: ["id", 41], parameters: [] }],
    [32, { name: "Audio Effect", can_have_chains: 0, parameters: extra.flatMap(id => ["id", id]) }],
    [41, { name: "Synth", devices: ["id", 51] }],
    [51, { name: "Filter", can_have_chains: 0, parameters: ["id", 61] }],
    [61, frequency],
    [81, { sends: ["id", 82] }],
    [82, { ...frequency, name: "A", min: 0, max: 1, value: 0.25 }],
    [100, { name: "Studio Grid Bridge", can_have_chains: 0 }],
    ...extra.map((id) => [id, { ...frequency, name: `Parameter ${id}` }])
  ]);
  class LiveAPI {
    constructor(callback, path) {
      this.callback = callback;
      this.id = path === "this_device" ? 100 : path === "live_set" ? 1 : Number(path.slice(3));
      this.type = this.id >= 200 || this.id === 61 || this.id === 82 ? "DeviceParameter" : "Device";
    }
    get(key) {
      reads.push([this.id, key]);
      const value = objects.get(this.id)[key];
      return Array.isArray(value) ? value : [value];
    }
    call(method, value) {
      assert.equal(method, "str_for_value");
      return [String(value), "Hz"];
    }
    set(key, value) {
      writes.push(value);
      objects.get(this.id)[key] = value;
      observers.get(this.id)?.(["value", value]);
    }
    set property(name) {
      if (this.observed === "value") observers.delete(this.id);
      else if (this.observed) layoutObservers.delete(this.id + "/" + this.observed);
      this.observed = name;
      if (name === "value") observers.set(this.id, this.callback);
      else if (name) layoutObservers.set(this.id + "/" + name, this.callback);
    }
  }
  class Task {
    constructor(callback) { this.callback = callback; }
    schedule() { queueMicrotask(this.callback); }
  }
  const handlers = new Map();
  class Dict {
    constructor(name) { assert.equal(name, "bass-channel"); }
    stringify() { return JSON.stringify({ display_name: "Ch. 4" }); }
  }
  const context = vm.createContext({ LiveAPI, Dict, Task, outlet: (_, name, data) => handlers.get(name)(data) });
  vm.runInContext(await readFile(new URL("studio-grid-live.js", deviceFolder), "utf8"), context);
  const maxApi = {
    addHandler(name, handler) { handlers.set(name, handler); },
    outlet(name, json) { if (name === "request") context.request(json); },
    post: assert.fail
  };
  const networkSource = await readFile(new URL("studio-grid-network.js", deviceFolder), "utf8");
  vm.runInNewContext(networkSource, { Buffer, setTimeout, clearTimeout, require: (name) =>
    name === "max-api" ? maxApi : { createSocket: () => ({
      on: socket.on.bind(socket), send: socket.send.bind(socket), close: socket.close.bind(socket),
      bind: (_, __, ready) => ready()
    }) }
  });
  let observed;
  const feedback = new Promise((resolve) => { observed = resolve; });
  const layouts = [];
  const bridge = new MaxForLiveBridge({
    port: socket.address().port, onValue: (value, display) => observed({ value, display }), onLayout: () => layouts.push("layout")
  });
  t.after(() => bridge.close());
  assert.equal(await bridge.connect(), "2");
  assert.deepEqual(await bridge.tracks(), [
    { index: 0, name: "Bass", midiInput: { port: "IAC Bus 1", channel: 4, allPorts: false } },
    { index: 1, name: "Audio", midiInput: null },
    { index: 2, name: "Reverb", midiInput: null }, { index: 3, name: "Main", midiInput: null }
  ]);
  const devices = await bridge.devices(0);
  assert.deepEqual(devices.map(({ name }) => name), ["Mixer Sends", "Instrument Rack", "Studio Grid Bridge", "Instrument Rack / Synth / Filter"]);
  const parameter = devices[3].parameters[0];
  assert.equal(parameter.value, 120.5);
  assert.equal(parameter.writable, true);
  assert.equal((await bridge.devices(1))[0].parameters.length, 49);
  const sendAddress = [0, devices[0].index, 0];
  assert.equal(devices[0].parameters[0].name, "Send A — Reverb");
  assert.equal((await bridge.parameterDetails(sendAddress)).name, "Send A — Reverb");
  await new Promise((resolve, reject) => {
    assert.equal(bridge.setParameter(sendAddress, 0.75, (error) => error ? reject(error) : resolve()), true);
  });
  assert.deepEqual(await bridge.parameterValue(sendAddress), [0.75]);

  assert.equal(bridge.liveCatalog, true);
  assert.ok(layoutObservers.has("1/tracks"));
  const watch = layoutObservers.get("41/devices");
  watch(["devices", "id", 51]);
  await bridge.version();
  assert.deepEqual(layouts, []);

  const address = [0, 2, 0];
  reads.length = 0;
  assert.equal((await bridge.parameterDetails(address)).name, "Frequency");
  assert.deepEqual(reads.filter(([, key]) => key === "value"), [[61, "value"]]);
  assert.deepEqual(await bridge.parameterValue(address), [120.5]);
  await bridge.request("listen", { track: 0, device: 2, parameter: 0, parameterId: 61, enabled: true });
  await new Promise((resolve, reject) => {
    assert.equal(bridge.setParameter(address, 360, (error) => error ? reject(error) : resolve()), true);
  });
  assert.deepEqual(await feedback, { value: [0, 2, 0, 360], display: "360 Hz" });
  assert.deepEqual(await bridge.testParameter({ track: 0, device: 2, parameter: 0, value: 640 }), { tested: 640, restored: 360 });
  frequency.automation_state = 1;
  await assert.rejects(bridge.testParameter({ track: 0, device: 2, parameter: 0, value: 860 }), /without active Live automation/);
  assert.deepEqual(writes, [0.75, 360, 640, 360]);

  frequency.automation_state = 0;
  const second = [1, 0, 0];
  await bridge.parameterDetails(second);
  const completed = (address, value) => new Promise((resolve, reject) => {
    assert.equal(bridge.setParameter(address, value, (error) => error ? reject(error) : resolve(), { kind: "boundary" }), true);
  });
  const requests = [];
  const request = bridge.request.bind(bridge);
  bridge.request = (op, ...args) => {
    requests.push(op);
    return request(op, ...args);
  };
  await Promise.all([completed(address, 420), completed(second, 520)]);
  assert.deepEqual(requests, ["setBatch"]);
  assert.deepEqual(writes.slice(-2), [420, 520]);

  objects.set(52, { name: "Chorus", can_have_chains: 0 });
  objects.get(41).devices.push("id", 52);
  watch(["devices", "id", 51, "id", 52]);
  watch(["devices", "id", 51, "id", 52]);
  for (let attempt = 0; !layouts.length && attempt < 50; attempt++) await delay(10);
  assert.deepEqual(layouts, ["layout"]);
  assert.equal((await bridge.deviceNames(0)).at(-1), "Instrument Rack / Synth / Chorus");
});

test("the frozen legacy bridge bounds outstanding lock writes and preserves room for note boundaries", async () => {
  const bridge = new MaxForLiveBridge();
  const outstanding = [];
  bridge.request = (op, { parameterId }) => new Promise(resolve => outstanding.push({ op, parameterId, resolve }));
  try {
    for (let parameter = 0; parameter < 20; parameter++) bridge.targets.set(`0/0/${parameter}`, parameter + 1);
    const send = (parameter, kind = "boundary") => bridge.setParameter([0, 0, parameter], 42, undefined, { kind });
    for (let parameter = 0; parameter < 4; parameter++) assert.equal(send(parameter, "intermediate"), true);
    assert.equal(send(4, "intermediate"), false);
    for (let parameter = 5; parameter < 9; parameter++) assert.equal(send(parameter), true);
    for (let parameter = 9; parameter < 19; parameter++) assert.equal(send(parameter), false);
    assert.deepEqual(outstanding.map(({ parameterId }) => parameterId), [1, 2, 3, 4, 6, 7, 8, 9]);
    outstanding[0].resolve(true);
    await delay(0);
    assert.equal(outstanding.length, 8, "Obsolete writes never drain later");
    assert.equal(send(19), true);
    assert.equal(outstanding.at(-1).parameterId, 20);
  } finally {
    for (const { resolve } of outstanding) resolve(true);
    bridge.close();
  }
});

test("the batched bridge skips new steps while an older batch is still outstanding", async () => {
  const bridge = new MaxForLiveBridge();
  bridge.batchWrites = true;
  const submitted = [];
  bridge.request = (op, { writes }) => new Promise(resolve => submitted.push({ op, writes, resolve }));
  try {
    bridge.targets.set("0/0/0", 1);
    bridge.targets.set("0/0/1", 2);
    const send = (parameter, value) => bridge.setParameter([0, 0, parameter], value, undefined, { kind: "boundary" });
    assert.equal(send(0, 10), true);
    assert.equal(send(1, 20), true);
    await Promise.resolve();
    assert.equal(submitted.length, 1);
    assert.equal(submitted[0].op, "setBatch");
    assert.deepEqual(submitted[0].writes, [{ parameterId: 1, value: 10 }, { parameterId: 2, value: 20 }]);
    for (let value = 21; value <= 40; value++) assert.equal(send(1, value), false);
    submitted[0].resolve([null, null]);
    await Promise.resolve();
    assert.equal(submitted.length, 1);
    assert.equal(send(1, 60), true);
    await Promise.resolve();
    assert.deepEqual(submitted[1].writes, [{ parameterId: 2, value: 60 }]);
  } finally {
    for (const { writes, resolve } of submitted) resolve(writes.map(() => null));
    bridge.close();
  }
});
