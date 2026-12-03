import assert from "node:assert/strict";
import dgram from "node:dgram";
import test from "node:test";
import osc from "osc";
import { AbletonOSC } from "../server/ableton-osc.js";
import { AbletonPlayback } from "../server/ableton-playback.js";
import { SGridState } from "../server/state.js";
import { ParameterPlayback } from "../public/parameter-playback.js";
import { mountAbletonBrowser } from "../public/ableton-browser.js";

test("manual Live selections survive a set round trip and remain independent of MIDI routing", () => {
  const state = new SGridState();
  assert.equal(state.setParameterDevice(1, "live"), null);
  const native = { device: 0, parameter: 4, deviceName: "Filter", parameterName: "Frequency" };
  const assignment = { id: "cutoff", name: "Cutoff", native };
  assert.match(state.setParameterAssignment(1, 0, assignment), /Choose a Live track/);
  const track = { index: 2, name: "Bass" };
  assert.equal(state.setParameterDevice(1, "live", 0, track), null);
  assert.equal(state.setParameterAssignment(1, 0, assignment), null);
  state.setParameterStep(1, 1, 0, 0, { lock: 74 });
  state.setMidiConfig(1, { outId: "different-port", channel: 9 });

  const reopened = new SGridState();
  assert.equal(reopened.loadSnapshot(state.snapshot()), true);
  const config = reopened.parameterConfig();
  const saved = config.tracks[1];
  assert.deepEqual(saved.device.liveTrack, track);
  assert.equal(saved.lanes[0].native.parameterName, "Frequency");
  assert.equal(saved.lanes[0].baseline, null);
  assert.equal(saved.steps[1][0][0].lock, 74);
  const playback = new ParameterPlayback({
    send: () => assert.fail("Sent a live selection as MIDI"), sendG2: () => assert.fail("Sent a live selection to G2"),
    now: () => 0, available: () => true, invalidate: () => {}, report: assert.fail
  });
  playback.owner = true;
  playback.configure(config);
  for (const visit of reopened.tick(false, null, 0).parameterVisits) playback.visit(visit);
  assert.equal(playback.status(1, 0).valid, false);
  assert.equal(reopened.setParameterDevice(1, "live", 0, { index: 1, name: "Drums" }), null);
  const changed = reopened.parameterConfig().tracks[1];
  assert.equal(changed.lanes[0], null);
  assert.equal(changed.steps[1][0][0].lock, 74);
});

test("the parameter browser lists every Live track and reads devices after an explicit selection", (t) => {
  const control = () => ({
    value: "", children: [], classList: { toggle() {} },
    replaceChildren(...children) { this.children = children; this.value = children[0]?.value ?? ""; },
    append(...children) { this.children.push(...children); }
  });
  t.mock.method(globalThis, "setTimeout", () => 1);
  t.mock.method(globalThis, "clearTimeout", () => {});
  const originalOption = globalThis.Option;
  const originalDocument = globalThis.document;
  t.after(() => {
    globalThis.Option = originalOption;
    globalThis.document = originalDocument;
  });
  globalThis.Option = class {
    constructor(label, value) { Object.assign(this, { label, value }); }
  };
  globalThis.document = { createElement: control };
  const controls = new Map(Array.from(
    ["data-live-reconnect", "data-live-connection", "data-live-refresh"],
    (key) => [`[${key}]`, control()]));
  const root = { querySelector: (key) => controls.get(key) };
  const form = { ...root, elements: { liveTrack: control(), liveParameter: control() } };
  const commands = [];
  const browser = mountAbletonBrowser({ root, form, send: (command) => (commands.push(command), true), changed() {} });
  browser.connection({ version: "12.4" });
  browser.show(null, null);
  assert.deepEqual(commands.at(-1), { type: "live_list_tracks", requestId: 1 });
  browser.receive({ requestId: 1, tracks: [{ index: 0, name: "Bass" }, { index: 1, name: "Audio" }] });
  assert.equal(form.elements.liveTrack.value, "");
  assert.equal(commands.length, 1);
  form.elements.liveTrack.value = "1";
  browser.show(browser.trackChoice(), null);
  assert.deepEqual(commands.at(-1), { type: "live_read_devices", requestId: 2, track: 1 });
  browser.receive({ requestId: 2, devices: [{ index: 0, name: "Filter",
    parameters: [{ index: 1, name: "Cutoff", min: 20, max: 20000, value: 250 }] }] });
  form.elements.liveParameter.value = "0/1";
  assert.match(browser.sync(false), /Current value 250/);
  assert.deepEqual(browser.selected().native, { device: 0, parameter: 1, deviceName: "Filter", parameterName: "Cutoff" });
  browser.connection({ version: "2", bridge: "Max for Live" });
  assert.equal(controls.get("[data-live-connection]").textContent, "Connected via Max for Live");
  controls.get("[data-live-reconnect]").onclick();
  assert.deepEqual(commands.at(-1), { type: "live_reconnect" });
});

