import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_G2_LOCK_LEAD_MS, DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS
} from "../public/midi-clock.js";
import { SGridState } from "../server/state.js";
import { openClient, play, playedNotes, waitFor } from "./fixtures/lock-playback-client.js";
import { startLiveLockDevice } from "./fixtures/live-lock-device.mjs";

const baseline = [30, 40, 50, 60];
const pages = { g2: 1, live: 2 };
const lead = Math.max(DEFAULT_G2_LOCK_LEAD_MS, DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS);
const values = (first) => baseline.map((_, lane) => first + lane);
function makeSet(patch, steps, { notes, bpm }) {
  const set = new SGridState();
  set.setTempo(bpm);
  for (const [adapter, page] of Object.entries(pages)) {
    set.setPage(page);
    set.setMidiConfig(page, { outId: `test-${adapter}`, channel: page });
    const liveTrack = adapter === "live" ? { index: 0, name: "Test Track" } : null;
    assert.equal(set.setParameterDevice(page, adapter, 0, liveTrack), null);
    for (const [lane, value] of baseline.entries()) {
      const native = adapter === "g2"
        ? { area: 1, module: 3, parameter: lane, type: 19, min: 0, max: 127, topology: patch.topology }
        : { device: 1, deviceName: "Test Instrument", parameter: lane, parameterName: `Parameter ${lane + 1}` };
      assert.equal(set.setParameterAssignment(page, lane, { id: `${adapter}-${lane}`, native, baseline: { value } }), null);
      for (const [step, lock] of steps.entries()) {
        if (lock) set.setParameterStep(page, 1, lane, step, { lock: lock[lane], slide: !notes && step === 0 });
      }
    }
    if (notes) for (const step of steps.keys()) set.toggleStep(step, 6);
  }
  return set.snapshot();
}

function valuesAt(writes, at) {
  const result = [...baseline];
  for (const write of writes) if (write.at <= at) result[write.lane] = write.value;
  return result;
}

test("the running Studio Grid server plays G2 and Live locks, slides and restores without a device or UI", {
  timeout: 20000
}, async (t) => {
  const live = await startLiveLockDevice();
  t.after(live.close);
  const directory = await mkdtemp(join(tmpdir(), "studio-grid-lock-playback-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const g2Log = join(directory, "g2.jsonl");
  await writeFile(g2Log, "");
  process.env.STUDIO_GRID_G2_USB_HELPER = fileURLToPath(new URL("./fixtures/g2-lock-device.mjs", import.meta.url));
  process.env.STUDIO_GRID_TEST_G2_LOG = g2Log;
  process.env.STUDIO_GRID_G2_LOCK_LEAD_MS = String(DEFAULT_G2_LOCK_LEAD_MS);
  process.env.STUDIO_GRID_LIVE_LOCK_LEAD_MS = String(DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS);
  const { startServer, disconnectNordG2 } = await import("../server/index.js");
  const server = await startServer(0, { host: "127.0.0.1", serialosc: false, liveBridgePort: live.port });
  let client;
  try {
    client = await openClient(server.address().port);
    const { send, wait, messages } = client;
    if (process.env.STUDIO_GRID_TEST_LOCK_TRACE) send("lock_trace_enable");
    send("subscribe_events");
    await wait("parameter_output_owner");
    send("set_parameter_playback_enabled", { enabled: true });
    send("g2_connect", { slot: 0, requestId: 1, target: true });
    const g2 = await wait("g2_patch", (reply) => reply.requestId === 1);
    assert.equal(g2.error, undefined);
    assert.equal(g2.connected, true);
    await wait("live_status", (reply) => reply.version === "2");

    async function load(steps, options) {
      const start = messages.length;
      send("import_state", { snapshot: makeSet(g2.patch, steps, options) });
      await waitFor(() => messages.slice(start).some(({ type, config }) => type === "parameter_config" &&
        Object.values(pages).every((page) => config.tracks[page]?.lanes.filter((lane) => lane?.live).length === 4)),
      "four validated lanes on each adapter");
    }

    const readWrites = {
      g2: async () => (await readFile(g2Log, "utf8")).trim().split("\n").filter(Boolean).map(JSON.parse),
      live: () => live.writes
    };
    async function stop(requestId) {
      send("transport", { action: "stop", source: "internal", requestId });
      await wait("transport_ack", (reply) => reply.requestId === requestId && !reply.running);
      for (const [adapter, read] of Object.entries(readWrites)) {
        await waitFor(async () => valuesAt(await read(), Infinity).every((value, lane) => value === baseline[lane]),
          `${adapter} baseline after Stop`);
      }
    }

    for (const [run, bpm] of [120, 180].entries()) {
      const steps = [values(0), values(85), null, values(110)];
      await load(steps, { notes: true, bpm });
      const { generation } = await play(client, steps.length, bpm, 2 + run * 2, lead);
      for (const [adapter, page] of Object.entries(pages)) {
        const notes = await waitFor(() => {
          const events = playedNotes(messages, generation, page);
          return events.length >= steps.length && events;
        }, `${adapter} note events`);
        assert.equal(notes.length, steps.length);
        const writes = await readWrites[adapter]();
        for (const [index, note] of notes.entries()) {
          assert.ok(note.receivedAt <= note.at, `${adapter} note ${index + 1} was announced after its deadline`);
          assert.deepEqual(valuesAt(writes, note.at), steps[index] ?? baseline,
            `${adapter} values at note ${index + 1}, ${bpm} BPM (deadline ${note.at.toFixed(2)})`);
        }
        t.diagnostic(`${adapter} at ${bpm} BPM passed ${notes.length} note deadlines with four locks per track`);
      }
      await stop(3 + run * 2);
    }

    const slides = [values(4), null, null, values(120)];
    await load(slides, { notes: false, bpm: 120 });
    const { generation, firstAt } = await play(client, slides.length, 120, 6, lead);
    for (const [adapter, page] of Object.entries(pages)) {
      const writes = await waitFor(async () => {
        const history = await readWrites[adapter]();
        return valuesAt(history, Infinity).every((value, lane) => value === slides.at(-1)[lane]) && history;
      }, `${adapter} slide endpoint`);
      assert.equal(playedNotes(messages, generation, page).length, 0);
      for (const [lane, start] of slides[0].entries()) {
        const samples = writes.filter((write) => write.at >= firstAt && write.lane === lane).map(({ value }) => value);
        assert.equal(samples[0], start, `${adapter} slide start on lane ${lane + 1}`);
        assert.equal(samples.at(-1), slides.at(-1)[lane]);
        assert.ok(samples.length >= 6, `${adapter} slide missed intermediate values on lane ${lane + 1}`);
        assert.ok(samples.every((value, index) => !index || value > samples[index - 1]),
          `${adapter} slide sent out-of-order values on lane ${lane + 1}`);
      }
      t.diagnostic(`${adapter} delivered ordered slide samples and exact endpoints on all four lanes`);
    }
    await stop(7);
    assert.deepEqual(messages.filter(({ type }) => ["parameter_error", "g2_output_error"].includes(type)), []);
  } finally {
    await disconnectNordG2();
    if (client) {
      client.socket.terminate();
      await once(client.socket, "close");
    }
    await new Promise((resolve) => server.close(resolve));
  }
});
