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
  const objects = new Map([
    [1, { tracks: ["id", 21] }],
    [21, { name: "Bass", has_midi_input: 1, devices: ["id", 31, "id", 100],
      input_routing_type: ["dictionary", "port"], input_routing_channel: ["dictionary", "channel"] }],
    [31, { name: "Instrument Rack", can_have_chains: 1, chains: ["id", 41], parameters: [] }],
    [41, { name: "Synth", devices: ["id", 51] }],
    [51, { name: "Filter", can_have_chains: 0, parameters: ["id", 61] }],
    [61, frequency],
    [100, { name: "Studio Grid Bridge" }]
  ]);
  class LiveAPI {
    constructor(_, path) {
      this.id = path === "this_device" ? 100 : path === "live_set" ? 1 : Number(path.slice(3));
    }
    get(key) {
      const value = objects.get(this.id)[key];
      return Array.isArray(value) ? value : [value];
    }
    set(key, value) {
      assert.equal(this.id, 61);
      writes.push(value);
      objects.get(this.id)[key] = value;
    }
  }
  class Dict {
    constructor(name) { this.name = name; }
    get() { return this.name === "channel" ? "Ch. 3" : "Bus A"; }
  }
  class Task {
    constructor(callback) { this.callback = callback; }
    schedule() { queueMicrotask(this.callback); }
  }
  let onReply;
  let onRequest;
  let firstHello = true;
  const maxApi = {
    addHandler(name, handler) { assert.equal(name, "reply"); onReply = handler; },
    outlet(name, json) { if (name === "request") onRequest(json); },
    post: assert.fail
  };
  const context = vm.createContext({ LiveAPI, Dict, Task, outlet: (_, name, data) => {
    assert.equal(name, "reply");
    onReply(data);
  } });
  vm.runInContext(await readFile(new URL("studio-grid-live.js", deviceFolder), "utf8"), context);
  onRequest = (json) => context.request(json);
  const networkSource = await readFile(new URL("studio-grid-network.js", deviceFolder), "utf8");
  vm.runInNewContext(networkSource, { Buffer, setTimeout, clearTimeout, require: (name) =>
    name === "max-api" ? maxApi : { createSocket: () => ({
      on: (event, handler) => {
        socket.on(event, (...args) => {
          if (event === "message" && firstHello && JSON.parse(args[0].toString()).op === "hello") {
            firstHello = false;
            return;
          }
          handler(...args);
        });
      },
      send: socket.send.bind(socket), close: socket.close.bind(socket),
      bind: (_, __, ready) => ready()
    }) }
  });
  const bridge = new MaxForLiveBridge(socket.address().port);
  t.after(() => bridge.close());
  assert.equal(await bridge.connect(), "1");
  assert.deepEqual(await bridge.tracks(), [{ index: 21, name: "Bass", source: "Bus A", channel: "Ch. 3" }]);
  const devices = await bridge.devices(21);
  assert.deepEqual(devices.map(({ name }) => name), ["Instrument Rack", "Instrument Rack / Synth / Filter"]);
  const parameter = devices[1].parameters[0];
  assert.equal(parameter.value, 120.5);
  assert.equal(parameter.writable, true);
  const address = { track: parameter.track, device: parameter.device, parameter: parameter.id };
  assert.deepEqual(await bridge.testParameter({ ...address, value: 640 }), { tested: 640, restored: 120.5 });
  frequency.automation_state = 1;
  await assert.rejects(bridge.testParameter({ ...address, value: 860 }), /without Live automation/);
  assert.deepEqual(writes, [640, 120.5]);
});