test("AbletonOSC reads native parameter values through the local OSC socket", async (t) => {
  const target = dgram.createSocket("udp4");
  try {
    await new Promise((resolve, reject) => {
      target.once("error", reject);
      target.bind(0, "127.0.0.1", resolve);
    });
  } catch (error) {
    if (error.code !== "EPERM") throw error;
    target.close();
    return t.skip("Loopback UDP is disabled by the sandbox");
  }
  t.after(() => target.close());
  let observed;
  const observation = new Promise((resolve) => { observed = resolve; });
  const writes = [];
  const bridge = new AbletonOSC({ outputPort: target.address().port, inputPort: 0, onValue: observed });
  t.after(() => bridge.close());
  target.on("message", (packet, remote) => {
    const { address, args } = osc.readPacket(packet, { metadata: false });
    if (address === "/live/device/set/parameter/value") {
      writes.push(args);
      return;
    }
    if (address === "/live/device/start_listen/parameter/value") {
      assert.deepEqual(args, [0, 0, 0]);
      return target.send(osc.writePacket({ address: "/live/device/get/parameter/value", args: [...args, 345.25] }),
        remote.port, "127.0.0.1");
    }
    const replies = {
      "/live/application/get/version": [12, 1, 0],
      "/live/song/get/track_names": ["Bass", "Audio"],
      "/live/track/get/devices/name": ["Filter"],
      "/live/device/get/parameters/name": ["Frequency"],
      "/live/device/get/parameters/min": [20],
      "/live/device/get/parameters/max": [20000],
      "/live/device/get/parameters/value": [120.5]
    };
    assert.ok(Object.hasOwn(replies, address), address);
    target.send(osc.writePacket({ address, args: [...args, ...replies[address]] }), remote.port, "127.0.0.1");
  });
  assert.equal(await bridge.connect(), "12.1.0");
  assert.deepEqual(await bridge.tracks(), [{ index: 0, name: "Bass" }, { index: 1, name: "Audio" }]);
  assert.deepEqual(await bridge.devices(0), [
    { name: "Filter", index: 0, parameters: [{ index: 0, name: "Frequency", value: 120.5, min: 20, max: 20000 }] }
  ]);
  const completed = new Promise((resolve, reject) => {
    assert.equal(bridge.setParameter([0, 0, 0], 456.75, (error) => error ? reject(error) : resolve()), true);
  });
  await completed;
  assert.equal(bridge.listenParameter([0, 0, 0], true), true);
  assert.deepEqual(await observation, [0, 0, 0, 345.25]);
  assert.deepEqual(writes, [[0, 0, 0, 456.75]]);
});

