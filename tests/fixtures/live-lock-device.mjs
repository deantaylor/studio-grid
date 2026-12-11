import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import dgram from "node:dgram";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { clearTimeout, setTimeout } from "node:timers";
import { URL } from "node:url";
import vm from "node:vm";

const bridgeDir = new URL("../../bridges/max-for-live/", import.meta.url);
const baseline = [30, 40, 50, 60];

export async function startLiveLockDevice({ tracks = 1, latencyMs = 2 } = {}) {
  const [liveSource, networkSource] = await Promise.all(["studio-grid-live.js", "studio-grid-network.js"]
    .map((file) => readFile(new URL(file, bridgeDir), "utf8")));
  const socket = dgram.createSocket("udp4");
  const listening = once(socket, "listening");
  socket.bind(0, "127.0.0.1");
  try {
    await listening;
  } catch (error) {
    socket.close();
    throw error;
  }

  const writes = [];
  const handlers = new Map();
  const observers = new Map();
  const objects = new Map([[3, { name: "Studio Grid Bridge", can_have_chains: 0 }]]);
  const trackIds = [];
  for (let track = 0; track < tracks; track++) {
    const trackId = 100 + track;
    const device = 200 + track;
    const parameterIds = baseline.map((_, lane) => 300 + track * baseline.length + lane);
    trackIds.push("id", trackId);
    objects.set(trackId, { name: liveFixtureTrackName(track), devices: ["id", 3, "id", device] });
    objects.set(device, { name: "Test Instrument", can_have_chains: 0, parameters: parameterIds.flatMap((id) => ["id", id]) });
    for (const [lane, id] of parameterIds.entries()) objects.set(id, {
      name: `Parameter ${lane + 1}`, value: baseline[lane], min: 0, max: 127,
      is_quantized: 1, is_enabled: 1, state: 0, automation_state: 0
    });
  }
  objects.set(1, { tracks: trackIds, return_tracks: [], master_track: [] });
  class LiveAPI {
    constructor(callback, path) {
      this.callback = callback;
      this.id = path === "this_device" ? 3 : path === "live_set" ? 1 : Number(path.slice(3));
      this.type = this.id >= 300 ? "DeviceParameter" : "Device";
    }

    get(key) {
      return objects.get(this.id)[key];
    }

    set(key, value) {
      assert.equal(key, "value");
      objects.get(this.id)[key] = value;
      const index = this.id - 300;
      writes.push({ at: performance.timeOrigin + performance.now(), track: Math.floor(index / baseline.length),
        lane: index % baseline.length, value });
      for (const observer of observers.get(this.id) ?? []) observer(["value", value]);
    }

    set property(name) {
      if (this.observed === "value") observers.get(this.id).delete(this.callback);
      this.observed = name;
      if (name === "value") {
        if (!observers.has(this.id)) observers.set(this.id, new Set());
        observers.get(this.id).add(this.callback);
      }
    }
  }
  const live = vm.createContext({ LiveAPI, outlet: (_, name, data) => handlers.get(name)(data) });
  vm.runInContext(liveSource, live);
  const maxApi = {
    addHandler(name, handler) { handlers.set(name, handler); },
    outlet(name, data) {
      if (name !== "request") return;
      const { op } = JSON.parse(data);
      if (op === "setBatch" || op === "set") setTimeout(() => live.request(data), latencyMs);
      else live.request(data);
    },
    post: assert.fail
  };
  vm.runInNewContext(networkSource, { Buffer, setTimeout, clearTimeout, require: (name) =>
    name === "max-api" ? maxApi : { createSocket: () => ({
      on: socket.on.bind(socket), send: socket.send.bind(socket), close: socket.close.bind(socket),
      bind: (_, __, ready) => ready()
    }) }
  });
  return { port: socket.address().port, writes, close: () => socket.close() };
}

export function liveFixtureTrackName(track) {
  return track === 0 ? "Test Track" : `Test Track ${track + 1}`;
}
