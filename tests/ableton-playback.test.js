import assert from "node:assert/strict";
import dgram from "node:dgram";
import test from "node:test";
import { MaxForLiveBridge } from "../server/max-for-live.js";
import { AbletonPlayback } from "../server/ableton-playback.js";
import { SGridState } from "../server/state.js";
import { ParameterPlayback } from "../public/parameter-playback.js";
import { mountAbletonBrowser } from "../public/ableton-browser.js";
import { formatParameterValue } from "../public/parameter-target.js";

test("knob readouts distinguish native values from host-formatted labels", () => {
  const frequency = { adapter: "live", live: { min: 20, max: 20000, value: 2500, display: "2500 Hz" } };
  assert.equal(formatParameterValue(frequency, 16, { baseline: true }), "2.5\u202fkHz");
  assert.equal(formatParameterValue(frequency, 127), "20000");
  const mix = { adapter: "live", live: { min: 0, max: 1, value: 0.32, display: "32 %" } };
  assert.equal(formatParameterValue(mix, 41, { baseline: true }), "32\u202f%");
  assert.equal(formatParameterValue(mix, 80), "0.6299");
  assert.equal(formatParameterValue({ adapter: "live", live: { min: -48, max: 48, value: 0, quantized: true } }, 80), "12");
  assert.equal(formatParameterValue({}, 127), "127");
});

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
    value: "", dataset: {}, children: [], classList: { toggle() {} },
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
    ["data-live-reconnect", "data-live-connection", "data-live-refresh", "data-live-browse-all"],
    (key) => [`[${key}]`, control()]));
  const root = { querySelector: (key) => controls.get(key) };
  const form = { ...root, elements: { liveTrack: control(), liveParameter: control() } };
  const commands = [];
  let allowAllTracks = true;
  const browser = mountAbletonBrowser({ root, form, send: (command) => (commands.push(command), true), changed() {},
    allowAllTracks: () => allowAllTracks, enableAllTracks: () => { allowAllTracks = true; } });
  browser.connection({ version: "2" });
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
  assert.equal(form.elements.liveParameter.children[1].dataset.deviceIndex, "0");
  form.elements.liveParameter.value = "0/1";
  assert.match(browser.sync(false), /Current value 250/);
  assert.deepEqual(browser.selected().native, { device: 0, parameter: 1, deviceName: "Filter", parameterName: "Cutoff" });
  browser.connection({ version: "2", bridge: "Max for Live" });
  assert.equal(controls.get("[data-live-connection]").textContent, "Connected via Max for Live");
  controls.get("[data-live-reconnect]").onclick();
  assert.deepEqual(commands.at(-1), { type: "live_reconnect" });

  allowAllTracks = false;
  const route = { outId: "iac-1", port: " IAC Bus 1 ", channel: 4 };
  const tracks = [
    { index: 0, name: "Bass", midiInput: { port: "IAC (Bus 1)", channel: 4, allPorts: false } },
    { index: 1, name: "Audio", midiInput: null },
    { index: 2, name: "Keys", midiInput: { port: "IAC Bus 1", channel: 7, allPorts: false } }
  ];
  const liveTrack = form.elements.liveTrack;
  liveTrack.onchange = () => browser.show(browser.trackChoice(), null, route);
  browser.reload();
  browser.show(null, null, route);
  browser.receive({ requestId: 3, tracks: [...tracks,
    { index: 3, name: "All channels", midiInput: { port: "IAC Bus 1", channel: null, allPorts: false } },
    { index: 4, name: "All ports", midiInput: { port: "All Ins", channel: 4, allPorts: true } }
  ] });
  assert.deepEqual(liveTrack.children.map(({ value }) => value), ["", "0"]);
  assert.equal(liveTrack.value, "0");
  assert.deepEqual(commands.at(-1), { type: "live_read_devices", requestId: 4, track: 0 });
  browser.receive({ requestId: 4, devices: [] });
  browser.reload();
  browser.show(null, null, route);
  browser.receive({ requestId: 5, tracks: [...tracks, {
    index: 3, name: "Layer", midiInput: { port: "IAC Bus 1", channel: 4, allPorts: false }
  }] });
  assert.deepEqual(liveTrack.children.map(({ value }) => value), ["", "0", "3"]);
  assert.equal(liveTrack.value, "");
  assert.deepEqual(commands.at(-1), { type: "live_list_tracks", requestId: 5 });

  browser.reload();
  browser.receive({ requestId: 6, tracks: [{ index: 0, name: "Bass" }] });
  const browseAll = controls.get("[data-live-browse-all]");
  assert.match(browser.sync(false), /Studio Grid Bridge\.amxd loaded in Ableton Live/);
  assert.equal(browseAll.hidden, false);
  assert.equal(allowAllTracks, false);
  browseAll.onclick();
  assert.equal(allowAllTracks, true);

  allowAllTracks = false;
  browser.show(null, null, { outId: "" });
  assert.equal(browseAll.hidden, false);
  assert.equal(browser.sync(false), "Choose a Live track.");
  assert.equal(browseAll.hidden, true);
  assert.deepEqual(liveTrack.children.map(({ value }) => value), ["", "0"]);
  assert.equal(liveTrack.value, "");

  const launcher = { launcher: true };
  liveTrack.onchange = () => browser.show(browser.trackChoice(), null, launcher);
  browser.reload();
  browser.show(null, null, launcher);
  browser.receive({ requestId: 7, tracks: [...tracks, { index: 3, name: "Main", midiInput: null }] });
  assert.deepEqual(liveTrack.children.map(({ value }) => value), ["", "3"]);
  assert.equal(liveTrack.value, "3");
  assert.deepEqual(commands.at(-1), { type: "live_read_devices", requestId: 8, track: 3 });
  browser.receive({ requestId: 8, devices: [] });
  allowAllTracks = true;
  browser.show(browser.trackChoice(), null, launcher);
  assert.deepEqual(liveTrack.children.map(({ value }) => value), ["", "0", "1", "2", "3"]);
  assert.equal(liveTrack.value, "3");
});

