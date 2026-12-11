import assert from "node:assert/strict";
import console from "node:console";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, URL } from "node:url";
import { parseArgs } from "node:util";
import { DEFAULT_G2_LOCK_LEAD_MS, DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS, PPQN } from "../../public/midi-clock.js";
import { liveValueFromLock, parameterAddressKey } from "../../public/parameter-target.js";
import { LIVE_SEND_GROUP, MaxForLiveBridge } from "../../server/max-for-live.js";
import { NordG2ParameterAdapter, nordG2Target } from "../../server/nord-g2-parameter.js";
import { withNordG2Usb } from "../../server/nord-g2-usb.js";
import { SGridState } from "../../server/state.js";
import { now, openClient, play, playedNotes, waitFor } from "../fixtures/lock-playback-client.js";
import { liveFixtureTrackName, startLiveLockDevice } from "../fixtures/live-lock-device.mjs";

const baseline = [30, 40, 50, 60];
const lockValue = (track, lane, step) => 64 + (step + track * baseline.length + lane) % 64;

function settings() {
  const { values } = parseArgs({ options: {
    adapter: { type: "string", default: "live" },
    tracks: { type: "string", default: "8" },
    steps: { type: "string", default: "32" },
    bpm: { type: "string", default: "240" },
    "latency-ms": { type: "string", default: "2" },
    "lead-ms": { type: "string" },
    "live-targets": { type: "string" },
    "g2-targets": { type: "string" },
    help: { type: "boolean" }
  } });
  if (values.help) return;
  const integer = (name, min, max, fallback) => {
    const raw = values[name] ?? fallback;
    const value = Number(raw);
    if (String(raw).trim() === "" || !Number.isInteger(value) || value < min || value > max) {
      throw new Error(`--${name} must be an integer from ${min} to ${max}`);
    }
    return value;
  };
  const { adapter } = values;
  if (adapter !== "live" && adapter !== "g2") throw new Error("--adapter must be live or g2");
  if (values["live-targets"] && adapter !== "live") throw new Error("--live-targets requires the Live adapter");
  if (values["g2-targets"] && adapter !== "g2") throw new Error("--g2-targets requires the G2 adapter");
  return {
    adapter, tracks: integer("tracks", 1, 8), steps: integer("steps", 2, 64), bpm: integer("bpm", 40, 300),
    latencyMs: integer("latency-ms", 0, 100),
    leadMs: integer("lead-ms", 0, 100, adapter === "g2" ? DEFAULT_G2_LOCK_LEAD_MS : DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS),
    liveTargets: values["live-targets"], g2Targets: values["g2-targets"]
  };
}

const equalValue = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
  Math.abs(a - b) <= Math.max(0.000001, Math.abs(b) * 0.000001);

function findUnique(items, name) {
  const matches = items.filter((item) => item.name === name);
  assert.equal(matches.length, 1, `Expected exactly one “${name}”`);
  return matches[0];
}

async function prepareLive(reader, config, addresses) {
  const catalog = await reader.tracks();
  const wanted = config.liveTargets
    ? JSON.parse(await readFile(config.liveTargets, "utf8"))
    : Array.from({ length: config.tracks }, (_, track) => ({
      track: liveFixtureTrackName(track), device: "Test Instrument", parameters: baseline.map((_, lane) => `Parameter ${lane + 1}`)
    }));
  assert.ok(Array.isArray(wanted) && wanted.length === config.tracks, "Provide one Live target entry per --tracks");
  const targets = [];
  const used = new Set();
  for (const [track, target] of wanted.entries()) {
    const liveTrack = findUnique(catalog, target.track);
    const devices = (await reader.deviceNames(liveTrack.index)).map((name, index) => ({ name, index }));
    if (reader.sendDeviceIndex != null) devices.push({ name: LIVE_SEND_GROUP, index: reader.sendDeviceIndex });
    const device = findUnique(devices, target.device);
    const parameters = await reader.readParameters(liveTrack.index, device.index);
    assert.ok(Array.isArray(target.parameters) && target.parameters.length === baseline.length, "Provide four parameter names per track");
    const lanes = [];
    for (const [lane, name] of target.parameters.entries()) {
      const parameter = findUnique(parameters, name);
      assert.equal(parameter.writable, true, `Parameter “${name}” is unavailable for editing`);
      const address = [liveTrack.index, device.index, parameter.index];
      const { id, ...details } = await reader.parameterDetails(address);
      assert.ok(!used.has(id), `Parameter “${name}” appears twice in the load test`);
      used.add(id);
      const expected = Array.from({ length: config.steps }, (_, step) => liveValueFromLock(lockValue(track, lane, step), details));
      assert.ok(expected.every((value, step) => !equalValue(value, details.value) &&
        expected.slice(0, step).every((prior) => !equalValue(prior, value))),
      `Parameter “${name}” needs a distinct value for each step, different from its starting value`);
      addresses.set(address.join("/"), { track, lane });
      lanes.push({ id, address, baseline: details.value, expected,
        native: { device: device.index, deviceName: device.name, parameter: parameter.index, parameterName: name } });
    }
    targets.push({ liveTrack, lanes });
  }
  return targets;
}