test("AbletonOSC lanes play all assignments, learn manual changes, restore exact values and fence deleted tracks", async () => {
  const state = new SGridState();
  assert.equal(state.setParameterDevice(1, "live", 0, { index: 0, name: "Bass" }), null);
  const names = ["Cutoff", "Resonance", "Drive", "Mix"];
  for (const [parameter, name] of names.entries()) {
    assert.equal(state.setParameterAssignment(1, parameter, {
      id: name, name, native: { device: 0, deviceName: "Filter", parameter, parameterName: name }
    }), null);
    state.setParameterStep(1, 1, parameter, 0, { lock: 127 - parameter });
  }
  const writes = [];
  const listeners = [];
  let tracks = [{ index: 0, name: "Bass" }, { index: 1, name: "Audio" }];
  let onValue;
  let now = 0;
  let connections = 0;
  const controller = new AbletonPlayback({
    now: () => now,
    changed: configure,
    status: () => {},
    open(options) {
      onValue = options.onValue;
      return {
        connect: async () => (connections++, "12.4"),
        tracks: async () => tracks,
        deviceNames: async () => ["Filter"],
        parameterProperty: async (_track, _device, key) =>
          key === "name" ? names : Array(4).fill({ min: 20, max: 20000, is_quantized: false }[key]),
        parameterValue: async () => [831.375],
        listenParameter: (address, enabled) => (listeners.push([address[2], enabled]), true),
        setParameter: (address, value) => (writes.push([address, value]), true)
      };
    }
  });
  const playback = new ParameterPlayback({
    send: () => assert.fail("Sent a Live lock as MIDI"),
    sendLive: (lane, value, timing) => controller.write(lane, value, timing),
    now: () => now, available: () => false, invalidate: () => {}, report: () => {}
  });
  playback.owner = true;
  function configure() {
    playback.configure(controller.enrich(state.parameterConfig()));
  }
  await controller.poll(state.parameterConfig());
  assert.equal(connections, 1);
  assert.deepEqual(listeners, [[0, true], [1, true], [2, true], [3, true]]);
  const visits = state.tick(false, null, 0).parameterVisits;
  visits.forEach((visit) => playback.visit(visit));
  assert.equal(writes.length, 4);
  assert.deepEqual(writes[0], [[0, 0, 0], 20000]);
  onValue([0, 0, 0, 20000]); // The lock's own feedback.
  assert.equal(playback.tracks[1].lanes[0].live.value, 831.375);
  now = 30;
  onValue([0, 0, 0, 945.125]);
  assert.equal(playback.tracks[1].lanes[0].live.value, 945.125);
  visits.forEach((visit) => playback.visit(visit));
  assert.equal(writes.length, 5);
  playback.reset();
  assert.deepEqual(writes.slice(-4), [
    [[0, 0, 0], 945.125], [[0, 0, 1], 831.375], [[0, 0, 2], 831.375], [[0, 0, 3], 831.375]
  ]);

  tracks = [{ index: 0, name: "Audio" }];
  await controller.poll(state.parameterConfig());
  assert.match(playback.tracks[1].lanes[0].liveProblem, /Bass.*deleted/);
  visits.forEach((visit) => playback.visit(visit));
  assert.equal(writes.length, 9);
  state.pages[1].parameterLanes[0].inactive = true;
  const reopened = new SGridState();
  assert.equal(reopened.loadSnapshot(state.snapshot()), true);
  assert.equal(reopened.parameterConfig().tracks[1].lanes[0].inactive, true);
});

test("Operator Pe Peak lock feedback leaves the default intact when Live truncates its value", async () => {
  const state = new SGridState();
  state.setParameterDevice(2, "live", 0, { index: 12, name: "13-Operator" });
  assert.equal(state.setParameterAssignment(2, 0, {
    id: "operator-peak", native: { device: 0, deviceName: "Operator", parameter: 127, parameterName: "Pe Peak" }
  }), null);
  const address = [12, 0, 127];
  const writes = [];
  let now = 0;
  let current = -12;
  let onValue;
  const controller = new AbletonPlayback({
    now: () => now,
    changed() {},
    status() {},
    open(options) {
      onValue = options.onValue;
      return {
        connect: async () => "12.4",
        version: async () => [12, 4],
        tracks: async () => Array.from({ length: 13 }, (_, index) => ({
          index, name: index === 12 ? "13-Operator" : `Track ${index + 1}`
        })),
        deviceNames: async () => ["Operator"],
        parameterProperty: async (_track, _device, key) =>
          Array(128).fill({ name: "Pe Peak", min: -48, max: 48, is_quantized: false }[key]),
        parameterValue: async () => [current],
        listenParameter: () => true,
        setParameter: (_address, value) => (writes.push(value), true)
      };
    }
  });
  const lane = () => controller.enrich(state.parameterConfig()).tracks[2].lanes[0];
  const feedback = (value) => onValue([...address, value]);
  await controller.poll(state.parameterConfig());
  for (const [lock, reported] of [[56, -5], [100, 27], [40, -17], [73, 7]]) {
    assert.equal(controller.write(lane(), lock, { kind: "boundary" }), true);
    assert.equal(Math.trunc(writes.at(-1)), reported);
    feedback(reported);
    assert.equal(lane().live.value, -12);
  }
  feedback(-17);
  assert.equal(lane().live.value, -12, "earlier feedback can arrive after a newer write");
  now = 600;
  feedback(7);
  assert.equal(lane().live.value, -12, "the current lock can be reported after the echo window");
  now = 2800;
  current = 7;
  await controller.poll(state.parameterConfig());
  assert.equal(lane().live.value, -12, "readback of a held lock preserves the default");
  feedback(-10);
  assert.equal(lane().live.value, -10, "a change made in Live updates the default");
  assert.equal(controller.write(lane(), 0, { kind: "restore" }), true);
  assert.equal(writes.at(-1), -10);
});

