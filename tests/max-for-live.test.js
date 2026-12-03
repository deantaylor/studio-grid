import assert from "node:assert/strict";
import dgram from "node:dgram";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";
import { MaxForLiveBridge } from "../server/max-for-live.js";

const deviceFolder = new URL("../bridges/max-for-live/", import.meta.url);

test("the Max patch uses the host's default project context and passes MIDI through", async () => {
  const { patcher } = JSON.parse(await readFile(new URL("Studio Grid Bridge.maxpat", deviceFolder), "utf8"));
  assert.equal(Object.hasOwn(patcher, "project"), false);
  assert.ok(patcher.lines.some(({ patchline }) => patchline.source[0] === "midi-in" && patchline.destination[0] === "midi-out"));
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
  const extra = Array.from({ length: 49 }, (_, i) => 200 + i);
  const objects = new Map([
    [1, { tracks: ["id", 21, "id", 22], return_tracks: ["id", 23], master_track: ["id", 24] }],
    [21, { name: "Bass", devices: ["id", 31, "id", 100] }],
    [22, { name: "Audio", devices: ["id", 32] }],
    [23, { name: "Reverb", devices: [] }],
    [24, { name: "Main", devices: [] }],
    [31, { name: "Instrument Rack", can_have_chains: 1, chains: ["id", 41], parameters: [] }],
    [32, { name: "Audio Effect", can_have_chains: 0, parameters: extra.flatMap(id => ["id", id]) }],
    [41, { name: "Synth", devices: ["id", 51] }],
    [51, { name: "Filter", can_have_chains: 0, parameters: ["id", 61] }],
    [61, frequency],
    [100, { name: "Studio Grid Bridge", can_have_chains: 0 }],
    ...extra.map((id) => [id, { ...frequency, name: `Parameter ${id}` }])
  ]);
  class LiveAPI {
    constructor(callback, path) {
      this.callback = callback;
      this.id = path === "this_device" ? 100 : path === "live_set" ? 1 : Number(path.slice(3));
      this.type = this.id >= 200 || this.id === 61 ? "DeviceParameter" : "Device";
    }
    get(key) {
      const value = objects.get(this.id)[key];
      return Array.isArray(value) ? value : [value];
    }
    set(key, value) {
      writes.push(value);
      objects.get(this.id)[key] = value;
      observers.get(this.id)?.(["value", value]);
    }
    set property(name) {
      if (name === "value") observers.set(this.id, this.callback);
      else observers.delete(this.id);
    }
  }
  class Task {
    constructor(callback) { this.callback = callback; }
    schedule() { queueMicrotask(this.callback); }
  }
  const handlers = new Map();
  const context = vm.createContext({ LiveAPI, Task, outlet: (_, name, data) => handlers.get(name)(data) });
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
  const bridge = new MaxForLiveBridge({ port: socket.address().port, onValue: observed });
  t.after(() => bridge.close());
  assert.equal(await bridge.connect(), "2");
  assert.deepEqual(await bridge.tracks(), [
    { index: 0, name: "Bass" }, { index: 1, name: "Audio" },
    { index: 2, name: "Reverb" }, { index: 3, name: "Main" }
  ]);
  const devices = await bridge.devices(0);
  assert.deepEqual(devices.map(({ name }) => name), ["Instrument Rack", "Studio Grid Bridge", "Instrument Rack / Synth / Filter"]);
  const parameter = devices[2].parameters[0];
  assert.equal(parameter.value, 120.5);
  assert.equal(parameter.writable, true);
  assert.equal((await bridge.devices(1))[0].parameters.length, 49);

  const address = [0, 2, 0];
  assert.deepEqual(await bridge.parameterValue(address), [120.5]);
  await bridge.request("listen", { track: 0, device: 2, parameter: 0, parameterId: 61, enabled: true });
  await new Promise((resolve, reject) => {
    assert.equal(bridge.setParameter(address, 360, (error) => error ? reject(error) : resolve()), true);
  });
  assert.deepEqual(await feedback, [0, 2, 0, 360]);
  assert.deepEqual(await bridge.testParameter({ track: 0, device: 2, parameter: 0, value: 640 }), { tested: 640, restored: 360 });
  frequency.automation_state = 1;
  await assert.rejects(bridge.testParameter({ track: 0, device: 2, parameter: 0, value: 860 }), /without active Live automation/);
  assert.deepEqual(writes, [360, 640, 360]);
});