async function prepareG2(client, config, addresses) {
  const wanted = JSON.parse(await readFile(config.g2Targets, "utf8"));
  assert.ok(Array.isArray(wanted) && wanted.length === config.tracks, "Provide one G2 target entry per --tracks");
  const patches = new Map();
  const targets = [];
  for (const [track, target] of wanted.entries()) {
    const { slot, parameters } = target;
    assert.ok(Number.isInteger(slot) && slot >= 0 && slot < 4, "G2 slots are numbered 0–3");
    assert.ok(Array.isArray(parameters) && parameters.length === baseline.length, "Provide four G2 parameter addresses per track");
    if (!patches.has(slot)) {
      const requestId = 10 + slot;
      client.send(patches.size ? "g2_read_patch" : "g2_connect", { slot, requestId, target: true });
      const reply = await client.wait("g2_patch", (message) => message.requestId === requestId);
      assert.equal(reply.error, undefined);
      patches.set(slot, reply.patch);
    }
    const patch = patches.get(slot);
    const lanes = parameters.map(([area, module, parameter], lane) => {
      const original = nordG2Target(patch, { slot, area, module, parameter, variation: patch.activeVariation });
      const { min, max } = original.parameter;
      assert.ok(Number.isInteger(min) && Number.isInteger(max) && max - min >= config.steps,
        `G2 slot ${slot + 1}, module ${module}, parameter ${parameter} needs ${config.steps} distinct test values`);
      // Use the nearest distinct values to the original to limit the size of temporary edits.
      const expected = Array.from({ length: max - min + 1 }, (_, index) => min + index)
        .filter((value) => value !== original.value)
        .sort((a, b) => Math.abs(a - original.value) - Math.abs(b - original.value))
        .slice(0, config.steps);
      const native = { area, module, parameter, min, max, type: original.address.type, topology: patch.topology };
      const key = parameterAddressKey({ slot, native });
      assert.ok(!addresses.has(key), "Each G2 lane must address a different parameter");
      addresses.set(key, { track, lane });
      return { native, original, baseline: original.value, expected, locks: expected };
    });
    targets.push({ slot, lanes });
  }
  return targets;
}

function buildSet({ adapter, tracks, steps, bpm }, patch, targets) {
  const set = new SGridState();
  set.setTempo(bpm);
  for (let track = 0; track < tracks; track++) {
    const page = track + 1;
    const target = targets?.[track];
    set.setPage(page);
    set.setMidiConfig(page, { outId: "load-test", channel: page });
    set.setPatternLength(page, 1, steps);
    assert.equal(set.setParameterDevice(page, adapter, target?.slot ?? 0, target?.liveTrack), null);
    for (const [lane, value] of baseline.entries()) {
      const native = target?.lanes[lane].native ??
        { area: 1, module: track + 3, parameter: lane, type: 19, min: 0, max: 127, topology: patch.topology };
      const initial = target?.lanes[lane].baseline ?? value;
      assert.equal(set.setParameterAssignment(page, lane, { id: `load-${track}-${lane}`, native, baseline: { value: initial } }), null);
    }
    for (let step = 0; step < steps; step++) {
      set.toggleStep(step % 16, 6);
      for (const lane of baseline.keys()) {
        set.setParameterStep(page, 1, lane, step, { lock: target?.lanes[lane].locks?.[step] ?? lockValue(track, lane, step) });
      }
      if (step % 16 === 15 && step + 1 < steps) set.setBarView(page, 1, (step + 1) / 16);
    }
  }
  return set.snapshot();
}

function timingStats(offsets) {
  const sorted = offsets.toSorted((a, b) => a - b);
  const percentile = (fraction) => sorted.length ? +sorted[Math.ceil(sorted.length * fraction) - 1].toFixed(2) : null;
  return { p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: percentile(1) };
}