test("the Live adapter stays disconnected when Studio Grid Bridge cannot connect", async (t) => {
  const sockets = t.mock.method(dgram, "createSocket");
  t.mock.method(MaxForLiveBridge.prototype, "connect", async () => { throw new Error("Bridge unavailable"); });
  const statuses = [];
  const controller = new AbletonPlayback({ changed: assert.fail, status: (status) => statuses.push(status) });
  await controller.poll({ tracks: [] });
  assert.equal(sockets.mock.callCount(), 1);
  assert.equal(controller.bridge, null);
  assert.deepEqual(statuses, [{ version: null, error: undefined }]);
});

test("Max for Live lanes play all assignments, learn manual changes, restore exact values and fence deleted tracks", async () => {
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
  let onValue, onLayout;
  let now = 0;
  let connections = 0;
  const controller = new AbletonPlayback({
    now: () => now,
    changed: configure,
    status: () => {},
    open(options) {
      ({ onValue, onLayout } = options);
      return {
        connect: async () => (connections++, "2"),
        tracks: async () => tracks,
        deviceNames: async () => ["Filter"],
        parameterDetails: async (address) => ({ name: names[address[2]], min: 20, max: 20000, value: 831.375 }),
        listenParameter: (address, enabled) => (listeners.push([address[2], enabled]), true),
        setParameter: (address, value, completed) => (writes.push([address, value]), completed(), true)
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
  onLayout();
  await controller.poll(state.parameterConfig());
  assert.match(playback.tracks[1].lanes[0].liveProblem, /Bass.*deleted/);
  visits.forEach((visit) => playback.visit(visit));
  assert.equal(writes.length, 9);
  state.pages[1].parameterLanes[0].inactive = true;
  const reopened = new SGridState();
  assert.equal(reopened.loadSnapshot(state.snapshot()), true);
  assert.equal(reopened.parameterConfig().tracks[1].lanes[0].inactive, true);
});

test("Live drops expired locks and stale slide samples while a bridge reply is delayed", async () => {
  const state = new SGridState();
  state.setParameterDevice(1, "live", 0, { index: 0, name: "Bass" });
  assert.equal(state.setParameterAssignment(1, 0, {
    id: "cutoff", native: { device: 0, deviceName: "Filter", parameter: 0, parameterName: "Cutoff" }
  }), null);
  const trace = [];
  const writes = [];
  let now = 100;
  const controller = new AbletonPlayback({
    now: () => now,
    changed() {},
    status() {},
    trace: (stage, fields) => trace.push({ stage, ...fields }),
    open: () => ({
      connect: async () => "2",
      tracks: async () => [{ index: 0, name: "Bass" }],
      deviceNames: async () => ["Filter"],
      parameterDetails: async () => ({ name: "Cutoff", min: 0, max: 127, value: 64 }),
      listenParameter: () => true,
      setParameter: (_address, value, complete) => (writes.push({ value, complete }), true)
    })
  });
  await controller.poll(state.parameterConfig());
  const lane = controller.enrich(state.parameterConfig()).tracks[1].lanes[0];
  const write = (value, kind, deadline) => controller.write(lane, value, {
    kind, ...(deadline != null && { noteDeadline: true, targetAtMs: performance.timeOrigin + deadline })
  });
  assert.equal(write(20, "intermediate"), true);
  assert.equal(write(25, "intermediate"), false);
  assert.equal(write(40, "boundary", 110), true);
  assert.equal(write(50, "boundary", 120), false);
  now = 126;
  writes.forEach(({ complete }) => complete());
  assert.equal(write(50, "boundary", 120), false);
  assert.equal(write(60, "boundary", 140), true);
  assert.deepEqual(writes.map(({ value }) => value), [20, 40, 60]);
  assert.deepEqual(trace.filter(({ stage }) => stage === "live-write-skipped").map(({ reason }) => reason),
    ["parameter-write-in-flight", "parameter-write-in-flight", "note-deadline-passed"]);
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
  let onValue;
  const controller = new AbletonPlayback({
    now: () => now,
    changed() {},
    status() {},
    open(options) {
      onValue = options.onValue;
      return {
        connect: async () => "2",
        version: async () => "2",
        tracks: async () => Array.from({ length: 13 }, (_, index) => ({
          index, name: index === 12 ? "13-Operator" : `Track ${index + 1}`
        })),
        deviceNames: async () => ["Operator"],
        parameterDetails: async () => ({ name: "Pe Peak", min: -48, max: 48, value: -12 }),
        listenParameter: () => true,
        setParameter: (_address, value, completed) => (writes.push(value), completed(), true)
      };
    }
  });
  const lane = () => controller.enrich(state.parameterConfig()).tracks[2].lanes[0];
  const feedback = (value, label) => onValue([...address, value], label);
  await controller.poll(state.parameterConfig());
  feedback(-12, "-12 dB");
  assert.equal(lane().live.display, "-12 dB");
  for (const [lock, reported] of [[56, -5], [100, 27], [40, -17], [73, 7]]) {
    assert.equal(controller.write(lane(), lock, { kind: "boundary" }), true);
    assert.equal(Math.trunc(writes.at(-1)), reported);
    feedback(reported, `${reported} dB`);
    assert.equal(lane().live.value, -12);
    assert.equal(lane().live.display, "-12 dB");
  }
  feedback(-17);
  assert.equal(lane().live.value, -12, "earlier feedback can arrive after a newer write");
  now = 600;
  feedback(7);
  assert.equal(lane().live.value, -12, "the current lock can be reported after the echo window");
  now = 2800;
  await controller.poll(state.parameterConfig());
  assert.equal(lane().live.value, -12, "a bridge health check preserves the default");
  feedback(-10);
  assert.equal(lane().live.value, -10, "a change made in Live updates the default");
  assert.equal(lane().live.display, undefined, "a different default clears the previous formatted label");
  assert.equal(controller.write(lane(), 0, { kind: "restore" }), true);
  assert.equal(writes.length, 4, "restoring skips a value already set by the user");
  assert.equal(controller.write(lane(), 127, { kind: "boundary" }), true);
  assert.equal(controller.write(lane(), 0, { kind: "restore" }), true);
  assert.equal(writes.at(-1), -10);
});

test("Max for Live binds mixer sends directly and receives defaults by subscription", async () => {
  const state = new SGridState();
  const sendDeviceIndex = 2147483647;
  state.setParameterDevice(1, "live", 0, { index: 0, name: "Bass" });
  assert.equal(state.setParameterAssignment(1, 0, {
    id: "reverb", native: { device: sendDeviceIndex, deviceName: "Mixer Sends", parameter: 1, parameterName: "Send B — Reverb" }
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
  const target = [0, sendDeviceIndex, 1];
  const controller = new AbletonPlayback({
    now: () => now,
    changed: () => updates++,
    catalogChanged: () => refreshes++,
    status() {},
    open(options) {
      callbacks = options;
      return {
        sendDeviceIndex,
        liveCatalog: true,
        connect: async () => "2",
        version: async () => { healthChecks++; },
        tracks: async () => (reads.push("tracks"), [{ index: 0, name: "Bass" }]),
        deviceNames: async () => assert.fail("Mixer sends are independent of device indexes"),
        parameterDetails: async (address) => {
          reads.push(address);
          return { name: "Send B — Reverb", min: 0, max: 127, value: 30, quantized: true };
        },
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
  assert.deepEqual(reads, ["tracks", target]);
  assert.deepEqual(subscriptions, [[target, true]]);
  assert.equal(updates, 1);

  for (const value of [30, 70, 70]) assert.equal(controller.write(lane(), value, { kind: "boundary" }), true);
  assert.deepEqual(writes, [[target, 70]]);
  callbacks.onValue([0, sendDeviceIndex, 2, 20]);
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
  assert.deepEqual(reads, ["tracks", target, "tracks", target]);
  assert.deepEqual(subscriptions, [[target, true]]);
  assert.equal(lane().live.value, 40);
});