test("Max for Live reads assigned targets on binding and layout changes and receives defaults by subscription", async () => {
  const state = new SGridState();
  state.setParameterDevice(1, "live", 0, { index: 0, name: "Bass" });
  assert.equal(state.setParameterAssignment(1, 0, {
    id: "cutoff", native: { device: 0, deviceName: "Filter", parameter: 1, parameterName: "Cutoff" }
  }), null);

  let callbacks;
  let now = 0;
  let refreshes = 0;
  let updates = 0;
  let healthChecks = 0;
  const reads = [];
  const subscriptions = [];
  const writes = [];
  const acknowledgements = [];
  const target = [0, 0, 1];
  const controller = new AbletonPlayback({
    now: () => now,
    changed: () => updates++,
    catalogChanged: () => refreshes++,
    status() {},
    open(options) {
      callbacks = options;
      return {
        assignedOnly: true,
        liveCatalog: true,
        connect: async () => "2",
        version: async () => { healthChecks++; },
        tracks: async () => (reads.push("tracks"), [{ index: 0, name: "Bass" }]),
        deviceNames: async (track) => (reads.push(track), ["Filter"]),
        parameterDetails: async (address) => {
          reads.push(address);
          return { name: "Cutoff", min: 0, max: 127, value: 30, quantized: true };
        },
        parameterProperty: assert.fail,
        parameterValue: assert.fail,
        listenParameter: (address, enabled) => (subscriptions.push([address, enabled]), true),
        setParameter: (address, value, completed) => {
          writes.push([address, value]);
          acknowledgements.push(completed);
          return true;
        }
      };
    }
  });

  const poll = () => controller.poll(state.parameterConfig());
  const lane = () => controller.enrich(state.parameterConfig()).tracks[1].lanes[0];
  await poll();
  for (let i = 1; i <= 20; i++) {
    now = i * 1000;
    await poll();
  }
  assert.ok(healthChecks > 0);
  assert.deepEqual(reads, ["tracks", 0, target]);
  assert.deepEqual(subscriptions, [[target, true]]);
  assert.equal(updates, 1);

  for (const value of [30, 70, 70]) assert.equal(controller.write(lane(), value, { kind: "boundary" }), true);
  assert.deepEqual(writes, [[target, 70]]);
  callbacks.onValue([0, 0, 2, 20]);
  callbacks.onValue([...target, 30]); // The initial subscription response arrives after the first write.
  assert.equal(controller.write(lane(), 50, { kind: "intermediate" }), false);
  assert.equal(controller.write(lane(), 90, { kind: "boundary" }), false);
  now += 1500;
  callbacks.onValue([...target, 70]); // Live can report an older lock after the usual echo window.
  acknowledgements[0]();
  assert.equal(controller.write(lane(), 90, { kind: "boundary", noteDeadline: true, targetAtMs: performance.timeOrigin + now - 20 }), false);
  assert.equal(controller.write(lane(), 90, { kind: "boundary" }), true);
  acknowledgements[1]();
  callbacks.onValue([...target, 90]);
  assert.equal(lane().live.value, 30);
  assert.equal(updates, 1);

  callbacks.onValue([...target, 40]);
  callbacks.onValue([...target, 40]);
  assert.equal(lane().live.value, 40);
  assert.equal(updates, 2);

  callbacks.onLayout();
  await poll();
  assert.equal(refreshes, 1);
  assert.deepEqual(reads, ["tracks", 0, target, "tracks", 0, target]);
  assert.deepEqual(subscriptions, [[target, true]]);
  assert.equal(lane().live.value, 40);
});