function measure({ tracks, steps, bpm }, client, { generation, firstAt }, writes, targets) {
  const failures = { missingNotes: 0, lateNotes: 0, missingWrites: 0, lateWrites: 0, wrongAtDeadline: 0 };
  const offsets = [];
  const examples = [];
  for (let track = 0; track < tracks; track++) {
    const notes = playedNotes(client.messages, generation, track + 1);
    // Occurrence ticks are at 96 PPQN, or 24 internal ticks per sixteenth.
    const notesByStep = new Map(notes.map((note) => [note.triggerTick / PPQN, note]));
    failures.missingNotes += Math.abs(steps - notes.length);
    failures.lateNotes += notes.filter(({ receivedAt, at }) => receivedAt > at).length;
    for (const lane of baseline.keys()) {
      const history = writes.filter((write) => write.track === track && write.lane === lane);
      for (let index = 0; index < steps; index++) {
        const noteAt = notesByStep.get(index)?.at ?? firstAt + index * 15000 / bpm;
        const target = targets?.[track].lanes[lane];
        const expected = target?.expected[index] ?? lockValue(track, lane, index);
        const match = history.find(({ value }) => equalValue(value, expected));
        const actual = history.findLast(({ at }) => at <= noteAt)?.value ?? target?.baseline ?? baseline[lane];
        const result = !match ? "missingWrites" : match.at > noteAt ? "lateWrites" :
          !equalValue(actual, expected) ? "wrongAtDeadline" : null;
        if (match) offsets.push(match.at - noteAt);
        if (result) {
          failures[result]++;
          if (examples.length < 8) examples.push({ track: track + 1, lane: lane + 1, step: index + 1, expected, actual, result });
        }
      }
    }
  }
  return {
    requestedWrites: tracks * baseline.length * steps,
    confirmedWrites: offsets.length,
    failures, examples,
    relativeToNoteMs: timingStats(offsets)
  };
}

async function benchmark(config) {
  const { adapter, tracks, steps, bpm, leadMs, latencyMs, liveTargets, g2Targets } = config;
  const directory = await mkdtemp(join(tmpdir(), "studio-grid-lock-load-"));
  const g2Log = join(directory, "g2.jsonl");
  const g2Binary = fileURLToPath(new URL(g2Targets ? "../../bridges/g2/build/g2-usb" : "../fixtures/g2-lock-device.mjs", import.meta.url));
  let live;
  let server;
  let disconnect;
  let client;
  let reader;
  let targets;
  let running = false;
  let g2Restoration;
  async function restoreHardwareG2() {
    await disconnect?.();
    return withNordG2Usb(g2Binary, async (usb) => {
      const device = new NordG2ParameterAdapter(usb);
      let verified = 0;
      let recovered = 0;
      for (const slot of new Set(targets.map((target) => target.slot))) {
        const patch = await device.discover(slot);
        for (const { lanes } of targets.filter((target) => target.slot === slot)) {
          for (const { original, expected } of lanes) {
            const current = nordG2Target(patch, original.address);
            assert.deepEqual(current.context, original.context, `G2 slot ${slot + 1} changed during the test`);
            if (current.value !== original.value) {
              assert.ok(expected.includes(current.value), `G2 slot ${slot + 1} contains a value changed outside the test`);
              await device.write(current, original.value);
              recovered++;
            }
            verified++;
          }
        }
      }
      return { verified, recovered };
    });
  }
  async function liveValues() {
    const values = [];
    for (const { lanes } of targets) {
      values.push(await Promise.all(lanes.map(async ({ address }) => (await reader.parameterValue(address))[0])));
    }
    return values;
  }
  async function stopAndVerifyLive() {
    client.send("transport", { action: "stop", source: "internal", requestId: 3 });
    await client.wait("transport_ack", (reply) => reply.requestId === 3 && !reply.running);
    if (reader) {
      const restored = (values) => values.every((row, track) => row.every((value, lane) =>
        equalValue(value, targets[track].lanes[lane].baseline)));
      try {
        await waitFor(async () => restored(await liveValues()), "Live default readback after Stop");
      } catch {
        // A Stop acknowledgement only confirms the sequencer stopped. Recover and verify any untouched test target.
        const values = await liveValues();
        for (const [track, row] of values.entries()) {
          for (const [lane, value] of row.entries()) {
            const target = targets[track].lanes[lane];
            if (equalValue(value, target.baseline)) continue;
            assert.ok(target.expected.some((expected) => equalValue(value, expected)),
              `Live track ${track + 1} lane ${lane + 1} changed outside the test`);
            await reader.request("set", { parameterId: target.id, value: target.baseline });
          }
        }
        assert.ok(restored(await liveValues()), "Could not verify restoration on all Live targets");
      }
    }
    running = false;
  }
  try {
    // Keep the sequencer off the user's running bridge even when testing G2.
    if (!liveTargets) live = await startLiveLockDevice({ tracks, latencyMs });
    await writeFile(g2Log, "");
    process.env.STUDIO_GRID_G2_USB_HELPER = g2Binary;
    process.env.STUDIO_GRID_TEST_G2_LOG = g2Log;
    process.env.STUDIO_GRID_TEST_G2_TRACKS = String(tracks);
    process.env.STUDIO_GRID_TEST_G2_LATENCY_MS = String(latencyMs);
    process.env.STUDIO_GRID_G2_LOCK_LEAD_MS = String(adapter === "g2" ? leadMs : 0);
    process.env.STUDIO_GRID_LIVE_LOCK_LEAD_MS = String(adapter === "live" ? leadMs : 0);
    const { startServer, disconnectNordG2, readConnectedNordG2Patches } = await import("../../server/index.js");
    disconnect = disconnectNordG2;
    const adapterOutcomes = {};
    const addresses = new Map();
    const feedback = [];
    const submitted = new Map();
    const replyTimes = [];
    const feedbackTimes = [];
    const g2Writes = [];
    const g2TransferTimes = [];
    server = await startServer(0, {
      host: "127.0.0.1", serialosc: false, liveBridgePort: live?.port, quiet: true,
      onLockTrace(stage, { kind, reason, address, occurrenceId, value }) {
        if (stage === "live-observed") {
          const target = addresses.get(address.join("/"));
          const at = now();
          if (target) feedback.push({ at, ...target, value });
          const start = submitted.get(JSON.stringify([occurrenceId, address]));
          if (start != null) feedbackTimes.push(at - start);
        }
        if (kind === "boundary" && stage === "live-write-submit") {
          submitted.set(JSON.stringify([occurrenceId, address]), now());
        }
        if (kind === "boundary" && stage === "live-write-complete") {
          const start = submitted.get(JSON.stringify([occurrenceId, address]));
          if (start != null) replyTimes.push(now() - start);
        }
        if (kind === "boundary" && stage === "g2-write-start") {
          submitted.set(JSON.stringify([occurrenceId, address]), now());
        }
        if (kind === "boundary" && stage === "g2-write-complete") {
          const at = now();
          const target = addresses.get(address);
          if (target) g2Writes.push({ at, ...target, value });
          const start = submitted.get(JSON.stringify([occurrenceId, address]));
          if (start != null) g2TransferTimes.push(at - start);
        }
        if (kind !== "boundary" || !["live-write-skipped", "live-write-failed", "g2-write-failed", "g2-cancelled", "g2-superseded"]
          .includes(stage)) return;
        const key = reason ?? stage;
        adapterOutcomes[key] = (adapterOutcomes[key] ?? 0) + 1;
      }
    });
    client = await openClient(server.address().port);
    const { send, wait, messages } = client;
    if (process.env.STUDIO_GRID_TEST_LOCK_TRACE) send("lock_trace_enable");
    send("subscribe_events");
    await wait("parameter_output_owner");
    send("set_parameter_playback_enabled", { enabled: true });
    let patch;
    if (g2Targets) {
      targets = await prepareG2(client, config, addresses);
    } else if (adapter === "g2") {
      send("g2_connect", { slot: 0, requestId: 1, target: true });
      const reply = await wait("g2_patch", (message) => message.requestId === 1);
      assert.equal(reply.error, undefined);
      patch = reply.patch;
    } else {
      await wait("live_status", (message) => message.version === "2");
      reader = new MaxForLiveBridge({ port: live?.port });
      await reader.connect();
      targets = await prepareLive(reader, config, addresses);
    }
    send("import_state", { snapshot: buildSet(config, patch, targets) });
    await wait("parameter_config", ({ config: state }) => state.tracks.slice(1, tracks + 1)
      .every((track) => track?.lanes.filter((lane) => lane?.live).length === baseline.length));
    running = true;
    const timing = await play(client, steps, bpm, 2, leadMs);
    // Leave time for the final batch to finish so that late writes can be distinguished from absent writes.
    await delay(250 + (g2Targets ? 0 : latencyMs * (adapter === "g2" ? tracks * baseline.length : 1)));
    // Read through the bridge before counting feedback, so a busy Live main thread can finish handling preceding writes.
    let readbackError;
    let finalValues = reader ? await liveValues().catch((error) => { readbackError = error.message; return null; }) : null;
    let patchReadMs;
    if (g2Targets) {
      const start = now();
      try {
        const patches = await readConnectedNordG2Patches([...new Set(targets.map((target) => target.slot))]);
        finalValues = targets.map(({ slot, lanes }) => lanes.map(({ original }) => {
          const current = nordG2Target(patches.get(slot), original.address);
          assert.deepEqual(current.context, original.context, `G2 slot ${slot + 1} changed during the test`);
          return current.value;
        }));
        patchReadMs = +(now() - start).toFixed(2);
      } catch (error) {
        readbackError = error.message;
      }
    }
    const writes = adapter === "live" ? [...(live?.writes ?? feedback)] :
      g2Targets ? g2Writes : (await readFile(g2Log, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse);
    const { relativeToNoteMs, ...report } = measure(config, client, timing, writes, targets);
    // Observer delivery is separately timed. An echo can arrive after the note even when the value was already applied.
    const observed = reader ? measure(config, client, timing, feedback, targets) : null;
    const finalReadbackMismatches = finalValues?.flatMap((values, track) =>
      values.filter((value, lane) => !equalValue(value, targets[track].lanes[lane].expected.at(-1)))).length ?? null;
    await stopAndVerifyLive();
    let defaultsRestored;
    if (g2Targets) {
      g2Restoration = await restoreHardwareG2();
      defaultsRestored = true;
    } else if (reader) {
      defaultsRestored = true;
    } else {
      // The G2 write command has no reply. Give its serialized restore writes time, then explicitly read the patch.
      await delay(150 + tracks * baseline.length * (latencyMs + 4));
      send("g2_read_patch", { slot: 0, requestId: 4 });
      const reply = await wait("g2_patch", (message) => message.requestId === 4);
      assert.equal(reply.error, undefined);
      defaultsRestored = reply.patch.areas[1].modules.every(({ parameters }) =>
        baseline.every((value, lane) => parameters[lane].values[0] === value));
    }
    const errors = messages.filter(({ type }) => ["parameter_error", "g2_output_error"].includes(type)).map(({ error }) => error);
    if (readbackError) errors.push(readbackError);
    const passed = defaultsRestored && !finalReadbackMismatches && !errors.length && !observed?.failures.missingWrites &&
      Object.values(report.failures).every((count) => count === 0);
    const feedbackReport = observed && {
      received: observed.confirmedWrites, missing: observed.failures.missingWrites,
      afterNote: observed.failures.lateWrites, relativeToNoteMs: observed.relativeToNoteMs
    };
    console.log(JSON.stringify({
      passed, config, timingSource: g2Targets ? "usb-write-completion" : liveTargets ? "live-observer" : "simulated-device",
      ...report, relativeToNoteMs, feedback: feedbackReport,
      liveRoundTripMs: reader ? { reply: timingStats(replyTimes), observer: timingStats(feedbackTimes) } : null,
      g2UsbTransferMs: adapter === "g2" ? timingStats(g2TransferTimes) : null,
      patchReadMs, g2Restoration,
      adapterOutcomes, finalReadbackMismatches, defaultsRestored, errors
    }, null, 2));
    if (!passed) process.exitCode = 1;
  } finally {
    if (running) await stopAndVerifyLive().catch(console.error);
    reader?.close();
    if (g2Targets && targets && !g2Restoration) await restoreHardwareG2().catch(console.error);
    await disconnect?.();
    if (client) {
      client.socket.terminate();
      await once(client.socket, "close");
    }
    if (server) await new Promise((resolve) => server.close(resolve));
    live?.close();
    await rm(directory, { recursive: true, force: true });
  }
}

try {
  const config = settings();
  if (config) await benchmark(config);
  else console.log("Usage: npm run locks:load -- [--adapter live|g2] [--tracks 1..8] [--steps 2..64] [--bpm 40..300] [--latency-ms 0..100] [--lead-ms 0..100] [--live-targets file.json] [--g2-targets file.json]");
} catch (error) {
  console.error(error);
  process.exitCode = 2;
}
