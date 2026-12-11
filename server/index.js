import http from "http";
import { readFile, stat } from "fs/promises";
import path from "path";
import { fileURLToPath } from "url";
import { createRequire } from "node:module";
import { WebSocketServer } from "ws";
import { parameterAddressKey } from "../public/parameter-target.js";
import { isLauncherParameterPage, LAUNCHER_PARAMETER_LENGTH } from "../public/parameter-midi.js";
import { ParameterPlayback } from "../public/parameter-playback.js";
import {
  DEFAULT_G2_LOCK_LEAD_MS, DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS, isG2LockLeadMs, isLiveLockLeadMs, STEP_LOOKAHEAD_MS,
  stepLookaheadForLockLeadMs
} from "../public/midi-clock.js";
import { LockTrace, LOCK_TRACE_BATCH } from "../public/lock-trace.js";
import { SerialOSCBridge } from "./serialosc-bridge.js";
import {
  buildTd3Seq,
  buildTd3SysexPattern,
  parseTd3SeqBuffer,
  parseTd3PatternPayload,
  detectScale,
  importTd3Pattern,
  importTd3PatternPayload,
  deriveTd3PatternFromState
} from "./td3.js";
import { createNordG2Connection } from "./nord-g2-usb.js";
import { G2_USB_WRITE_PAUSE_MS, NordG2Playback, liveG2Target } from "./nord-g2-playback.js";
import { NordG2ParameterAdapter } from "./nord-g2-parameter.js";
import { SGridState } from "./state.js";
import { niControlCommand, niSurfaceSnapshot } from "./ni-surface.js";
import { AbletonPlayback } from "./ableton-playback.js";
import { MaxForLiveBridge } from "./max-for-live.js";
import { linkBeatAtTime, linkTimeAtBeat, nextLinkBoundary, sampleLinkClock } from "./link-clock.js";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, "..", "public");
const PORT = process.env.PORT || 3000;
const { version: appVersion } = require("../package.json");

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname === "/api/export") {
    const payload = buildExportPayload();
    const json = JSON.stringify(payload, null, 2);
    res.writeHead(200, { "Content-Type": "application/x-studiogrid" });
    res.end(json);
    return;
  }
  if (url.pathname === "/api/export-td3") {
    try {
      const tdGroup = Number(url.searchParams.get("group"));
      const tdPattern = Number(url.searchParams.get("pattern"));
      const opts = {};
      if (Number.isFinite(tdGroup)) opts.tdGroup = tdGroup;
      if (Number.isFinite(tdPattern)) opts.tdPattern = tdPattern;
      const { buffer } = await buildTd3Seq(state, opts);
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Disposition": 'attachment; filename="td3_pattern.seq"'
      });
      res.end(buffer);
    } catch (e) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: e.message || String(e) }));
    }
    return;
  }
  let pathname = url.pathname === "/" ? "/index.html" : url.pathname;
  const filePath = path.join(PUBLIC_DIR, pathname);

  try {
    const st = await stat(filePath);
    if (st.isDirectory()) {
      res.writeHead(403);
      res.end();
      return;
    }
    const data = await readFile(filePath);
    const contentType = guessContentType(pathname);
    res.writeHead(200, { "Content-Type": contentType });
    res.end(data);
  } catch (e) {
    res.writeHead(404);
    res.end("not found");
  }
});

const wss = new WebSocketServer({ server });
const niSurfaces = new Map();
let niGridPublisher = null;
let niGridFrame = null;
let hardwareChainPreview = null;
const gridNotePresses = new WeakMap();
const activeNiSurfaces = new Map();
let lastTrackActivityMask = 0;
let trackActivityTimer;
let trackActivityQueued = false;
let niLauncherHolder = null;
const localNordClients = new WeakSet();
const lockTraceClients = new Set();
const lockTrace = new LockTrace((records, dropped) => writeLockTrace(records, dropped, "server"), { limit: 1024 });
let lockTraceDropped = 0;
let onLockTrace;

function writeLockTrace(records, dropped, source) {
  if (process.stdout.writableNeedDrain) {
    lockTraceDropped += records.length + (dropped || 0);
    return;
  }
  const lines = records.map((record) => ({ ...record, source }));
  if (dropped) lines.push({ stage: "trace-dropped", count: dropped, source });
  if (lockTraceDropped) {
    lines.push({ stage: "trace-dropped", count: lockTraceDropped, source: "stdout" });
    lockTraceDropped = 0;
  }
  console.log(lines.map((record) => `[lock-trace] ${JSON.stringify(record)}`).join("\n"));
}

function traceLock(stage, fields) {
  onLockTrace?.(stage, fields);
  if (lockTraceClients.size) lockTrace.record(stage, fields);
}
const liveBrowsers = new Map();
let liveBridgePort;
const abletonPlayback = new AbletonPlayback({
  open: (options) => new MaxForLiveBridge({ ...options, port: liveBridgePort }),
  trace: traceLock,
  catalogChanged: () => {
    for (const [ws, browser] of liveBrowsers) {
      browser.catalogGeneration++;
      browser.tracks = [];
      browser.devicesByTrack.clear();
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "live_catalog_changed" }));
    }
  },
  status: (status) => {
    const lockLeadMs = liveLockLeadMs();
    for (const ws of liveBrowsers.keys()) {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "live_status", ...status, lockLeadMs }));
    }
    if (!status.version) {
      for (const browser of liveBrowsers.values()) {
        browser.catalogGeneration++;
        browser.tracks = [];
        browser.devicesByTrack.clear();
      }
    }
  },
  changed: () => broadcastParameterConfig()
});

function pollLivePlayback() {
  const tracks = state.parameterTracks().map((track) => {
    const device = track?.parameterDevice;
    if (device?.adapter !== "live") return null;
    const lanes = track.parameterLanes.map((lane) => lane && { ...lane, liveTrack: device.liveTrack });
    return { device, lanes };
  });
  return abletonPlayback.poll({ tracks });
}

async function handleLiveRequest(ws, data) {
  const reply = (payload) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "live_reply", requestId: data.requestId, ...payload }));
  };
  const browser = liveBrowsers.get(ws);
  if (!browser) return reply({ error: "Open Studio Grid on localhost to use the Live adapter." });
  const bridge = abletonPlayback.bridge;
  if (!abletonPlayback.version || !bridge) return reply({ error: "Waiting for Studio Grid Bridge in Live." });
  if (browser.busy) return reply({ error: "A Live request is already in progress." });
  browser.busy = true;
  const catalogGeneration = browser.catalogGeneration;
  try {
    if (data.type === "live_list_tracks") {
      const tracks = await bridge.tracks();
      if (catalogGeneration !== browser.catalogGeneration) return reply({ retry: true });
      browser.tracks = tracks;
      for (const [index, catalog] of browser.devicesByTrack) {
        if (!browser.tracks.some((track) => track.index === index && track.name === catalog.name)) {
          browser.devicesByTrack.delete(index);
        }
      }
      reply({ tracks: browser.tracks });
    } else {
      const track = browser.tracks.find(({ index }) => index === data.track);
      if (!track) return reply({ error: "Select a Live track before reading devices." });
      const devices = await bridge.devices(track.index);
      if (catalogGeneration !== browser.catalogGeneration) return reply({ retry: true });
      browser.devicesByTrack.set(track.index, { name: track.name, devices });
      reply({ devices });
    }
  } catch (error) {
    reply({ error: error.message });
  } finally {
    browser.busy = false;
  }
}
const nordG2Helper = process.env.STUDIO_GRID_G2_USB_HELPER ||
  path.join(__dirname, "..", "bridges", "g2", "build", "g2-usb");
const nordG2Connection = createNordG2Connection(nordG2Helper, (error) => {
  void disconnectNordG2(error?.message || "The Nord G2 USB connection ended.");
});
let nordG2Operation = null;
let nordG2Disconnection = null;
let nordG2Watch = null;
let nordG2Rearm = false;
const nordG2Refresh = new Set();
let nordG2Permission = null;
const nordG2Slots = new Map();
const nordG2Playback = new NordG2Playback({
  connect: nordG2Connection.run,
  trace: traceLock,
  allowSlide: () => !g2BoundaryImminent(G2_USB_WRITE_PAUSE_MS),
  allowWrite: () => nativeParameterSteps.enabled,
  report: (error) => {
    for (const slot of nordG2Slots.keys()) nordG2Refresh.add(slot);
    nordG2Slots.clear();
    broadcastParameterConfig();
    parameterOutputOwner?.send(JSON.stringify({ type: "g2_output_error", error }));
  }
});
let nativeParameterVisits = [];
let nativeParameterClock = null;
let nativeParameterTimer = null;
let nativeParameterDeadline = Infinity;
let nextNativeVisitId = 0;
const nativeLockLead = { g2: DEFAULT_G2_LOCK_LEAD_MS };
const g2LeadFromEnv = Number(process.env.STUDIO_GRID_G2_LOCK_LEAD_MS?.trim() || DEFAULT_G2_LOCK_LEAD_MS);
if (isG2LockLeadMs(g2LeadFromEnv)) nativeLockLead.g2 = g2LeadFromEnv;
const liveLeadFromEnv = Number(process.env.STUDIO_GRID_LIVE_LOCK_LEAD_MS?.trim() || NaN);

function liveLockLeadMs() {
  if (!abletonPlayback.version) return 0;
  if (isLiveLockLeadMs(liveLeadFromEnv)) return liveLeadFromEnv;
  return DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS;
}

const G2_NOTIFICATION_GUARD_MS = 4;

const nativeParameterSteps = new ParameterPlayback({
  enabled: false,
  now: () => performance.now(),
  available: () => false,
  invalidate(page) {
    nativeParameterVisits = page == null ? [] : nativeParameterVisits.filter((visit) => visit.page !== page);
    armNativeParameterTimer();
  },
  report: () => {},
  sendLive: (lane, value, timing) => abletonPlayback.write(lane, value, timing),
  sendG2({ value, restore, useDefault }, lane, timing) {
    if (restore) nordG2Playback.release(lane);
    else if (nordG2Permission) return nordG2Playback.enqueue(lane, value, { useDefault, defer: true, timing });
    else return false;
    return true;
  }
});
nativeParameterSteps.owner = true;

function g2BoundaryImminent(guardMs) {
  const cutoff = performance.now() + guardMs;
  return nativeParameterVisits.some((visit) => visit.dispatchAt <= cutoff &&
    nativeParameterSteps.tracks[visit.page]?.device.adapter === "g2");
}

function armNativeParameterTimer() {
  const deadline = nativeParameterVisits.reduce((earliest, visit) => Math.min(earliest, visit.dispatchAt), Infinity);
  if (deadline === nativeParameterDeadline && nativeParameterTimer != null) return;
  clearTimeout(nativeParameterTimer);
  nativeParameterDeadline = deadline;
  nativeParameterTimer = Number.isFinite(deadline) ? setTimeout(() => {
    nativeParameterTimer = null;
    runNativeParameterSteps();
  }, Math.max(0, Math.ceil(deadline - performance.now()))) : null;
  nativeParameterTimer?.unref();
}

function runNativeParameterSteps() {
  if (!transport.running || (!nordG2Permission && !abletonPlayback.version)) return;
  const now = performance.now();
  const due = nativeParameterVisits.filter((visit) => visit.dispatchAt <= now).sort((a, b) => a.dispatchAt - b.dispatchAt);
  nativeParameterVisits = nativeParameterVisits.filter((visit) => visit.dispatchAt > now);
  armNativeParameterTimer();
  for (const visit of due) {
    const targetAtMs = performance.timeOrigin + visit.at;
    traceLock("native-due", { occurrenceId: visit.occurrenceId, targetAtMs, depth: nativeParameterVisits.length });
    nativeParameterSteps.visit({ ...visit, targetAtMs, noteDeadline: visit.nativeVisitId != null });
  }
  if (!due.length && nativeParameterClock) {
    const { tick, at, duration } = nativeParameterClock;
    const position = tick + Math.max(0, now - at) / duration * extToIntTick(TICKS_PER_STEP_EXT);
    nativeParameterSteps.sample(transport.mode === "EXTERNAL_MIDI" ?
      Math.min(position, extToIntTick(transport.tick + 1)) : position);
  }
  nordG2Playback.pump();
}

function enrichNordG2Config(config) {
  for (const track of config.tracks) {
    if (track?.device.adapter !== "g2") continue;
    for (const lane of track.lanes) {
      if (!lane?.native) continue;
      try {
        const { address, context, value } = liveG2Target(nordG2Slots.get(lane.slot), lane);
        lane.live = { version: context.version, variation: address.variation, value };
        lane.baseline = { ...lane.baseline, value };
      } catch {
        // A lane in a different patch stays unarmed until it is reassigned.
      }
    }
  }
  return config;
}

function publishNordG2Slot(ws, slot, patch) {
  if (nordG2Permission !== ws || ws.readyState !== ws.OPEN ||
      JSON.stringify(nordG2Slots.get(slot)) === JSON.stringify(patch)) return;
  if (patch) nordG2Slots.set(slot, patch);
  else nordG2Slots.delete(slot);
  for (const track of patch ? state.parameterTracks() : []) {
    if (track?.parameterDevice.adapter !== "g2" || track.parameterDevice.slot !== slot) continue;
    for (const lane of track.parameterLanes) {
      if (!lane?.native) continue;
      try {
        const { value } = liveG2Target(patch, { ...lane, slot });
        if (value !== lane.baseline.value) lane.baseline = { ...lane.baseline, value, at: Date.now() };
      } catch {
        // A changed patch needs a matching lane assignment.
      }
    }
  }
  broadcastParameterConfig();
  ws.send(JSON.stringify({ type: "g2_slot_update", slot, patch }));
}

export function disconnectNordG2(error) {
  if (nordG2Disconnection) return nordG2Disconnection;
  const ws = nordG2Permission;
  if (!ws) return Promise.resolve();
  nordG2Permission = null;
  nordG2Rearm = false;
  nordG2Refresh.clear();
  nordG2Slots.clear();
  nordG2Playback.stop();
  broadcastParameterConfig();
  nordG2Disconnection = (async () => {
    await nordG2Operation?.catch(() => {});
    while (nordG2Playback.operation) await nordG2Playback.operation;
    nordG2Playback.prepared.clear();
    if (nordG2Connection.connected) {
      await nordG2Connection.run((device) => device.setNotifications(false)).catch(() => {});
    }
    await nordG2Connection.close();
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: "g2_disconnected", error }));
  })().finally(() => { nordG2Disconnection = null; });
  return nordG2Disconnection;
}

export async function readConnectedNordG2Patches(slots) {
  if (nordG2Watch) await nordG2Watch;
  if (!nordG2Permission || nordG2Operation || !nordG2Connection.connected) {
    throw new Error("Connect the Nord G2 and wait for the current editor request to finish.");
  }
  return nordG2Playback.runExclusive(async (usb) => {
    const adapter = new NordG2ParameterAdapter(usb);
    const patches = new Map();
    for (const slot of slots) patches.set(slot, await adapter.discover(slot));
    return patches;
  }, { background: true });
}

function watchNordG2Slots() {
  const ws = nordG2Permission;
  if (!ws || nordG2Operation || nordG2Watch || nordG2Playback.operation || !nordG2Connection.connected) return;
  if (g2BoundaryImminent(G2_NOTIFICATION_GUARD_MS)) return;
  const rearm = nordG2Rearm;
  const slot = transport.running ? undefined : nordG2Refresh.values().next().value;
  nordG2Watch = nordG2Playback.runExclusive(async (device) => {
    if (rearm) {
      nordG2Rearm = false;
      await device.setNotifications(true);
    } else if (slot == null) {
      await device.pollNotification();
    } else {
      nordG2Refresh.delete(slot);
      publishNordG2Slot(ws, slot, await nordG2Playback.readDefaults(device, slot));
    }
  }, { background: true }).catch((error) => {
    if (rearm || slot == null || !nordG2Connection.connected) void disconnectNordG2(error.message);
  }).finally(() => { nordG2Watch = null; });
}

function handleNordG2Notification(event) {
  const ws = nordG2Permission;
  if (!ws) return;
  const { slot, value, rearm } = event;
  if (rearm) nordG2Rearm = true;
  if (value != null) {
    if (nordG2Playback.parameterChanged(event)) publishNordG2Slot(ws, slot, nordG2Playback.defaults(slot));
    return;
  }
  for (const affected of slot == null ? [...nordG2Slots.keys()] : [slot]) {
    nordG2Playback.prepared.delete(affected);
    if (!nordG2Slots.has(affected)) continue;
    nordG2Refresh.add(affected);
    publishNordG2Slot(ws, affected, null);
  }
}

function queueNordG2Discovery() {
  if (!nordG2Permission) return;
  for (const track of state.parameterTracks()) {
    const device = track?.parameterDevice;
    if (device?.adapter === "g2" && !nordG2Slots.has(device.slot)) nordG2Refresh.add(device.slot);
  }
}

async function sendNordG2Patch(ws, { type, slot, requestId, target, value }) {
  const reply = (data) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({
      type: "g2_patch", slot, requestId, connected: nordG2Permission === ws && nordG2Connection.connected, ...data
    }));
  };
  if (!Number.isInteger(slot) || slot < 0 || slot > 3) return reply({ error: "Select Nord G2 slot A–D." });
  if (process.platform !== "darwin" && !process.env.STUDIO_GRID_G2_USB_HELPER) {
    return reply({ error: "The Nord G2 USB helper is currently available on macOS." });
  }
  if (nordG2Watch) await nordG2Watch;
  if (nordG2Disconnection) await nordG2Disconnection;
  if (ws.readyState !== ws.OPEN) return;
  if (nordG2Operation) return reply({ error: "A Nord G2 USB request is already in progress." });
  const testing = type === "g2_test_parameter";
  const connecting = type === "g2_connect";
  if (connecting) {
    if (ws !== parameterOutputOwner || target !== true) return reply({ error: "Grant USB access from the parameter output window." });
    nordG2Permission = ws;
  }
  if (nordG2Permission !== ws) return reply({ error: "Choose Connect G2 to grant USB access." });
  if (testing && (target?.address?.slot !== slot || !target.context ||
      !["area", "module", "parameter", "variation", "type"].every((key) => Number.isInteger(target.address[key])))) {
    return reply({ error: "Select a Nord G2 module parameter first." });
  }
  if (transport.running && nordG2Connection.connected && nativeParameterSteps.tracks.some((track) =>
    track?.device.adapter === "g2" && !track.stopped && track.lanes.some((lane) => lane?.live))) {
    if (testing) return reply({ error: "Stop playback before testing a Nord G2 parameter." });
    const patch = nordG2Slots.get(slot);
    if (patch) return reply({ patch });
    nordG2Refresh.add(slot);
    return reply({ error: "This Nord G2 slot will be read when playback stops." });
  }
  nordG2Operation = (async () => {
    const startWatching = connecting && !nordG2Connection.connected;
    if (connecting) await nordG2Connection.open();
    if (nordG2Permission !== ws) throw new Error("Nord G2 USB access ended.");
    return nordG2Playback.runExclusive(async (device) => {
      if (nordG2Permission !== ws) throw new Error("Nord G2 USB access ended.");
      if (testing) {
        const active = nordG2Playback.owned.has(parameterAddressKey({ slot, native: target.address }));
        if (active) throw new Error("This parameter is currently controlled by a lane. Clear its assignment or test another parameter.");
        return { test: await new NordG2ParameterAdapter(device).testAndRestore(target, value) };
      }
      if (startWatching) {
        device.notifications = handleNordG2Notification;
        try {
          await device.setNotifications(true);
        } catch (error) {
          await nordG2Connection.close();
          throw error;
        }
      }
      const patch = await nordG2Playback.readDefaults(device, slot);
      nordG2Refresh.delete(slot);
      return { patch };
    });
  })();
  try {
    const data = await nordG2Operation;
    if (data.patch) publishNordG2Slot(ws, slot, data.patch);
    if (connecting) queueNordG2Discovery();
    reply(data);
  } catch (error) {
    if (connecting && nordG2Permission === ws && !nordG2Connection.connected) nordG2Permission = null;
    if (!testing && nordG2Permission === ws && nordG2Slots.delete(slot)) broadcastParameterConfig();
    reply({ error: error.code === "ENOENT" ? "Build the macOS USB helper with npm run g2:build." : error.message });
  } finally {
    nordG2Operation = null;
  }
}

const localNiClients = new WeakSet();
const niUiClients = new Map();
const NI_EDIT_ACTIONS = new Set(["copy_bar", "copy_pattern", "paste", "clear_bar", "clear_pattern"]);
function getNiUiClient() {
  const available = [...niUiClients].filter(([client]) => client.readyState === client.OPEN);
  return available.findLast(([, ui]) => ui.desktop) || available.at(-1) || [];
}

function updateNiGridPublisher() {
  const next = niSurfaces.size ? (getNiUiClient()[0] ?? null) : null;
  if (next === niGridPublisher) return;
  if (niGridPublisher && niGridPublisher.readyState === niGridPublisher.OPEN) {
    niGridPublisher.send(JSON.stringify({ type: "ni_grid_mirror", enabled: false }));
  }
  niGridPublisher = next;
  niGridFrame = null;
  next?.send(JSON.stringify({ type: "ni_grid_mirror", enabled: true }));
}
const serial = new SerialOSCBridge({ prefix: "sgrid" });
const state = new SGridState();
state.requestRender = () => renderAndPush();
const fillHolds = new Set();

function broadcastFill(ws = null) {
  const active = fillHolds.size > 0;
  const changed = state.fill !== active;
  state.fill = active;
  const message = { type: "fill_state", active };
  if (ws) ws.send(JSON.stringify(message));
  else broadcast(message);
  if (changed && transport.running) renderAndPush();
}
state.requestTrackActivity = () => {
  if (trackActivityQueued) return;
  trackActivityQueued = true;
  queueMicrotask(() => {
    trackActivityQueued = false;
    pushTrackActivity();
  });
};
const PPQN_EXT = 24;
const PPQN_INT = 96;
const INT_MULT = PPQN_INT / PPQN_EXT;
const TICKS_PER_STEP_EXT = PPQN_EXT / 4;
const LINK_QUANTUM = 4;
const LINK_STEP_BEATS = TICKS_PER_STEP_EXT / PPQN_EXT;
const LINK_POLL_MS = 4;
const PATTERN_CONTROL_GRID_X = 15;
const PATTERN_CONTROL_GRID_Y = 7;
let clockSource = "internal";
let externalClockOwner = null;
let externalBpm = null;
let clockInputId = "";
let transport = {
  running: false,
  mode: "INTERNAL",
  bpm: state.tempo,
  tick: 0
};
let onTransportChange;
let playbackGeneration = 0;
let clockDriver = null;
let preparedStep = null;
let link = null;
let linkStartStopSync = false;
let linkTimer = null;
let linkNextStep = null;
let linkPreviousSample = null;
let lastPresentedClock = null;
let parameterFlickering = false;
let parameterFlickerTimer = null;
let linkLaunchAtMs = null;
const eventListeners = new Set(); // track ws subscribed to musical events
let parameterOutputOwner = null;
let lastParameterConfig = "";
let nextParameterPreview = 0;
const parameterPreviews = new Map();

function finishParameterPreview(id, sent) {
  const { client, cc, value, channel } = parameterPreviews.get(id);
  parameterPreviews.delete(id);
  if (client.readyState === client.OPEN) {
    client.send(JSON.stringify({ type: "parameter_preview_result", sent, cc, value, channel }));
  }
}

function updateParameterOutputOwner() {
  const next = [...eventListeners].find((client) => client.readyState === client.OPEN) || null;
  if (parameterOutputOwner === next) return;
  for (const id of parameterPreviews.keys()) finishParameterPreview(id, false);
  parameterOutputOwner = next;
  next?.send(JSON.stringify({ type: "parameter_output_owner" }));
}

function broadcastParameterConfig(ws = null, { verified = null, preview = null, reset = false, keepValidation = false } = {}) {
  const config = abletonPlayback.enrich(enrichNordG2Config(state.parameterConfig()));
  const signature = JSON.stringify(config);
  if (!ws && signature === lastParameterConfig && !verified && !reset) return;
  const message = JSON.stringify({ type: "parameter_config", config, verified, preview, reset, keepValidation });
  if (ws) {
    ws.send(message);
    return;
  }
  lastParameterConfig = signature;
  nativeParameterSteps.configure({
    ...config, tracks: config.tracks.map((track) => ["g2", "live"].includes(track?.device?.adapter) ? track : null)
  }, { reset, keepValidation });
  wss.clients.forEach((client) => {
    if (client.readyState === client.OPEN) client.send(message);
  });
}

function resetParameterPlayback() {
  nativeParameterClock = null;
  nativeParameterSteps.reset();
  nordG2Playback.stop();
  parameterOutputOwner?.send(JSON.stringify({ type: "parameter_reset" }));
}
let lastBroadcastPage = state.currentPage;
let followEnabled = false;
let autoFillBars = true;
let gridConnected = false;
let fullScaleMode = true;
let showMonomeControls = true;
const monomeControlsEnabled = () => showMonomeControls && activeNiSurfaces.size === 0;
let clockOutEnabled = false;
let clockOutDevice = ""; // MIDI clock out target (id/name hint)
let lastGridDevices = serial.deviceList?.() || [];
updateFullScaleMode(lastGridDevices);
const TARGET_FPS = 60;
const FRAME_INTERVAL_MS = Math.round(1000 / TARGET_FPS);
const SLIDE_ANIM_INTERVAL = FRAME_INTERVAL_MS;
const PARAMETER_FLICKER_MS = 8;
const GRID_SIZE = 16 * 8;
const SMALL_DIFF_THRESHOLD = 8; // <=8 LEDs can use diff packets
let frontFrame = new Array(GRID_SIZE).fill(0);
let backFrame = frontFrame.slice();
let dirtyFrame = false;
let lastNoteViewPitches = null;
let lastNoteChainView = null;
let lastGridPlayhead = null;
let lastLauncherPlayhead = null;
let forceNextSend = false;
let ledPaused = false;
let slideAnimTimer = null;
let lastExternalTickIntervalMs = null;
let lastReceivedTick = null;

function extToIntTick(tExt) {
  return tExt * INT_MULT;
}

function patternControllerDevices() {
  const devices = typeof serial.deviceList === "function" ? serial.deviceList() : [];
  const primaryId = serial.getPrimaryDevice?.()?.id;
  return devices.filter((d) => d.connected && d.cols <= 8 && d.rows <= 8 && d.id !== primaryId);
}

function hasPatternControllers() {
  return patternControllerDevices().length > 0;
}

function hasLargeGrid(devices = null) {
  const list = devices || (typeof serial.deviceList === "function" ? serial.deviceList() : []);
  return list.some((d) => d?.connected && ((d?.cols || 0) > 8 || (d?.rows || 0) > 8));
}

function hasConnectedGrid(devices = null) {
  const list = devices || (typeof serial.deviceList === "function" ? serial.deviceList() : []);
  return list.some((d) => d?.connected);
}

function updateFullScaleMode(devices = null) {
  const list = devices || lastGridDevices;
  const next = !hasConnectedGrid(list) || !monomeControlsEnabled();
  if (next === fullScaleMode) return false;
  fullScaleMode = next;
  if (state.resetGridInput()) dispatchGridEvents([{ type: "pattern_control", enabled: false }]);
  return true;
}

function hasNiOwnership(ws, device) {
  return activeNiSurfaces.get(ws)?.has(device) === true;
}

function updateNiOwnership(ws, device, active) {
  const previouslyActive = activeNiSurfaces.size > 0;
  let devices = activeNiSurfaces.get(ws);
  if (active) {
    if (!devices) activeNiSurfaces.set(ws, devices = new Set());
    devices.add(device);
  } else {
    if (device === null) activeNiSurfaces.delete(ws);
    else if (devices?.delete(device) && devices.size === 0) activeNiSurfaces.delete(ws);
    if (niLauncherHolder?.ws === ws && (device === null || niLauncherHolder.device === device)) {
      setNiPatternLauncherPressed(ws, niLauncherHolder.device, false);
    }
  }
  if (previouslyActive === (activeNiSurfaces.size > 0)) return;
  updateFullScaleMode();
  broadcastGridStatus();
  renderAndPush(true);
}

function setNiPatternLauncherPressed(ws, device, pressed) {
  if (pressed) {
    if (!hasNiOwnership(ws, device) || niLauncherHolder) return;
    if (!state.patternControlLatch) niLauncherHolder = { ws, device };
  } else {
    if (niLauncherHolder?.ws !== ws || niLauncherHolder.device !== device) return;
    niLauncherHolder = null;
    if (!state.patternControlHeld) return;
  }
  handleClientMessage(ws, {
    type: "grid_key", x: PATTERN_CONTROL_GRID_X, y: PATTERN_CONTROL_GRID_Y,
    s: pressed ? 1 : 0, patternLauncher: true
  });
}

function gridLayoutStatus() {
  return {
    fullScaleMode,
    showMonomeControls: monomeControlsEnabled(),
    monomeControlsPreference: showMonomeControls,
    monomeRotation: serial.rotation,
    niControllerActive: activeNiSurfaces.size > 0
  };
}

function cropFrame(frame, cols, rows, sourceWidth = 16) {
  if (!frame) return null;
  const out = new Array(Math.max(0, cols * rows)).fill(0);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const srcIdx = y * sourceWidth + x;
      const dstIdx = y * cols + x;
      out[dstIdx] = frame[srcIdx] || 0;
    }
  }
  return out;
}

function cloneGridFrame(frame) {
  const out = new Array(GRID_SIZE).fill(0);
  if (!frame) return out;
  const len = Math.min(GRID_SIZE, frame.length);
  for (let i = 0; i < len; i++) {
    const val = Number(frame[i] || 0);
    out[i] = Number.isFinite(val) ? Math.max(0, Math.min(15, Math.round(val))) : 0;
  }
  return out;
}

function framesEqual(a, b) {
  if (a === b) return true;
  if (!a || !b) return false;
  if (a.length !== b.length) return false;
  for (let i = 0; i < Math.min(a.length, GRID_SIZE); i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function countFrameChanges(a, b) {
  if (!a || !b) return GRID_SIZE;
  const maxLen = Math.max(a.length, b.length, GRID_SIZE);
  let delta = 0;
  for (let i = 0; i < maxLen; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) delta++;
  }
  return delta;
}

function resetLedBuffers() {
  if (serial?.devices) {
    serial.devices.forEach((dev) => {
      if (!dev) return;
      dev.backBuffer = null;
      dev.frontBuffer = null;
      dev.lastFrame = null;
    });
  }
}

function buildExportPayload() {
  const snap = state.snapshot();
  return {
    ...snap,
    autoFill: autoFillBars
  };
}

function deriveSetNameFromFilename(filename) {
  const raw = String(filename || "").trim();
  if (!raw) return "default";
  const base = raw.replace(/\.[^.]+$/, "");
  return base || "default";
}

function dispatchGridEvents(events) {
  events.forEach((ev) => {
    if (!ev) return;
    if (ev.type === "octave") {
      broadcast({ type: "octave_overlay", page: state.currentPage, ...ev, changed: true });
    } else if (ev.type === "micro") {
      broadcast({ type: "micro_overlay", page: state.currentPage, ...ev });
    } else if (ev.type === "accent") {
      broadcast({ type: "accent_overlay", page: state.currentPage, ...ev });
    } else if (ev.type === "slide") {
      broadcast({ type: "slide_overlay", page: state.currentPage, ...ev });
    } else if (ev.type === "note_chain_created") {
      broadcastNoteChainCreated(ev);
    } else if (ev.type === "isomorphic_note") {
      state.setLiveNote(ev.page, ev.note, !!ev.on);
      broadcast({ type: "live_note", page: ev.page, note: ev.note, on: !!ev.on });
    } else if (ev.type === "bar_view") {
      followEnabled = false;
      broadcast({ type: "follow", enabled: followEnabled });
      broadcastBarView(ev.page, ev.pattern, ev.bar);
    } else if (ev.type === "follow_toggle") {
      followEnabled = !followEnabled;
      broadcast({ type: "follow", enabled: followEnabled });
    } else if (ev.type === "follow") {
      followEnabled = !!ev.enabled;
      broadcast({ type: "follow", enabled: followEnabled });
    } else if (ev.type === "pattern_control") {
      if (ev.enabled) {
        state.liveNoteHolds.forEach((notes, page) => {
          for (const note of notes) {
            state.setLiveNote(page, note, false);
            broadcast({ type: "live_note", page, note, on: false });
          }
        });
        broadcast({ type: "octave_overlay", page: state.currentPage, clearAll: true });
        broadcast({ type: "pattern_control", enabled: true });
      } else {
        broadcast({ type: "pattern_control", enabled: false, octaveOverlays: state.octaveOverlaySnapshot({ uiMode: fullScaleMode }) });
        broadcastPatternStatus(state.currentPage);
      }
    } else if (ev.type === "pattern_length") {
      state.setPatternLength(ev.page, ev.pattern, ev.length, { autoFill: autoFillBars });
      broadcastPatternLength(ev.page, ev.pattern);
    } else if (ev.type === "pattern_status") {
      broadcastPatternStatus(ev.page || state.currentPage);
    } else if (ev.type === "isomorphic_mode") {
      broadcast({ type: "isomorphic_mode", page: ev.page, enabled: !!ev.enabled });
    } else if (ev.type === "note_view_offset") {
      broadcast({ type: "note_view_offset", page: ev.page, offset: ev.offset });
      broadcast({ type: "octave_overlay", page: ev.page, clearAll: true });
    }
  });
}

wss.on("connection", (ws, request) => {
  if (["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress)) {
    localNiClients.add(ws);
    const port = request.socket.localPort;
    if ([`http://localhost:${port}`, `http://127.0.0.1:${port}`, `http://[::1]:${port}`].includes(request.headers.origin)) {
      localNordClients.add(ws);
      liveBrowsers.set(ws, { tracks: [], devicesByTrack: new Map(), catalogGeneration: 0 });
      ws.send(JSON.stringify({ type: "live_status", version: abletonPlayback.version, bridge: abletonPlayback.bridge?.label,
        lockLeadMs: liveLockLeadMs() }));
      void pollLivePlayback();
    }
  }
  ws.send(JSON.stringify({ type: "hello", message: "sgrid web" }));
  broadcastState(ws);
  broadcastClockStatus(ws);
  broadcastFill(ws);
  ws.send(JSON.stringify({ type: "parameter_playback_enabled", enabled: nativeParameterSteps.enabled }));
  broadcastParameterConfig(ws);
  broadcastLedUIFrame(ws);
  ws.on("close", () => {
    if (lockTraceClients.delete(ws) && !lockTraceClients.size) lockTrace.flush();
    if (fillHolds.delete(ws)) broadcastFill();
    liveBrowsers.delete(ws);
    if (nordG2Permission === ws) void disconnectNordG2();
    for (const [id, preview] of parameterPreviews) {
      if (preview.client === ws) parameterPreviews.delete(id);
    }
    eventListeners.delete(ws);
    updateParameterOutputOwner();
    niSurfaces.delete(ws);
    niUiClients.delete(ws);
    updateNiGridPublisher();
    updateNiOwnership(ws, null, false);
    if (clearHardwareChainPreview(ws)) renderAndPush();
    if (externalClockOwner === ws) {
      setClockSource("internal");
    } else if (clockDriver === ws) {
      stopTick();
    }
  });

  ws.on("message", (msg) => {
    try {
      const data = JSON.parse(msg.toString());
      handleClientMessage(ws, data);
    } catch (e) {
      console.error("ws parse error", e);
      ws.send(JSON.stringify({ type: "error", message: e.message || String(e) }));
    }
  });
});

serial.on("grid_key", (evt) => {
  const primaryId = serial.getPrimaryDevice?.()?.id;
  const dev = serial.devices?.get?.(evt.deviceId) || null;
  const cols = evt.cols || dev?.gridCols || 16;
  const rows = evt.rows || dev?.gridRows || 8;
  const supportsLevels = evt.supportsLevels ?? dev?.supportsLevels ?? true;
  const forcePatternControl = (!supportsLevels) || ((cols <= 8 && rows <= 8) && evt.deviceId !== primaryId);
  const isPrimary = !primaryId || evt.deviceId === primaryId;
  const isLarge = (cols > 8 || rows > 8);
  const useUiMode = isPrimary && isLarge && !monomeControlsEnabled();
  const resp = state.handleGridKey(evt.x, evt.y, evt.s, { forcePatternControl, uiMode: useUiMode, monome: true });
  const events = Array.isArray(resp) ? resp : (resp ? [resp] : []);
  dispatchGridEvents(events);
  renderAndPush();
});
serial.on("log", (msg) => {
  console.log(msg);
  broadcast({ type: "log", message: msg });
});
serial.on("error", (err) => {
  console.error(err);
  broadcast({ type: "error", message: err.message || String(err) });
});
serial.on("grid_status", (payload) => {
  const connected = !!(payload && payload.connected);
  gridConnected = connected;
  lastGridDevices = payload?.devices || [];
  updateFullScaleMode(lastGridDevices);
  broadcastGridStatus(connected, lastGridDevices);
  renderAndPush(true);
});

serial.on("device_ready", (info) => {
  // Force a full redraw on the specific device and broadcast fresh state
  const devices = serial.deviceList?.() || [];
  lastGridDevices = devices;
  updateFullScaleMode(devices);
  broadcastGridStatus(true, devices);
  renderAndPush(true);
  if (info?.id) {
    serial.fullResync?.({ deviceId: info.id });
  } else {
    serial.fullResync?.();
  }
});

function broadcastState(ws = null) {
  const transposes = state.pages.map((p, idx) => (idx === 0 ? null : (p?.transpose || 0)));
  const noteViewOffsets = state.pages.map((p, idx) => (idx === 0 ? null : state.getNoteViewOffset(idx)));
  const names = state.deviceNames || state.pages.map((p, idx) => (idx === 0 ? null : p?.name || `Device ${idx}`));
  const notes = state.deviceNotes || state.pages.map((p, idx) => (idx === 0 ? null : p?.note || ""));
  const colors = state.deviceColors || state.pages.map((p, idx) => (idx === 0 ? null : p?.color || "#ffb703"));
  const deviceOrder = state.deviceOrder || Array.from({ length: 8 }, (_, i) => i + 1);
  const sequencerTypes = state.pages.map((p, idx) => (idx === 0 ? null : p?.sequencerType || "mono"));
  const activePatterns = state.pages.map((p, idx) => (idx === 0 ? null : p?.active_pattern || 1));
  const pendingPatterns = state.pages.map((p, idx) => (idx === 0 ? null : p?.pending_pattern || null));
  const drumNotes = state.pages.map((p, idx) => (idx === 0 ? null : p?.drumNotes || null));
  const ccNumbers = state.pages.map((p, idx) => (idx === 0 ? null : (p?.ccNumber ?? 1)));
  const mdTracks = state.pages.map((p, idx) => (idx === 0 ? null : (p?.mdTrack || 1)));
  const patternLengths = state.pages.map((p, idx) => {
    if (idx === 0 || !p) return null;
    return p.patterns.map((pat, pi) => (pi === 0 || !pat ? null : pat.length_steps || 16));
  });
  const patternTimeScales = state.pages.map((p, idx) => {
    if (idx === 0 || !p) return null;
    return p.patterns.map((pat, pi) => (pi === 0 || !pat ? null : pat.time_scale || 1));
  });
  const octaveOverlays = state.octaveOverlaySnapshot({ uiMode: fullScaleMode });
  const barPlayheads = state.pages.map((p, idx) => {
    if (idx === 0 || !p) return null;
    const pat = p.patterns?.[p.active_pattern];
    if (!pat || p.sequencerStopped) return null;
    const len = Math.max(1, pat.length_steps || 16);
    const bars = Math.max(1, Math.ceil(len / 16));
    const pos = (state.playheads?.[idx] ?? 0) % len;
    return Math.min(bars - 1, Math.floor(pos / 16));
  });
  const barViews = state.pages.map((p, idx) => {
    if (idx === 0 || !p) return null;
    return p.patterns.map((pat, pi) => (pi === 0 || !pat ? null : pat.barView || 0));
  });
  const deviceHasData = state.pages.map((p, idx) => (idx === 0 ? null : state.deviceHasData(idx)));
  const deviceStopped = state.pages.map((p, idx) => (idx === 0 ? null : !!p?.sequencerStopped));
  const msg = JSON.stringify({
    type: "state",
    appVersion,
    tempo: state.tempo,
    externalBpm,
    swing: state.swing,
    baseDivision: state.baseDivision,
    gateLength: state.gateLength,
    gateLedBoost: !!state.gateLedBoost,
    clearParameterLocksWhenStepInactive: state.clearParameterLocksWhenStepInactive,
    midi: state.midi,
    currentPage: state.currentPage,
    patternControlMode: state.patternControlMode,
    scale: state.scale,
    setName: state.setName,
    transposes,
    noteViewOffsets,
    noteViewPitches: state.noteViewPitches(),
    names,
    notes,
    colors,
    deviceOrder,
    sequencerTypes,
    drumNotes,
    ccNumbers,
    clockSource,
    clockInput: clockInputId,
    clockOut: clockOutEnabled,
    clockOutDevice,
    g2LockLeadMs: nativeLockLead.g2,
    ledLevels: state.ledLevels,
    activePatterns,
    pendingPatterns,
    patternLengths,
    patternTimeScales,
    barViews,
    barPlayheads,
    deviceHasData,
    deviceStopped,
    trackActivity: lastTrackActivityMask,
    mdTracks,
    octaveOverlays,
    follow: followEnabled,
    autoFill: autoFillBars,
    monoSlidePad: state.monoSlidePad,
    patternControlLatch: state.patternControlLatch,
    gridConnected,
    ...gridLayoutStatus(),
    devices: lastGridDevices,
    isomorphicModes: state.isomorphicModes,
    isomorphicLayout: state.isomorphicLayout
  });
  if (ws) {
    ws.send(msg);
    return;
  }
  wss.clients.forEach((client) => {
    if (client.readyState === client.OPEN) client.send(msg);
  });
}

function normalizeTd3OctaveApplyMode(raw) {
  return raw === "legacy_octave_shift" ? "legacy_octave_shift" : "note_view_navigation";
}

function handleClientMessage(ws, data) {
  if (!data || typeof data !== "object") return;
  switch (data.type) {
    case "subscribe_ni_surface":
      if (!localNiClients.has(ws)) break;
      niSurfaces.set(ws, null);
      updateNiGridPublisher();
      pushNiSurface();
      ws.send(JSON.stringify({ type: "track_activity", mask: lastTrackActivityMask }));
      break;
    case "ni_ownership":
      if (niSurfaces.has(ws) && typeof data.active === "boolean"
        && (data.device === undefined || (typeof data.device === "string" && data.device.length <= 64))) {
        updateNiOwnership(ws, data.device, data.active);
      }
      break;
    case "ni_pattern_launcher":
      if (typeof data.pressed === "boolean") setNiPatternLauncherPressed(ws, data.device, data.pressed);
      break;
    case "register_ni_ui":
      if (localNiClients.has(ws)) {
        niUiClients.set(ws, { desktop: data.desktop === true, midiOutputs: [] });
        updateNiGridPublisher();
      }
      break;
    case "ni_grid_frame":
      if (ws === niGridPublisher && data.launcher === state.patternControlMode && isCurrentChainView(data.view)
          && typeof data.image === "string" && data.image.length <= 196608 && /^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i.test(data.image)) {
        niGridFrame = { view: data.view, launcher: data.launcher, image: data.image };
      }
      break;
    case "ni_midi_outputs": {
      const ui = niUiClients.get(ws);
      if (!ui || !Array.isArray(data.outputs)) break;
      ui.midiOutputs = data.outputs.slice(0, 128).filter((port) =>
        typeof port?.id === "string" && port.id.length > 0 && port.id.length <= 256 && typeof port.name === "string"
      ).map(({ id, name }) => ({ id, name: name.slice(0, 256) || id }));
      break;
    }
    case "ni_edit": {
      if (!niSurfaces.has(ws) || state.patternControlMode || !NI_EDIT_ACTIONS.has(data.action)) break;
      if (data.device !== undefined && !hasNiOwnership(ws, data.device)) break;
      const [renderer] = getNiUiClient();
      if (renderer) renderer.send(JSON.stringify({ type: "ni_edit", action: data.action }));
      else ws.send(JSON.stringify({ type: "ni_toast", text: "Open Studio Grid to edit" }));
      break;
    }
    case "ni_note_edit": {
      if (!hasNiOwnership(ws, data.device)) break;
      const event = state.editHeldNote(data.action);
      if (event) dispatchGridEvents([event]);
      renderAndPush();
      break;
    }
    case "ni_ui_toast":
      if (!niUiClients.has(ws) || typeof data.text !== "string" || !data.text.trim()) break;
      for (const client of niSurfaces.keys()) {
        if (client.readyState === client.OPEN) client.send(JSON.stringify({ type: "ni_toast", text: data.text.slice(0, 160) }));
      }
      break;
    case "ni_control": {
      if (!niSurfaces.has(ws) || state.patternControlMode) break;
      if ((Number.isInteger(data.slot) || Number.isInteger(data.pattern)) && state.getHeldNoteEdit()) break;
      if ((data.device !== undefined || data.setupPage != null) && !hasNiOwnership(ws, data.device)) break;
      if (data.setupPage != null && state.getHeldNoteEdit()) break;
      const [, ui] = getNiUiClient();
      const command = niControlCommand(state, data, clockSource, ui?.midiOutputs);
      if (command) handleClientMessage(ws, command);
      break;
    }
    case "led_frame":
      serial.sendLEDFrame(data.frame);
      break;
    case "grid_key":
      {
        if (typeof data.patternControlMode === "boolean" && data.patternControlMode !== state.patternControlMode) break;
        const patternLauncher = data.patternLauncher === true && data.x === PATTERN_CONTROL_GRID_X && data.y === PATTERN_CONTROL_GRID_Y;
        const resp = state.handleGridKey(data.x, data.y, data.s, { uiMode: fullScaleMode, patternLauncher });
        const events = Array.isArray(resp) ? resp : (resp ? [resp] : []);
        dispatchGridEvents(events);
      }
      maybeBroadcastPage();
      renderAndPush();
      break;
    case "set_isomorphic_mode":
      {
        const page = Number.isFinite(data.page) ? data.page : state.currentPage;
        const res = state.setIsomorphicMode(page, !!data.enabled);
        if (res !== false) {
          dispatchGridEvents([{ type: "isomorphic_mode", page, enabled: state.isIsomorphicMode(page) }]);
        }
      }
      renderAndPush();
      break;
    case "set_isomorphic_layout":
      {
        const res = state.setIsomorphicLayout(data.layout || data);
        if (res !== false) {
          broadcast({ type: "isomorphic_layout", layout: state.isomorphicLayout });
        }
      }
      renderAndPush();
      break;
    case "get_step_state":
      {
        const info = state.getStepInfo(data.x, data.y, { uiMode: fullScaleMode });
        ws.send(JSON.stringify({ type: "step_state", page: state.currentPage, x: data.x, y: data.y, ...info }));
      }
      break;
    case "get_steps_state":
      {
        const steps = Array.isArray(data.steps) ? data.steps : [];
        const payload = steps.map((step) => {
          const x = Number(step?.x);
          const y = Number(step?.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
          const info = state.getStepInfo(x, y, { uiMode: fullScaleMode });
          return { x, y, ...info };
        }).filter(Boolean);
        ws.send(JSON.stringify({ type: "steps_state", requestId: data.requestId, page: state.currentPage, steps: payload }));
      }
      break;
    case "move_steps":
      {
        const res = state.moveSteps(data.steps, Number(data.dx) || 0, Number(data.dy) || 0, { uiMode: fullScaleMode });
        ws.send(JSON.stringify({ type: "move_steps_result", requestId: data.requestId, ...res }));
        if (res?.ok) renderAndPush();
      }
      break;
    case "copy_steps":
      {
        const res = state.copySteps(data.steps, Number(data.dx) || 0, Number(data.dy) || 0, { uiMode: fullScaleMode });
        ws.send(JSON.stringify({ type: "move_steps_result", requestId: data.requestId, ...res }));
        if (res?.ok) renderAndPush();
      }
      break;
    case "set_step_accent":
      {
        const res = state.setStepAccent(data.x, data.y, data.accent, { uiMode: fullScaleMode });
        if (res) {
          broadcast({ type: "accent_overlay", page: state.currentPage, x: data.x, y: data.y, accent: res.accent });
          renderAndPush();
        }
      }
      break;
    case "set_step_slide":
      {
        const res = state.setStepSlide(data.x, data.y, data.slide, { uiMode: fullScaleMode });
        if (res) {
          broadcast({ type: "slide_overlay", page: state.currentPage, x: data.x, y: data.y, slide: res.slide });
          renderAndPush();
        }
      }
      break;
    case "begin_note_press":
      {
        gridNotePresses.delete(ws);
        if (!isCurrentChainView(data.view) || state.patternControlMode || state.microtiming.active
            || state.isIsomorphicMode()) break;
        const { x, y } = data;
        const pattern = state.getPattern();
        const view = noteChainView();
        const type = state.pages[view.page]?.sequencerType;
        if (type !== "mono" && type !== "poly") break;
        if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= 16
            || view.bar * 16 + x >= pattern.length_steps) break;
        const opts = { uiMode: fullScaleMode };
        const anchor = state.getStepInfo(x, y, opts);
        if (!anchor.exists) break;
        gridNotePresses.set(ws, { x, y, view, pattern, wasOn: anchor.on });
        if (!anchor.on) {
          tapGridNote(x, y, opts);
          ws.send(JSON.stringify({ type: "grid_note_edited" }));
          renderAndPush();
        }
      }
      break;
    case "finish_note_press":
      {
        const press = takeGridNotePress(ws, data.x, data.y, data.view);
        if (!press || !Array.isArray(data.paintSteps)) break;
        const opts = { uiMode: fullScaleMode };
        const removeAnchor = press.wasOn && state.getStepInfo(press.x, press.y, opts).on;
        if (removeAnchor) tapGridNote(press.x, press.y, opts);
        const painted = paintGridNoteSteps(data.paintSteps, press, opts);
        if (removeAnchor || painted) {
          ws.send(JSON.stringify({ type: "grid_note_edited" }));
          renderAndPush();
        }
      }
      break;
    case "preview_shorten_chain":
      {
        if (data.range == null) {
          if (clearHardwareChainPreview(ws)) renderAndPush();
          break;
        }
        const { startX, fromX, endX, y } = data.range;
        if (!isCurrentChainView(data.view)
            || !state.canShortenNoteChain(startX, fromX, endX, y, { uiMode: fullScaleMode })) break;
        hardwareChainPreview = {
          owner: ws, view: noteChainView(), pattern: state.getPattern(), range: { startX, fromX, endX, y }
        };
        renderAndPush();
      }
      break;
    case "shorten_chain":
      {
        gridNotePresses.delete(ws);
        const cleared = clearHardwareChainPreview(ws);
        const { startX, fromX, endX, y } = data.range || {};
        const shortened = isCurrentChainView(data.view)
          && state.shortenNoteChain(startX, fromX, endX, y, { uiMode: fullScaleMode });
        if (cleared || shortened) renderAndPush();
      }
      break;
    case "drag_note":
    case "create_chain":
      {
        const opts = { uiMode: fullScaleMode };
        let res;
        if (data.range) {
          if (!isCurrentChainView(data.view)) break;
          const { startX, endX, y } = data.range;
          if (data.type === "drag_note") {
            const press = takeGridNotePress(ws, startX, y, data.view);
            if (!press) break;
            if (!press.wasOn) {
              if (paintGridNoteSteps(data.paintSteps, press, opts)) renderAndPush();
              break;
            }
            if (!state.getStepInfo(startX, y, opts).on) break;
          } else {
            gridNotePresses.delete(ws);
          }
          res = state.createChainFromRange(startX, endX, y, opts);
        } else if (data.type === "create_chain") {
          res = state.createChainFromSelection(data.steps, opts);
        }
        if (res?.ok) {
          broadcastNoteChainCreated(res);
          renderAndPush();
        }
      }
      break;
    case "set_step_octave":
      {
        const res = state.setStepOctave(data.x, data.y, data.delta, { uiMode: fullScaleMode });
        if (res) {
          broadcast({ type: "octave_overlay", page: state.currentPage, x: data.x, y: data.y, octave: res.octave, delta: res.delta, changed: true });
          renderAndPush();
        }
      }
      break;
    case "set_step_micro":
      {
        const res = state.setStepMicroOffset(data.x, data.y, data.delta, { uiMode: fullScaleMode });
        if (res) {
          const page = state.pages[state.currentPage];
          const pat = page?.patterns?.[page?.active_pattern];
          const abs = pat ? data.x + (pat.barView || 0) * 16 : -1;
          const step = abs >= 0 && abs < (pat?.steps?.length || 0) ? pat.steps[abs] : null;
          const seqType = page?.sequencerType || "mono";
          const rowInfo = state.getRowInfo(data.y, { uiMode: fullScaleMode });
          const degree = rowInfo?.degree ?? 0;
          const octave = (seqType === "poly" || seqType === "drum")
            ? state.getNoteOctave(step, degree)
            : (step?.octave || 0);
          broadcast({
            type: "micro_overlay",
            page: state.currentPage,
            x: data.x,
            y: data.y,
            rawY: fullScaleMode ? (data.y === 0 ? 6 : data.y - 1) : data.y,
            octave,
            microOffset: res.microOffset,
            delta: res.delta
          });
          renderAndPush();
        }
      }
      break;
    case "set_base_division":
      {
        state.setBaseDivision(data.division);
        broadcast({ type: "base_division", division: state.baseDivision });
      }
      break;
    case "set_gate_length":
      {
        state.setGateLength(data.length);
        broadcast({ type: "gate_length", length: state.gateLength });
      }
      break;
    case "set_gate_led_boost":
      {
        state.gateLedBoost = !!data.enabled;
        broadcast({ type: "gate_led_boost", enabled: state.gateLedBoost });
        renderAndPush();
      }
      break;
    case "set_pattern_control_latch":
      if (data.enabled && niLauncherHolder) setNiPatternLauncherPressed(niLauncherHolder.ws, niLauncherHolder.device, false);
      state.patternControlLatch = !!data.enabled;
      broadcast({ type: "pattern_control_latch", enabled: state.patternControlLatch });
      renderAndPush();
      break;
    case "set_monome_controls":
      if (typeof data.enabled === "boolean") {
        showMonomeControls = data.enabled;
        updateFullScaleMode(lastGridDevices);
        broadcastGridStatus(gridConnected, lastGridDevices);
        renderAndPush(true);
      }
      break;
    case "set_monome_rotation":
      if (serial.setRotation(data.degrees)) broadcastGridStatus();
      break;
    case "tempo":
      if (clockSource === "link") {
        if (localNordClients.has(ws) && Number.isFinite(data.bpm)) {
          const bpm = Math.max(20, Math.min(300, data.bpm));
          if (Math.abs(link.tempo - bpm) > 0.001) link.tempo = bpm;
          updateLinkStatus();
        }
        break;
      }
      state.setTempo(data.bpm);
      transport.bpm = state.tempo;
      broadcastTempo();
      break;
    case "external_tempo":
      if (clockSource === "external" && ws === externalClockOwner && Number.isFinite(data.bpm)) {
        const bpm = Math.max(20, Math.min(300, Math.round(data.bpm * 10) / 10));
        if (bpm !== externalBpm) {
          externalBpm = bpm;
          state.animationTempo = bpm;
          broadcast({ type: "external_tempo", bpm });
        }
      }
      break;
    case "set_scale":
      {
        const prevLayout = state.isomorphicLayout ? { ...state.isomorphicLayout } : null;
        state.setScale(data.root, data.mode);
        broadcast({ type: "scale", scale: state.scale });
        const nextLayout = state.isomorphicLayout;
        if (!prevLayout || prevLayout.base !== nextLayout.base || prevLayout.stepX !== nextLayout.stepX || prevLayout.stepY !== nextLayout.stepY) {
          broadcast({ type: "isomorphic_layout", layout: nextLayout });
        }
      }
      break;
    case "set_swing":
      state.setSwing(data.swing);
      broadcastParameterConfig();
      broadcast({ type: "swing", swing: state.swing });
      break;
    case "set_transpose":
      state.setTranspose(data.page, data.transpose);
      broadcast({ type: "transpose", page: data.page, transpose: state.pages[data.page]?.transpose || 0 });
      break;
    case "shift_note_view":
    case "set_note_view_offset":
      {
        const page = Number.isFinite(data.page) ? data.page : state.currentPage;
        const offset = data.type === "shift_note_view"
          ? state.shiftNoteView(page, data.delta)
          : (Number.isFinite(data.offset) && state.setNoteViewOffset(page, data.offset)
            ? state.getNoteViewOffset(page) : null);
        if (offset != null) {
          broadcast({ type: "note_view_offset", page, offset });
          broadcast({ type: "octave_overlay", page, clearAll: true });
          renderAndPush();
        }
      }
      break;
    case "set_device_name":
      state.setDeviceName(data.page, data.name);
      broadcast({ type: "device_name", page: data.page, name: state.deviceNames[data.page] });
      break;
    case "set_device_note":
      state.setDeviceNote(data.page, data.note);
      broadcast({ type: "device_note", page: data.page, note: state.deviceNotes[data.page] });
      break;
    case "set_device_color":
      state.setDeviceColor(data.page, data.color);
      broadcast({ type: "device_color", page: data.page, color: state.deviceColors[data.page] });
      break;
    case "set_device_order":
      state.setDeviceOrder(data.order);
      broadcast({ type: "device_order", order: state.deviceOrder });
      renderAndPush();
      break;
    case "set_set_name":
      state.setSetName(data.name);
      broadcast({ type: "set_name", name: state.setName });
      break;
    case "set_page":
      if (state.setPage(data.page)) {
        maybeBroadcastPage();
        renderAndPush();
      }
      break;
    case "g2_connect":
    case "g2_read_patch":
    case "g2_test_parameter":
      if (!Number.isSafeInteger(data.requestId)) break;
      if (localNordClients.has(ws)) void sendNordG2Patch(ws, data);
      else ws.send(JSON.stringify({
        type: "g2_patch", requestId: data.requestId, error: "Open Studio Grid on localhost to access the Nord G2 USB port."
      }));
      break;
    case "set_g2_lock_lead":
      if (localNordClients.has(ws) && isG2LockLeadMs(data.ms) && data.ms !== nativeLockLead.g2) {
        nativeLockLead.g2 = data.ms;
        broadcast({ type: "g2_lock_lead", ms: data.ms });
      }
      break;
    case "live_reconnect": {
      if (!liveBrowsers.has(ws)) break;
      if (transport.running || abletonPlayback.polling) {
        ws.send(JSON.stringify({ type: "parameter_error", error: transport.running
          ? "Stop Studio Grid playback before reconnecting Live." : "Live is already connecting. Try again shortly." }));
        break;
      }
      abletonPlayback.disconnect();
      void pollLivePlayback();
      break;
    }
    case "live_list_tracks":
    case "live_read_devices":
      if (Number.isSafeInteger(data.requestId)) void handleLiveRequest(ws, data);
      break;
    case "live_targets_inactive": {
      if (!liveBrowsers.has(ws) || !Number.isInteger(data.page) || !Array.isArray(data.ids) || data.ids.length > 4) break;
      const track = state.parameterTrack(data.page);
      if (track?.parameterDevice.adapter !== "live") break;
      for (const lane of track.parameterLanes) {
        if (lane && data.ids.includes(lane.id)) lane.inactive = true;
      }
      broadcastParameterConfig();
      break;
    }
    case "g2_disconnect":
      if (ws === nordG2Permission) void disconnectNordG2();
      break;
    case "set_parameter_device": {
      const track = state.parameterTrack(data.page);
      const previousDevice = track?.parameterDevice;
      const previousLanes = track?.parameterLanes.slice();
      const liveConnection = data.adapter === "live" ? liveBrowsers.get(ws) : null;
      const liveTrack = data.liveTrack == null ? null : liveConnection?.tracks.find(({ index, name }) =>
        index === data.liveTrack.index && name === data.liveTrack.name);
      const error = data.adapter === "live" && (!abletonPlayback.version || !liveConnection || liveTrack === undefined)
        ? "Add Studio Grid Bridge to Live and choose a Live track."
        : state.setParameterDevice(data.page, data.adapter, data.slot, liveTrack);
      if (error) ws.send(JSON.stringify({ type: "parameter_error", error }));
      else {
        if (previousDevice !== track.parameterDevice) {
          for (const lane of previousLanes) {
            if (lane?.native && previousDevice.adapter === "g2") nordG2Playback.release({ ...lane, slot: previousDevice.slot });
          }
        }
        broadcastParameterConfig();
        ws.send(JSON.stringify({ type: "parameter_device_saved" }));
      }
      break;
    }
    case "g2_bind_lane": {
      const track = state.parameterTrack(data.page);
      try {
        if (ws !== nordG2Permission || track?.parameterDevice.adapter !== "g2") {
          throw new Error("Connect the track’s Nord G2 first.");
        }
        const { slot } = track.parameterDevice;
        const patch = nordG2Slots.get(slot);
        if (!patch || patch.topology !== data.topology) throw new Error("Read the selected slot before assigning a parameter.");
        const { address, parameter, value } = liveG2Target(patch, { slot, native: {
          ...data.native, topology: data.topology
        } });
        const previous = track.parameterLanes[data.lane];
        const error = state.setParameterAssignment(data.page, data.lane, {
          id: data.id, name: data.name || parameter.name,
          native: { ...data.native, topology: patch.topology, type: address.type },
          baseline: { value, at: Date.now() }
        });
        if (error) throw new Error(error);
        if (previous?.native) nordG2Playback.release({ ...previous, slot });
        broadcastParameterConfig();
        ws.send(JSON.stringify({ type: "parameter_saved" }));
      } catch (error) {
        ws.send(JSON.stringify({ type: "parameter_error", error: error.message }));
      }
      break;
    }
    case "set_parameter_assignment": {
      const track = state.parameterTrack(data.page);
      if (!track) break;
      if (track.parameterDevice.adapter === "g2" && data.assignment !== null) {
        ws.send(JSON.stringify({ type: "parameter_error", error: "Use the Nord G2 parameter picker to assign a lane." }));
        break;
      }
      if (track.parameterDevice.adapter === "live" && data.assignment !== null) {
        const liveTrack = track.parameterDevice.liveTrack;
        const catalog = liveBrowsers.get(ws)?.devicesByTrack.get(liveTrack?.index);
        const destination = data.assignment?.native;
        const device = catalog?.devices.find((entry) => entry.index === destination?.device && entry.name === destination?.deviceName);
        const parameter = device?.parameters.find((entry) =>
          entry.index === destination?.parameter && entry.name === destination?.parameterName);
        if (!abletonPlayback.version || catalog?.name !== liveTrack?.name || !parameter || parameter.writable === false) {
          ws.send(JSON.stringify({ type: "parameter_error", error: "Choose a parameter from the selected Live track." }));
          break;
        }
      }
      const launcherRoute = isLauncherParameterPage(data.page) ? data.launcherRoute : undefined;
      const route = launcherRoute ?? state.parameterRoute(data.page);
      const confirmBaseline = track.parameterDevice.adapter === "midi" && data.confirmBaseline;
      const confirmRoute = track.parameterDevice.adapter === "midi" && data.assignment && (confirmBaseline || data.expectedRoute?.outId);
      if (confirmRoute && (!route?.outId || route.outId !== data.expectedRoute?.outId ||
          route.channel !== data.expectedRoute?.channel)) {
        ws.send(JSON.stringify({ type: "parameter_error", error: "The track’s MIDI output changed. Check the track and save again." }));
        break;
      }
      const previous = track.parameterLanes[data.lane];
      const draft = confirmRoute ? { ...data.assignment, stale: false } : data.assignment;
      const error = state.setParameterAssignment(data.page, data.lane, draft, launcherRoute);
      if (error) {
        ws.send(JSON.stringify({ type: "parameter_error", error }));
        break;
      }
      if (previous?.native && track.parameterDevice.adapter === "g2") nordG2Playback.release({ ...previous, slot: track.parameterDevice.slot });
      const assignment = track.parameterLanes[data.lane];
      const verified = confirmRoute ? assignment?.id : null;
      const preview = verified && confirmBaseline && assignment.baseline && !transport.running ? ++nextParameterPreview : null;
      if (preview) parameterPreviews.set(preview, { client: ws, cc: assignment.cc, value: assignment.baseline.value, channel: route.channel });
      broadcastParameterConfig(null, { verified, preview });
      if (track.parameterDevice.adapter === "live") void pollLivePlayback();
      ws.send(JSON.stringify({ type: "parameter_saved" }));
      if (preview && !parameterOutputOwner) finishParameterPreview(preview, false);
      renderAndPush();
      break;
    }
    case "parameter_preview_result":
      if (ws === parameterOutputOwner && typeof data.sent === "boolean" && parameterPreviews.has(data.preview)) {
        finishParameterPreview(data.preview, data.sent);
      }
      break;
    case "set_trig":
      if (state.setTrig(data.page, data.pattern, data.step, data.trig)) renderAndPush();
      break;
    case "fill_hold":
      if (data.active === true) fillHolds.add(ws);
      else fillHolds.delete(ws);
      broadcastFill();
      break;
    case "set_parameter_playback_enabled":
      if (eventListeners.has(ws) && typeof data.enabled === "boolean" && data.enabled !== nativeParameterSteps.enabled) {
        nativeParameterSteps.setEnabled(data.enabled);
        if (!data.enabled) nordG2Playback.stop();
        broadcast({ type: "parameter_playback_enabled", enabled: data.enabled });
        renderAndPush();
      }
      break;
    case "set_clear_parameter_locks_when_step_inactive":
      if (typeof data.enabled === "boolean") {
        state.clearParameterLocksWhenStepInactive = data.enabled;
        broadcast({ type: "clear_parameter_locks_when_step_inactive", enabled: data.enabled });
      }
      break;
    case "set_parameter_steps":
    case "set_parameter_step": {
      if (!Number.isInteger(data.lane) || !state.parameterTrack(data.page)?.parameterLanes[data.lane]) break;
      const edits = data.type === "set_parameter_step" ? [data] : data.edits;
      if (!Array.isArray(edits) || edits.length > 16) break;
      for (const entry of edits) {
        const edit = {};
        if (entry?.lock === null || (Number.isInteger(entry?.lock) && entry.lock >= 0 && entry.lock <= 127)) edit.lock = entry.lock;
        if (typeof entry?.slide === "boolean") edit.slide = entry.slide;
        if (Object.keys(edit).length) state.setParameterStep(data.page, data.pattern, data.lane, entry.step, edit);
      }
      renderAndPush();
      break;
    }
    case "set_pattern":
      state.setPattern(data.pattern);
      broadcastPatternStatus(state.currentPage);
      renderAndPush();
      break;
    case "set_pattern_length":
      state.setPatternLength(
        state.currentPage,
        data.pattern || state.pages[state.currentPage]?.active_pattern || 1,
        data.length,
        { autoFill: autoFillBars }
      );
      broadcastPatternLength(
        state.currentPage,
        data.pattern || state.pages[state.currentPage]?.active_pattern || 1,
        { silent: !!data.silent }
      );
      renderAndPush();
      break;
    case "set_pattern_time_scale":
      state.setPatternTimeScale(
        state.currentPage,
        data.pattern || state.pages[state.currentPage]?.active_pattern || 1,
        data.scale
      );
      broadcastPatternTimeScale(state.currentPage, data.pattern || state.pages[state.currentPage]?.active_pattern || 1);
      renderAndPush();
      break;
    case "set_bar_view":
      state.setBarView(state.currentPage, data.pattern || state.pages[state.currentPage]?.active_pattern || 1, data.bar || 0);
      broadcastBarView(state.currentPage, data.pattern || state.pages[state.currentPage]?.active_pattern || 1);
      renderAndPush();
      break;
    case "set_follow":
      followEnabled = !!data.enabled;
      broadcast({ type: "follow", enabled: followEnabled });
      renderAndPush();
      break;
    case "set_auto_fill":
      autoFillBars = !!data.enabled;
      broadcast({ type: "auto_fill", enabled: autoFillBars });
      break;
    case "copy_pattern": {
      const pat = state.patternSnapshot(state.currentPage, state.pages[state.currentPage]?.active_pattern || 1);
      if (pat) ws.send(JSON.stringify({ type: "copy_pattern", data: pat }));
      break;
    }
    case "copy_bar": {
      const patIdx = state.pages[state.currentPage]?.active_pattern || 1;
      const bar = data.bar || 0;
      const barSnap = state.barSnapshot(state.currentPage, patIdx, bar);
      if (barSnap) ws.send(JSON.stringify({ type: "copy_bar", data: barSnap }));
      break;
    }
    case "paste_pattern":
      state.applyPatternSnapshot(state.currentPage, state.pages[state.currentPage]?.active_pattern || 1, data.data || data.pattern);
      broadcastPatternLength(state.currentPage, state.pages[state.currentPage]?.active_pattern || 1);
      broadcastPatternTimeScale(state.currentPage, state.pages[state.currentPage]?.active_pattern || 1);
      broadcastBarView(state.currentPage, state.pages[state.currentPage]?.active_pattern || 1);
      renderAndPush();
      break;
    case "paste_bar": {
      const patIdx = state.pages[state.currentPage]?.active_pattern || 1;
      state.applyBarSnapshot(state.currentPage, patIdx, data.bar || 0, data.data || data.barData);
      renderAndPush();
      break;
    }
    case "clear_pattern":
      state.clearPattern(state.currentPage, state.pages[state.currentPage]?.active_pattern || 1);
      renderAndPush();
      break;
    case "clear_bar": {
      const patIdx = state.pages[state.currentPage]?.active_pattern || 1;
      state.clearBar(state.currentPage, patIdx, data.bar || 0);
      renderAndPush();
      break;
    }
    case "shift_pattern": {
      const page = data.page || state.currentPage;
      const patIdx = data.pattern || state.pages[page]?.active_pattern || 1;
      const bar = Number.isFinite(Number(data.bar)) ? Number(data.bar) : null;
      const dx = Number.isFinite(Number(data.dx)) ? Number(data.dx) : 0;
      const dy = Number.isFinite(Number(data.dy)) ? Number(data.dy) : 0;
      if (state.shiftPattern(page, patIdx, { dx, dy, bar })) {
        renderAndPush();
      }
      break;
    }
    case "set_midi":
      state.setMidiConfig(data.page, { outId: data.outId, channel: data.channel });
      broadcast({ type: "midi_config", page: data.page, cfg: state.midi[data.page] });
      broadcastParameterConfig();
      break;
    case "set_md_slide_factor":
      state.setMDSlideFactor(data.value);
      break;
    case "set_md_slide_params":
      state.setMDSlideParams({ factor: data.factor, curve: data.curve, baseMs: data.baseMs });
      break;
    case "set_mono_slide_pad":
      state.setMonoSlidePad(data.value);
      broadcast({ type: "mono_slide_pad", value: state.monoSlidePad });
      break;
    case "set_drum_note":
      state.setDrumNote(data.page || state.currentPage, data.row, data.note);
      broadcastState();
      renderAndPush();
      break;
    case "set_seq_type": {
      const seq = data.seqType || data.type;
      const page = Number(data.page) || state.currentPage;
      if (page >= 1 && page <= 8 && (seq === "mono" || seq === "poly" || seq === "drum" || seq === "cc" || seq === "mdtonal")) {
        state.setSequencerType(page, seq);
        broadcast({ type: "seq_type", page, seqType: seq });
        renderAndPush();
      }
      break;
    }
    case "pattern_poly_check": {
      const page = Number(data.page) || state.currentPage;
      const pattern = Number(data.pattern) || state.pages[page]?.active_pattern || 1;
      const multi = state.patternHasPolySteps(page, pattern);
      ws.send(JSON.stringify({ type: "pattern_poly_status", page, pattern, multi, requestId: data.requestId || null }));
      break;
    }
    case "set_cc_number":
      state.setCCNumber(data.page || state.currentPage, data.cc);
      broadcastParameterConfig();
      broadcastState();
      break;
    case "set_md_track": {
      const page = data.page || state.currentPage;
      state.setMDTrack(page, data.track);
      broadcastParameterConfig();
      broadcast({ type: "md_track", page, track: state.pages[page]?.mdTrack || 1 });
      break;
    }
    case "set_led_levels":
      state.setLedLevels(data.levels || {});
      broadcast({ type: "led_levels", levels: state.ledLevels });
      renderAndPush();
      break;
    case "subscribe_events":
    case "subscribe_midi":
      eventListeners.add(ws);
      updateParameterOutputOwner();
      break;
    case "midi_log":
      if (data?.data) {
        console.log("[midi-log]", data.data);
      }
      break;
    case "lock_trace_enable":
      if (localNordClients.has(ws)) lockTraceClients.add(ws);
      break;
    case "lock_trace_batch":
      if (lockTraceClients.has(ws) && Array.isArray(data.records) && data.records.length <= LOCK_TRACE_BATCH &&
          Number.isSafeInteger(data.dropped) && data.dropped >= 0 && (data.records.length || data.dropped)) {
        writeLockTrace(data.records, data.dropped, "renderer");
      }
      break;
    case "set_clock_source":
      if (clockSource !== "link" && (data.source === "internal" || data.source === "external")) {
        setClockSource(data.source, ws, data.source === "external" && data.preserveTransport === true);
      }
      break;
    case "set_ableton_link":
      if (localNordClients.has(ws) && typeof data.enabled === "boolean") {
        setAbletonLink(data.enabled, ws, data.nextStep);
      }
      break;
    case "set_link_start_stop_sync":
      if (localNordClients.has(ws) && typeof data.enabled === "boolean") {
        linkStartStopSync = data.enabled;
        if (clockSource === "link") {
          link.startStopSyncEnabled = linkStartStopSync;
          if (linkStartStopSync) clockDriver = null;
        }
        broadcastClockStatus();
      }
      break;
    case "set_clock_out":
      clockOutEnabled = !!data.enabled;
      broadcastClockOut();
      break;
    case "set_clock_out_device":
      clockOutDevice = data.id || data.name || "";
      broadcastClockOutDevice();
      break;
    case "set_clock_input":
      clockInputId = data.id || data.name || "";
      broadcastClockInputs();
      break;
    case "transport":
      if (clockSource === "link") {
        if (data.source === "link" && localNordClients.has(ws)) {
          if (data.action === "start" && !transport.running) {
            link.playing = true;
            startLinkTransport(ws);
          }
          if (data.action === "stop" && transport.running) {
            link.playing = false;
            stopTick(ws);
          }
        }
      } else if (!data.source || data.source === clockSource) {
        const action = data.action || data.subtype;
        if (action === "start") {
          if (data.source === "external" || !transport.running || lastReceivedTick == null ||
              data.restart === true) {
            startTick({ tick: data.tick, initiator: ws });
            clockDriver = ws;
          }
        } else if (action === "stop") {
          stopTick(ws);
        } else if (action === "continue") {
          continueTick({ tick: data.tick, initiator: ws });
          clockDriver = ws;
        }
      }
      if (Number.isSafeInteger(data.requestId)) {
        ws.send(JSON.stringify({ type: "transport_ack", requestId: data.requestId, generation: playbackGeneration, running: transport.running }));
      }
      break;
    case "prepare_step":
      if (clockSource !== "link" && transport.running && data.source === clockSource && (!clockDriver || clockDriver === ws)) {
        const nextStep = nextTransportStep();
        const leadMs = data.atMs - performance.timeOrigin - performance.now();
        if (!preparedStep && data.tick === nextStep && Number.isFinite(data.atMs) && leadMs > 0 &&
            leadMs <= stepLookaheadForLockLeadMs(Math.max(nativeLockLead.g2, liveLockLeadMs())) + 2 &&
            Number.isFinite(data.intervalMs) && data.intervalMs > 0) {
          preparedStep = prepareMusicalStep(nextStep, data);
        }
      }
      break;
    case "native_parameter_deadline":
      if (ws === parameterOutputOwner && Number.isSafeInteger(data.id) && Number.isFinite(data.atMs)) {
        const visit = nativeParameterVisits.find((pending) => pending.nativeVisitId === data.id);
        const at = data.atMs - performance.timeOrigin;
        if (visit && at > visit.at) {
          visit.dispatchAt += at - visit.at;
          visit.at = at;
          traceLock("deadline-updated", { occurrenceId: visit.occurrenceId, targetAtMs: data.atMs,
            dispatchAtMs: performance.timeOrigin + visit.dispatchAt });
          armNativeParameterTimer();
        }
      }
      break;
    case "clockTicks":
      {
        if (clockSource === "link" || (data.source && data.source !== clockSource) ||
            !transport.running || (clockDriver && clockDriver !== ws)) break;
        const ticks = Array.isArray(data.ticks)
          ? data.ticks
          : [{ tick: data.tick, intervalMs: data.intervalMs, atMs: data.atMs }];
        ticks.forEach((evt) => {
          if (!evt || !Number.isFinite(evt.tick)) return;
          const nextTick = Math.max(0, Math.floor(evt.tick));
          if (lastReceivedTick != null && nextTick <= lastReceivedTick) {
            return;
          }
          lastReceivedTick = nextTick;
          transport.tick = nextTick;
          if (transport.mode === "EXTERNAL_MIDI" && Number.isFinite(evt.intervalMs) && evt.intervalMs > 0) {
            lastExternalTickIntervalMs = evt.intervalMs;
          }
          if (transport.tick % TICKS_PER_STEP_EXT === 0) {
            const step = preparedStep?.tick === nextTick ? preparedStep : prepareMusicalStep(nextTick, evt);
            preparedStep = null;
            presentMusicalStep(step);
            broadcastClockStatus();
          }
        });
      }
      break;
    case "export_state":
      (() => {
        const payload = buildExportPayload();
        ws.send(JSON.stringify({ type: "export_state", data: payload }));
      })();
      break;
    case "td3_import_preview":
      (() => {
        try {
          const buf = Buffer.from(data?.data || "", "base64");
          const parsed = parseTd3SeqBuffer(buf);
          const notes = parsed.steps.filter((s) => !s.rest).map((s) => s.midiNote);
          if (!notes.length) {
            ws.send(JSON.stringify({ type: "td3_import_preview", empty: true }));
            return;
          }
          const detected = detectScale(notes);
          const currentScale = state.scale || { root: 0, mode: "major" };
          const differs = detected.mode !== (currentScale.mode || "major") || detected.root !== (currentScale.root || 0);
          ws.send(JSON.stringify({ type: "td3_import_preview", detectedScale: detected, currentScale, differs }));
        } catch (e) {
          ws.send(JSON.stringify({ type: "error", message: e.message || String(e) }));
        }
      })();
      break;
    case "td3_import_payload_preview":
      (() => {
        try {
          const payload = Buffer.from(data?.data || "", "base64");
          const parsed = parseTd3PatternPayload(payload);
          const notes = parsed.steps.filter((s) => !s.rest).map((s) => s.midiNote);
          if (!notes.length) {
            ws.send(JSON.stringify({ type: "td3_import_preview", empty: true }));
            return;
          }
          const detected = detectScale(notes);
          const currentScale = state.scale || { root: 0, mode: "major" };
          const differs = detected.mode !== (currentScale.mode || "major") || detected.root !== (currentScale.root || 0);
          ws.send(JSON.stringify({ type: "td3_import_preview", detectedScale: detected, currentScale, differs }));
        } catch (e) {
          ws.send(JSON.stringify({ type: "error", message: e.message || String(e) }));
        }
      })();
      break;
    case "td3_import_apply":
      (async () => {
        try {
          const buf = Buffer.from(data?.data || "", "base64");
          const mode = data?.mode === "switch_scale" ? "switch_scale" : "fit_current";
          const octaveApplyMode = normalizeTd3OctaveApplyMode(data?.octaveApplyMode);
          if (mode === "switch_scale") {
            const parsed = parseTd3SeqBuffer(buf);
            const notes = parsed.steps.filter((s) => !s.rest).map((s) => s.midiNote);
            const detected = detectScale(notes);
            state.scale = { root: detected.root, mode: detected.mode };
          }
          const res = importTd3Pattern(state, buf, { page: data?.page, applyMode: mode, octaveApplyMode });
          broadcastState();
          renderAndPush();
          ws.send(JSON.stringify({ type: "td3_import_applied", ...res }));
        } catch (e) {
          ws.send(JSON.stringify({ type: "error", message: e.message || String(e) }));
        }
      })();
      break;
    case "td3_import_payload_apply":
      (async () => {
        try {
          const payload = Buffer.from(data?.data || "", "base64");
          const mode = data?.mode === "switch_scale" ? "switch_scale" : "fit_current";
          const octaveApplyMode = normalizeTd3OctaveApplyMode(data?.octaveApplyMode);
          if (mode === "switch_scale") {
            const parsed = parseTd3PatternPayload(payload);
            const notes = parsed.steps.filter((s) => !s.rest).map((s) => s.midiNote);
            const detected = detectScale(notes);
            state.scale = { root: detected.root, mode: detected.mode };
          }
          const res = importTd3PatternPayload(state, payload, { page: data?.page, applyMode: mode, octaveApplyMode });
          broadcastState();
          renderAndPush();
          ws.send(JSON.stringify({ type: "td3_import_applied", ...res }));
        } catch (e) {
          ws.send(JSON.stringify({ type: "error", message: e.message || String(e) }));
        }
      })();
      break;
    case "export_td3":
      (async () => {
        try {
          const tdGroup = Number(data?.group ?? data?.tdGroup);
          const tdPattern = Number(data?.pattern ?? data?.tdPattern);
          const opts = {};
          if (Number.isFinite(tdGroup)) opts.tdGroup = tdGroup;
          if (Number.isFinite(tdPattern)) opts.tdPattern = tdPattern;
          const { buffer } = await buildTd3Seq(state, opts);
          const data = buffer.toString("base64");
          ws.send(JSON.stringify({ type: "export_td3", data }));
        } catch (e) {
          ws.send(JSON.stringify({ type: "error", message: e.message || String(e) }));
        }
      })();
      break;
    case "td3_export_sysex":
      (async () => {
        try {
          const tdGroup = Number(data?.group ?? data?.tdGroup);
          const tdPattern = Number(data?.slot ?? data?.tdPattern);
          const tdPage = Number(data?.page);
          const srcPattern = Number(data?.pattern ?? data?.patternSrc ?? data?.srcPattern);
          const opts = {};
          if (Number.isFinite(tdPage)) opts.page = tdPage;
          if (Number.isFinite(srcPattern)) opts.pattern = srcPattern;
          if (Number.isFinite(tdGroup)) opts.tdGroup = tdGroup;
          if (Number.isFinite(tdPattern)) opts.tdPattern = tdPattern;
          const td3Pattern = deriveTd3PatternFromState(state, opts);
          const sysex = buildTd3SysexPattern(td3Pattern);
          const data64 = Buffer.from(sysex).toString("base64");
          ws.send(JSON.stringify({ type: "td3_export_sysex", data: data64 }));
        } catch (e) {
          ws.send(JSON.stringify({ type: "error", message: e.message || String(e) }));
        }
      })();
      break;
    case "import_state":
      resetParameterPlayback();
      if (data?.snapshot || data?.state) {
        let snap = data.snapshot || data.state || {};
        if (typeof snap === "string") {
          try {
            snap = JSON.parse(snap);
          } catch (e) {
            ws.send(JSON.stringify({ type: "error", message: "Import failed: invalid JSON" }));
            break;
          }
        }
        if (snap && typeof snap === "object" && typeof data?.filename === "string" && !snap.setName) {
          snap.setName = deriveSetNameFromFilename(data.filename);
        }
        if (state.loadSnapshot(snap)) {
          queueNordG2Discovery();
          broadcastParameterConfig(null, { reset: true, keepValidation: data.history === true });
          if (clockSource !== "link") transport.bpm = state.tempo;
          if (typeof snap.autoFill === "boolean") {
            autoFillBars = !!snap.autoFill;
            broadcast({ type: "auto_fill", enabled: autoFillBars });
          }
          if (transport.running) {
            syncStateToTransport();
          } else {
            stopTick();
          }
          broadcastState();
          renderAndPush();
        }
      } else if (state.loadSnapshot({})) {
        broadcastParameterConfig(null, { reset: true });
        broadcastState();
        renderAndPush();
      }
      break;
    case "new_set":
      resetParameterPlayback();
      state.resetSet({
        defaultColor: data.defaultColor,
        keepDeviceNames: !!data.keepDeviceNames,
        keepMidi: !!data.keepMidi
      });
      broadcastParameterConfig(null, { reset: true });
      if (transport.running) {
        syncStateToTransport();
      } else {
        state.syncPlayheads(0);
      }
      broadcastState();
      renderAndPush();
      break;
    case "clear_leds":
      frontFrame = new Array(GRID_SIZE).fill(0);
      backFrame = frontFrame.slice();
      dirtyFrame = false;
      forceNextSend = true;
      resetLedBuffers();
      serial.clearAll();
      break;
    default:
      ws.send(JSON.stringify({ type: "log", message: `unhandled ${data.type}` }));
  }
}

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  wss.clients.forEach((client) => {
    if (client.readyState === client.OPEN) {
      client.send(msg);
    }
  });
}

function broadcastGridStatus(connected = gridConnected, devices = lastGridDevices) {
  broadcast({ type: "grid_status", connected, devices: devices || [], ...gridLayoutStatus() });
}

function maybeBroadcastPage() {
  if (state.currentPage !== lastBroadcastPage) {
    lastBroadcastPage = state.currentPage;
    broadcast({ type: "page_change", page: state.currentPage, octaveOverlays: state.octaveOverlaySnapshot({ uiMode: fullScaleMode }) });
  }
}

function guessContentType(p) {
  if (p.endsWith(".html")) return "text/html";
  if (p.endsWith(".js")) return "application/javascript";
  if (p.endsWith(".css")) return "text/css";
  if (p.endsWith(".json")) return "application/json";
  if (p.endsWith(".svg")) return "image/svg+xml";
  return "text/plain";
}

function renderAndPush(force = false) {
  broadcastParameterConfig();
  if (ledPaused) return;
  manageLedAnimation();
  maybeBroadcastPage();
  const ignorePatternControl = !monomeControlsEnabled() && !state.patternControlMode;
  const frame = state.renderMonomeFrame(Date.now(), { uiMode: fullScaleMode, ignorePatternControl, includeMicroHint: false });
  const forceRefresh = state.consumeForceRefresh?.() || false;
  enqueueLedFrame(frame, force || forceRefresh);
}

function buildMusicalEvents({ tick, midiEvents, noteDelays }) {
  if (!Array.isArray(midiEvents) || !midiEvents.length) return [];
  const out = [];
  midiEvents.forEach((evt) => {
    if (!evt) return;
    const occurrenceId = eventOccurrenceId(evt.page, evt.triggerTick ?? tick);
    if (evt.type === "midi_note") {
      const baseTick = Number.isFinite(evt.tick) ? evt.tick : tick;
      const delayMs = Math.max(0, Number(evt.delayMs) || 0) + (noteDelays.get(occurrenceId) ?? 0);
      const durMs = Math.max(0, Number(evt.durMs) || 0);
      out.push({
        type: "note_on",
        occurrenceId,
        noteId: out.length,
        triggerTick: evt.triggerTick,
        tick: baseTick,
        offsetMs: delayMs,
        page: evt.page,
        channel: evt.chan,
        note: evt.pitch,
        velocity: evt.vel,
        accent: !!evt.accent,
        td3Slide: !!evt.td3Slide
      });
      out.push({
        type: "note_off",
        occurrenceId,
        noteId: out.length - 1,
        tick: baseTick,
        offsetMs: delayMs + durMs,
        page: evt.page,
        channel: evt.chan,
        note: evt.pitch,
        velocity: 0
      });
    } else if (evt.type === "midi_cc") {
      const baseTick = Number.isFinite(evt.tick) ? evt.tick : tick;
      out.push({
        type: "cc",
        occurrenceId,
        tick: baseTick,
        offsetMs: Math.max(0, Number(evt.delayMs) || 0),
        page: evt.page,
        channel: evt.chan,
        cc: evt.cc,
        value: evt.value
      });
    }
  });
  return out;
}

function eventOccurrenceId(page, baseTick) {
  return `${playbackGeneration}/${page}/${baseTick}`;
}

function broadcastEvents(events, clock, changedTracks, exclude = null) {
  if (!events.length && !changedTracks.length) return;
  const message = JSON.stringify({ type: "events", events, clock, changedTracks, generation: playbackGeneration });
  eventListeners.forEach((client) => {
    if (client !== exclude && client.readyState === client.OPEN) {
      client.send(message);
    }
  });
}

function prepareMusicalStep(tick, { atMs, intervalMs }) {
  const now = performance.timeOrigin + performance.now();
  const pulseMs = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : lastExternalTickIntervalMs;
  const externalStepMs = transport.mode === "EXTERNAL_MIDI"
    ? (pulseMs || 60000 / (state.tempo * PPQN_EXT)) * TICKS_PER_STEP_EXT
    : null;
  const bpm = transport.mode === "LINK" && pulseMs ? 60000 / (pulseMs * PPQN_EXT) : state.tempo;
  const duration = externalStepMs ?? 15000 / bpm;
  state.deferStepPresentation = true;
  let step;
  try {
    step = state.tick(followEnabled, externalStepMs, tick, { bpm });
  } finally {
    state.deferStepPresentation = false;
  }
  const { midiEvents, parameterContextChanged, changedTracks, patternSwitches, barChanges, barPlayheadChanges } = step;
  const parameterVisits = nativeParameterSteps.enabled ? step.parameterVisits : [];
  if (parameterContextChanged) broadcastParameterConfig();
  const clock = {
    tick: extToIntTick(tick),
    atMs: Number.isFinite(atMs) && Math.abs(atMs - now) < 250 ? atMs : now,
    tickMs: (pulseMs || duration / TICKS_PER_STEP_EXT) / INT_MULT
  };
  for (const visit of parameterVisits) {
    visit.occurrenceId = eventOccurrenceId(visit.page, visit.baseTick);
    if (visit.pairedPage != null) visit.pairedOccurrenceId = eventOccurrenceId(visit.pairedPage, visit.baseTick);
  }
  const nativeNoteVisits = [];
  const noteDelays = new Map();
  const preparedAt = performance.now();
  if (nordG2Permission || abletonPlayback.version) {
    for (const visit of parameterVisits) {
      const track = nativeParameterSteps.tracks[visit.page];
      if (!track) continue;
      const at = clock.atMs - performance.timeOrigin + (visit.tick - clock.tick) * clock.tickMs + (visit.offsetMs || 0);
      const withNote = state.midi[visit.page]?.outId &&
        midiEvents.some((event) => event.type === "midi_note" && event.page === visit.page && event.triggerTick === visit.baseTick);
      const nativeVisitId = withNote ? ++nextNativeVisitId : undefined;
      const adapter = track.device.adapter;
      const lead = !withNote ? 0 : adapter === "live" ? liveLockLeadMs() : nativeLockLead.g2;
      const dispatchAt = at - lead;
      // The first pulse can arrive with no lookahead. Delay only an explicitly
      // locked note by the part of the lead we could not prepare.
      const needsStartupLead = (adapter === "live" ? abletonPlayback.version : nordG2Permission) &&
        nativeParameterClock === null && lead > 0 && dispatchAt < preparedAt && track.lanes.some((lane, index) => {
          const value = track.steps[visit.pattern]?.[index]?.[visit.step]?.lock;
          return lane && value != null && value !== lane.baseline?.value && nativeParameterSteps.status(visit.page, index).valid;
        });
      const startupDelay = needsStartupLead ? preparedAt - dispatchAt : 0;
      if (startupDelay) noteDelays.set(visit.occurrenceId, startupDelay);
      nativeParameterVisits.push({ ...visit, at: at + startupDelay, dispatchAt, nativeVisitId });
      traceLock("native-queued", { occurrenceId: visit.occurrenceId, adapter: track.device.adapter,
        targetAtMs: at + startupDelay + performance.timeOrigin, dispatchAtMs: dispatchAt + performance.timeOrigin,
        depth: nativeParameterVisits.length });
      if (nativeVisitId != null) nativeNoteVisits.push({ ...visit, nativeVisitId, offsetMs: (visit.offsetMs || 0) + startupDelay });
    }
    armNativeParameterTimer();
  }
  const events = buildMusicalEvents({ tick: clock.tick, midiEvents, noteDelays });
  const midiParameterVisits = parameterVisits.filter((visit) => !["g2", "live"].includes(state.parameterTrack(visit.page).parameterDevice.adapter))
    .concat(nativeNoteVisits);
  if (lockTraceClients.size) {
    for (const event of [...parameterVisits, ...events]) {
      traceLock("resolved", { occurrenceId: event.occurrenceId, pairedOccurrenceId: event.pairedOccurrenceId,
        kind: event.type, page: event.page, note: event.note,
        targetAtMs: clock.atMs + (event.tick - clock.tick) * clock.tickMs + (event.offsetMs || 0) });
    }
  }
  if (midiParameterVisits.length && parameterOutputOwner && parameterOutputOwner.readyState === parameterOutputOwner.OPEN) {
    parameterOutputOwner.send(JSON.stringify({ type: "events", events: [...midiParameterVisits, ...events], clock,
      changedTracks, generation: playbackGeneration }));
    broadcastEvents(events, clock, changedTracks, parameterOutputOwner);
  } else {
    broadcastEvents(events, clock, changedTracks);
  }
  return { tick, clock, duration, midiEvents, patternSwitches, barChanges, barPlayheadChanges };
}

function presentMusicalStep({ tick, clock, duration, midiEvents, patternSwitches, barChanges, barPlayheadChanges }) {
  lastPresentedClock = clock;
  state.animationClock = { beat: tick / PPQN_EXT, atMs: clock.atMs, beatMs: duration * 4 };
  const now = performance.now();
  for (const event of midiEvents) {
    if (event.type === "midi_note") state.presentMidiNote(event);
  }
  if (nordG2Permission || abletonPlayback.version) {
    const clientTime = clock.atMs - performance.timeOrigin;
    const at = Number.isFinite(clientTime) && Math.abs(clientTime - now) < 100 ? clientTime : now;
    nativeParameterClock = { tick: clock.tick, at, duration };
    runNativeParameterSteps();
  }
  if (!slideAnimTimer) manageLedAnimation();
  const ignorePatternControl = !monomeControlsEnabled() && !state.patternControlMode;
  const frame = state.renderMonomeFrame(Date.now(), { uiMode: fullScaleMode, ignorePatternControl, includeMicroHint: false });
  enqueueLedFrame(frame);
  const flash = gridConnected && tick % PPQN_EXT === 0;
  if (flash) parameterFlickering = true;
  // The next lookahead can begin before the periodic LED timer sees this pulse.
  frameTick({ presentPatternBeat: true });
  if (flash) {
    clearTimeout(parameterFlickerTimer);
    parameterFlickerTimer = setTimeout(() => {
      parameterFlickering = false;
      dirtyFrame = true;
      frameTick();
    }, PARAMETER_FLICKER_MS);
    parameterFlickerTimer.unref();
  }
  if (patternSwitches?.length) {
    patternSwitches.forEach((sw) => broadcastPatternStatus(sw.page));
  }
  if (barChanges?.length) {
    barChanges.forEach((bc) => broadcastBarView(bc.page, bc.pattern, bc.bar));
  }
  if (barPlayheadChanges?.length) {
    barPlayheadChanges.forEach((bc) => broadcastBarPlayhead(bc.page, bc.pattern, bc.bar));
  }
}

function setTransportRunning(running) {
  if (transport.running === running) return;
  transport.running = running;
  onTransportChange?.(running);
}

function updateLinkStatus() {
  if (clockSource !== "link") return;
  transport.bpm = link.tempo;
  state.animationTempo = link.tempo;
  broadcastClockStatus();
}

function followLinkTransport(playing) {
  if (clockSource !== "link" || !linkStartStopSync || playing !== link.playing ||
      playing === transport.running) return;
  if (playing) startLinkTransport();
  else stopTick();
}

function nextTransportStep() {
  return lastReceivedTick == null
    ? Math.ceil(transport.tick / TICKS_PER_STEP_EXT) * TICKS_PER_STEP_EXT
    : (Math.floor(lastReceivedTick / TICKS_PER_STEP_EXT) + 1) * TICKS_PER_STEP_EXT;
}

function setAbletonLink(enabled, ws, nextStep) {
  if (enabled === (clockSource === "link")) {
    broadcastClockStatus(ws);
    return;
  }
  if (enabled) {
    const driver = clockDriver;
    const handoff = clockSource === "internal" && transport.running && driver;
    try {
      if (!link) {
        const { Link } = require("aalink");
        link = new Link(state.tempo);
        link.quantum = LINK_QUANTUM;
        link.on("tempo", updateLinkStatus);
        link.on("peers", updateLinkStatus);
        link.on("playing", followLinkTransport);
      } else {
        link.tempo = state.tempo;
      }
      if (handoff) {
        const tick = nextTransportStep();
        const now = performance.timeOrigin + performance.now();
        const intervalMs = 60000 / (state.tempo * PPQN_EXT);
        const rendererAtMs = ws === driver && nextStep?.tick === tick &&
          Math.abs(nextStep.atMs - now) <= 15000 / state.tempo ? nextStep.atMs : null;
        const atMs = preparedStep?.clock.atMs ?? rendererAtMs ?? (lastPresentedClock
          ? lastPresentedClock.atMs + intervalMs * TICKS_PER_STEP_EXT : now + STEP_LOOKAHEAD_MS);
        const beat = tick / PPQN_EXT;
        // Seed the disabled peer from the running clock before joining any session.
        link.forceBeat(linkBeatAtTime({ beat, atMs, bpm: state.tempo }, now));
        linkNextStep = { tick, beat };
      }
      link.startStopSyncEnabled = linkStartStopSync;
      link.enabled = true;
    } catch (error) {
      linkNextStep = null;
      console.warn("Ableton Link unavailable:", error.message);
      ws.send(JSON.stringify({ type: "ableton_link_error", message: "Ableton Link is unavailable in this build." }));
      broadcastClockStatus(ws);
      return;
    }
    setClockSource("link", linkStartStopSync ? null : driver, handoff);
    if (handoff) startLinkTimer();
  } else {
    const driver = clockDriver ?? ws;
    const handoff = transport.running && driver && lastPresentedClock;
    const sample = handoff && sampleLinkClock(link);
    const tick = nextTransportStep();
    const intervalMs = 60000 / (Math.max(20, Math.min(300, link.tempo)) * PPQN_EXT);
    const atMs = preparedStep?.clock.atMs ?? (sample && linkNextStep
      ? linkTimeAtBeat(sample, linkNextStep.beat)
      : lastPresentedClock?.atMs + intervalMs * TICKS_PER_STEP_EXT);
    const prepared = Boolean(preparedStep);
    state.setTempo(link.tempo);
    link.startStopSyncEnabled = false;
    link.enabled = false;
    link.playing = false;
    clearLinkTransport();
    setClockSource("internal", driver, handoff);
    broadcastTempo();
    if (handoff) {
      driver.send(JSON.stringify({ type: "clock_handoff", tick, atMs, intervalMs, prepared }));
    }
  }
}

function startLinkTransport(ws) {
  clockDriver = linkStartStopSync ? null : ws;
  startTick({ initiator: ws });
  startLinkTimer();
}

function startLinkTimer() {
  linkTimer = setInterval(pumpLinkTransport, LINK_POLL_MS);
  linkTimer.unref();
}

function pumpLinkTransport() {
  if (preparedStep) {
    if (performance.timeOrigin + performance.now() < preparedStep.clock.atMs) return;
    const step = preparedStep;
    preparedStep = null;
    lastReceivedTick = transport.tick = linkNextStep.tick;
    linkLaunchAtMs = null;
    linkNextStep.tick += TICKS_PER_STEP_EXT;
    linkNextStep.beat += LINK_STEP_BEATS;
    presentMusicalStep(step);
    broadcastClockStatus();
    return;
  }

  const sample = sampleLinkClock(link);
  if (!sample) return;
  const leadMs = stepLookaheadForLockLeadMs(Math.max(nordG2Permission ? nativeLockLead.g2 : 0, liveLockLeadMs()));
  const phaseShift = linkPreviousSample &&
    Math.abs(linkTimeAtBeat(linkPreviousSample, sample.beat) - sample.atMs) > 60000 / sample.bpm * LINK_STEP_BEATS;
  linkPreviousSample = sample;
  if (!linkNextStep || phaseShift) {
    const tick = linkNextStep?.tick ?? 0;
    const quantum = tick === 0 ? LINK_QUANTUM : LINK_STEP_BEATS;
    linkNextStep = { tick, beat: nextLinkBoundary(sample, quantum, leadMs) };
  }

  let atMs = linkTimeAtBeat(sample, linkNextStep.beat);
  const intervalMs = 60000 / (sample.bpm * PPQN_EXT);
  // Recover from a missed deadline without emitting a burst of overdue steps.
  if (atMs <= sample.atMs) {
    const quantum = linkNextStep.tick === 0 ? LINK_QUANTUM : LINK_STEP_BEATS;
    linkNextStep.beat = nextLinkBoundary(sample, quantum, leadMs);
    atMs = linkTimeAtBeat(sample, linkNextStep.beat);
  }
  if (!lastPresentedClock && (linkLaunchAtMs == null || Math.abs(linkLaunchAtMs - atMs) > 12)) {
    linkLaunchAtMs = atMs;
    broadcastClockStatus();
  }
  if (atMs - sample.atMs <= leadMs) {
    preparedStep = prepareMusicalStep(linkNextStep.tick, { atMs, intervalMs });
  }
}

function setClockSource(source, owner = null, preserveTransport = false) {
  if (source === "external") externalClockOwner ??= owner;
  else {
    externalClockOwner = null;
    externalBpm = null;
  }
  if (clockSource === source) {
    broadcastClockStatus();
    return;
  }
  clockSource = source;
  state.animationTempo = source === "link" ? link.tempo : source === "external" ? externalBpm : null;
  transport.mode = source === "link" ? "LINK" : source === "external" ? "EXTERNAL_MIDI" : "INTERNAL";
  transport.bpm = source === "link" ? link.tempo : state.tempo;
  if (preserveTransport && transport.running) {
    clockDriver = owner;
    lastExternalTickIntervalMs = null;
    broadcastClockStatus();
  } else {
    stopTick();
  }
  broadcastClockSource();
  broadcastClockOutDevice();
}

function advancePlaybackGeneration(initiator) {
  playbackGeneration++;
  const message = JSON.stringify({ type: "flush_events", generation: playbackGeneration });
  wss.clients.forEach((client) => {
    if (client !== initiator && client.readyState === client.OPEN) client.send(message);
  });
  traceLock("generation-reset", { generation: playbackGeneration });
}

function startTick({ tick = 0, initiator } = {}) {
  preparedStep = null;
  lastPresentedClock = null;
  state.animationClock = null;
  advancePlaybackGeneration(initiator);
  resetParameterPlayback();
  setTransportRunning(true);
  transport.tick = Math.max(0, Math.floor(tick || 0));
  lastExternalTickIntervalMs = null;
  lastReceivedTick = null;
  const stepIndex = Math.ceil(transport.tick / TICKS_PER_STEP_EXT);
  state.resetTickCounters();
  state.tickCount = stepIndex % 1024;
  for (let p = 1; p <= 8; p++) {
    if (!state.pages[p]) continue;
    state.pageTicks[p] = stepIndex;
    state.pageTickPos[p] = stepIndex - 1;
  }
  state.syncPlayheads(stepIndex);
  renderAndPush(); // show playhead at step 0 before ticking
  broadcastClockStatus();
}

function syncStateToTransport() {
  preparedStep = null;
  advancePlaybackGeneration();
  resetParameterPlayback();
  const baseStepIndex = Math.max(0, Math.floor((transport.tick || 0) / TICKS_PER_STEP_EXT));
  const nextStepIndex = clockSource === "link" && !lastPresentedClock ? 0 : baseStepIndex + 1;
  state.resetTickCounters();
  state.tickCount = nextStepIndex % 1024;
  state.playheads[0] = baseStepIndex % LAUNCHER_PARAMETER_LENGTH;
  for (let p = 1; p <= 8; p++) {
    const page = state.pages[p];
    if (!page) continue;
    const pat = page.patterns?.[page.active_pattern];
    if (!pat) continue;
    const len = Math.max(1, pat.length_steps || 16);
    const scaleFactor = Math.max(1, Math.round(pat.time_scale || 1));
    const prevStepPos = Math.floor(baseStepIndex / scaleFactor) % len;
    state.pageTicks[p] = nextStepIndex;
    state.pageTickPos[p] = prevStepPos;
    state.playheads[p] = prevStepPos;
  }
  broadcastClockStatus();
}

function clearLinkTransport() {
  clearInterval(linkTimer);
  linkTimer = null;
  linkNextStep = null;
  linkPreviousSample = null;
  linkLaunchAtMs = null;
}

function stopTick(initiator) {
  clearTimeout(parameterFlickerTimer);
  const wasFlickering = parameterFlickering;
  parameterFlickering = false;
  state.animationClock = null;
  clearLinkTransport();
  lastPresentedClock = null;
  preparedStep = null;
  clockDriver = null;
  advancePlaybackGeneration(initiator);
  resetParameterPlayback();
  setTransportRunning(false);
  transport.tick = 0;
  lastExternalTickIntervalMs = null;
  lastReceivedTick = null;
  state.resetTickCounters();
  state.syncPlayheads(0);
  renderAndPush(); // show playhead reset
  if (wasFlickering) frameTick();
  broadcastClockStatus();
}

function continueTick({ tick = null, initiator } = {}) {
  if (Number.isFinite(tick)) {
    startTick({ tick, initiator });
    return;
  }
  setTransportRunning(true);
  broadcastClockStatus();
}

function broadcastClockStatus(ws = null) {
  const status = {
    running: transport.running,
    mode: transport.mode,
    clockSource,
    clockInput: clockInputId,
    linkStartStopSync,
    tick: transport.tick,
    bpm: transport.bpm,
    clock: lastPresentedClock,
    generation: playbackGeneration
  };
  if (clockSource === "link") {
    status.link = {
      peers: link.numPeers,
      waiting: transport.running && !lastPresentedClock,
      launchAtMs: linkLaunchAtMs,
      clock: lastPresentedClock
    };
  }
  const message = { type: "clock_status", data: status };
  if (ws) ws.send(JSON.stringify(message));
  else broadcast(message);
}

function broadcastClockOut() {
  broadcast({ type: "clock_out", enabled: clockOutEnabled });
}

function broadcastClockOutDevice() {
  broadcast({ type: "clock_out_device", id: clockOutDevice });
}

function broadcastTempo() {
  broadcast({ type: "tempo", bpm: state.tempo });
}

function broadcastPatternStatus(page) {
  const p = state.pages[page];
  if (!p) return;
  broadcast({
    type: "pattern_status",
    page,
    active: p.active_pattern,
    pending: p.pending_pattern || null,
    octaveOverlays: state.octaveOverlaySnapshot({ uiMode: fullScaleMode })
  });
}

function broadcastPatternLength(page, pattern, opts = {}) {
  const p = state.pages[page];
  const pat = p?.patterns?.[pattern];
  if (!pat) return;
  broadcast({ type: "pattern_length", page, pattern, length: pat.length_steps || 16, silent: !!opts.silent });
}

function broadcastPatternTimeScale(page, pattern) {
  const p = state.pages[page];
  const pat = p?.patterns?.[pattern];
  if (!pat) return;
  broadcast({ type: "pattern_time_scale", page, pattern, scale: pat.time_scale || 1 });
}

function broadcastBarView(page, pattern, bar) {
  const p = state.pages[page];
  const pat = p?.patterns?.[pattern];
  if (!pat) return;
  const barVal = typeof bar === "number" ? bar : (pat.barView || 0);
  broadcast({
    type: "bar_view",
    page,
    pattern,
    bar: barVal,
    octaveOverlays: state.octaveOverlaySnapshot({ uiMode: fullScaleMode })
  });
}

function broadcastBarPlayhead(page, pattern, bar) {
  if (page < 1 || page > 8) return;
  broadcast({ type: "bar_playhead", page, pattern, bar });
}

// DO NOT CHANGE LOGIC: monome LED frame generation + serialosc output pipeline.
function manageLedAnimation(forceStop = false) {
  const shouldRun = !forceStop && (state.hasSlidePairs() || state.hasWaveChains() || state.hasOctaveShifts());
  if (shouldRun) {
    if (slideAnimTimer) return;
    slideAnimTimer = setInterval(() => {
      if (!(state.hasSlidePairs() || state.hasWaveChains() || state.hasOctaveShifts())) {
        manageLedAnimation(true);
        return;
      }
      const ignorePatternControl = !monomeControlsEnabled() && !state.patternControlMode;
      const frame = state.renderMonomeFrame(Date.now(), { uiMode: fullScaleMode, ignorePatternControl: fullScaleMode && ignorePatternControl });
      enqueueLedFrame(frame);
    }, SLIDE_ANIM_INTERVAL);
  } else if (slideAnimTimer) {
    clearInterval(slideAnimTimer);
    slideAnimTimer = null;
  }
}

function enqueueLedFrame(frame, force = false) {
  if (ledPaused || !frame) return;
  const octaveEvents = state.consumeOctaveOverlays ? state.consumeOctaveOverlays() : [];
  if (octaveEvents.length) {
    octaveEvents.forEach((ev) => broadcast({ type: "octave_overlay", ...ev }));
  }
  const microEvents = state.consumeMicroOverlays ? state.consumeMicroOverlays() : [];
  if (microEvents.length) {
    microEvents.forEach((ev) => broadcast({ type: "micro_overlay", ...ev }));
  }
  if (force) {
    forceNextSend = true;
    resetLedBuffers();
  }
  backFrame = cloneGridFrame(frame);
  dirtyFrame = true;
}

function getLedUIFrame() {
  return fullScaleMode
    ? state.renderUIFrame(Date.now(), { includeOctaveHint: false, includeMicroHint: false, ignorePatternHoldDim: true })
    : state.renderLED(Date.now(), { includeOctaveHint: false, includeMicroHint: false, ignorePatternHoldDim: true });
}

function pushNiSurface() {
  if (!niSurfaces.size) return;
  const frame = state.patternControlMode ? state.renderPatternControlLED() : applyHardwareChainPreview(getLedUIFrame());
  applyGridPlayhead(frame, getGridPlayhead());
  if (niGridFrame && (niGridFrame.launcher !== state.patternControlMode || !isCurrentChainView(niGridFrame.view))) {
    niGridFrame = null;
  }
  const [, ui] = getNiUiClient();
  const payload = JSON.stringify({ type: "ni_surface", ...niSurfaceSnapshot(state, frame, clockSource, {
    uiMode: fullScaleMode, midiOutputs: ui?.midiOutputs,
    tempo: clockSource === "link" ? Math.round(transport.bpm * 10) / 10 : state.tempo
  }), gridImage: niGridFrame?.image });
  for (const [ws, previous] of niSurfaces) {
    if (previous === payload || ws.readyState !== ws.OPEN || ws.bufferedAmount > 16384) continue;
    ws.send(payload);
    niSurfaces.set(ws, payload);
  }
}

function noteChainView() {
  const page = state.currentPage;
  return {
    page,
    pattern: state.pages[page]?.active_pattern,
    bar: state.getPattern()?.barView || 0,
    offset: state.getNoteViewOffset(page),
    uiMode: fullScaleMode
  };
}

function isCurrentChainView(view) {
  return Object.entries(noteChainView()).every(([key, value]) => view?.[key] === value);
}

function takeGridNotePress(ws, x, y, view) {
  const press = gridNotePresses.get(ws);
  gridNotePresses.delete(ws);
  if (!press || press.x !== x || press.y !== y || press.pattern !== state.getPattern()
      || !isCurrentChainView(view) || !isCurrentChainView(press.view)
      || state.patternControlMode || state.microtiming.active || state.isIsomorphicMode()) return null;
  return press;
}

function tapGridNote(x, y, opts) {
  for (const s of [1, 0]) {
    const event = state.handleGridKey(x, y, s, opts);
    dispatchGridEvents(Array.isArray(event) ? event : [event]);
  }
}

function paintGridNoteSteps(steps, press, opts) {
  if (!Array.isArray(steps)) return false;
  const visited = new Set([press.y * 16 + press.x]);
  let painted = false;
  for (const step of steps.slice(0, 128)) {
    const { x, y } = step || {};
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= 16
        || press.view.bar * 16 + x >= press.pattern.length_steps || !state.getRowInfo(y, opts).stepRow) continue;
    const key = y * 16 + x;
    if (visited.has(key)) continue;
    visited.add(key);
    tapGridNote(x, y, opts);
    painted = true;
  }
  return painted;
}

function clearHardwareChainPreview(ws) {
  if (hardwareChainPreview?.owner !== ws) return false;
  hardwareChainPreview = null;
  return true;
}

function applyHardwareChainPreview(frame) {
  if (!hardwareChainPreview) return frame;
  const { view, pattern, range: { startX, fromX, endX, y } } = hardwareChainPreview;
  if (pattern !== state.getPattern() || state.patternHeld || state.patternControlHeld || !isCurrentChainView(view)
      || !state.canShortenNoteChain(startX, fromX, endX, y, { uiMode: fullScaleMode })) {
    hardwareChainPreview = null;
    return frame;
  }
  const preview = frame.slice();
  for (let x = endX + 1; x <= fromX; x++) preview[y * 16 + x] = 0;
  return preview;
}

function broadcastNoteChainCreated({ startX, endX, degree, octave }) {
  const y = state.rowForNote(degree, octave, { uiMode: fullScaleMode });
  if (y == null) return;
  broadcast({ type: "note_chain_created", view: noteChainView(), startX, endX, y, beatMs: state.animationBeatDurationMs() });
}

function getNoteChainFrame() {
  const opts = { uiMode: fullScaleMode };
  const view = noteChainView();
  return {
    ...view,
    spans: state.noteChainSpans(opts),
    activeCells: state.noteViewActiveCells(opts),
    activeTrigs: transport.running ? state.activeTrigSteps(view.page, view.pattern, view.bar) : []
  };
}

function getGridPlayhead() {
  const page = state.pages[state.currentPage];
  const pattern = state.getPattern();
  if (!transport.running || page?.sequencerStopped || !pattern || state.patternControlMode) return null;
  return Math.max(0, Math.floor(state.playheads[state.currentPage] ?? 0)) % Math.max(1, pattern.length_steps);
}

function applyGridPlayhead(frame, playhead) {
  const level = state.ledLevels.playhead;
  if (playhead == null || !level || Math.floor(playhead / 16) !== (state.getPattern()?.barView || 0)) return;
  const page = state.pages[state.currentPage];
  const rows = fullScaleMode && page.sequencerType !== "cc" ? 8 : 7;
  const column = playhead % 16;
  const isomorphic = state.isIsomorphicMode();
  for (let y = 0; y < rows; y++) {
    const index = y * 16 + column;
    frame[index] = isomorphic ? Math.max(frame[index], Math.round(level * 0.25)) : level;
  }
}

function getLauncherPlayhead() {
  return transport.running && state.patternControlMode ? state.gridPlayhead().column : null;
}

function broadcastLedUIFrame(ws, noteChains = getNoteChainFrame(), gridPlayhead = getGridPlayhead(),
  launcherPlayhead = getLauncherPlayhead()) {
  const inPatternControl = state.patternControlMode || state.patternControlHeld || state.patternHeld;
  const message = {
    type: "led_frame",
    patternControlMode: state.patternControlMode,
    frame: getLedUIFrame(),
    noteChains,
    gridPlayhead,
    launcherPlayhead,
    octaveOverlays: inPatternControl ? Array.from({ length: 9 }, () => []) : state.octaveOverlaySnapshot({ uiMode: fullScaleMode }),
    deviceHasData: state.pages.map((p, idx) => (idx === 0 ? null : state.deviceHasData(idx))),
    deviceStopped: state.pages.map((p, idx) => (idx === 0 ? null : !!p?.sequencerStopped))
  };
  if (ws) ws.send(JSON.stringify(message));
  else broadcast(message);
}

function pushTrackActivity() {
  clearTimeout(trackActivityTimer);
  const now = Date.now();
  const { mask, nextAt } = state.trackActivity(now);
  if (lastTrackActivityMask !== mask) {
    lastTrackActivityMask = mask;
    broadcast({ type: "track_activity", mask });
  }
  if (Number.isFinite(nextAt)) {
    trackActivityTimer = setTimeout(pushTrackActivity, Math.ceil(nextAt - now));
    trackActivityTimer.unref();
  }
}

function frameTick({ presentPatternBeat = false } = {}) {
  if (ledPaused) return;
  if (!dirtyFrame || !backFrame) return;
  const page = state.currentPage;
  const pitches = state.noteViewPitches(page);
  const pitchKey = `${page}:${pitches.join(",")}`;
  if (pitchKey !== lastNoteViewPitches) {
    lastNoteViewPitches = pitchKey;
    broadcast({ type: "note_view_pitches", page, pitches });
  }
  const noteChains = getNoteChainFrame();
  const chainViewKey = JSON.stringify(noteChains);
  const noteChainsChanged = chainViewKey !== lastNoteChainView;
  lastNoteChainView = chainViewKey;
  const gridPlayhead = getGridPlayhead();
  const launcherPlayhead = getLauncherPlayhead();
  const gridPlayheadChanged = gridPlayhead !== lastGridPlayhead || launcherPlayhead !== lastLauncherPlayhead;
  lastGridPlayhead = gridPlayhead;
  lastLauncherPlayhead = launcherPlayhead;
  const displayFrame = applyHardwareChainPreview(backFrame.slice());
  applyGridPlayhead(displayFrame, gridPlayhead);
  if (gridConnected && parameterFlickering) state.flickerParameterLocks(displayFrame, noteChains.activeCells);
  if (framesEqual(displayFrame, frontFrame) && !forceNextSend) {
    dirtyFrame = false;
    if (noteChainsChanged || gridPlayheadChanged) broadcastLedUIFrame(null, noteChains, gridPlayhead, launcherPlayhead);
    if (presentPatternBeat) pushPatternControllerFrames();
    return;
  }
  dirtyFrame = false;
  const changes = countFrameChanges(displayFrame, frontFrame);
  const useDiff = changes > 0 && changes <= SMALL_DIFF_THRESHOLD;
  if (useDiff) {
    serial.sendLEDDiff(displayFrame);
  } else {
    serial.sendLEDFrame(displayFrame);
  }
  frontFrame = displayFrame.slice();
  forceNextSend = false;
  broadcastLedUIFrame(null, noteChains, gridPlayhead, launcherPlayhead);
  pushPatternControllerFrames();
}

function pushPatternControllerFrames() {
  const patternDevices = patternControllerDevices();
  if (patternDevices.length) {
    const patternFrame = state.renderPatternControlLED();
    const binaryFrame = state.renderPatternControlBinaryLED();
    patternDevices.forEach((dev) => {
      const cols = dev.cols || 8;
      const rows = dev.rows || 8;
      const useBinary = dev.supportsLevels === false;
      const baseFrame = useBinary ? binaryFrame : patternFrame;
      const sliced = cropFrame(baseFrame, cols, rows, 16);
      if (sliced) {
        serial.sendLEDDiff(sliced, { deviceId: dev.id });
      }
    });
  }
}

function publishPendingFrame() {
  // Edits and animations can enqueue frames during lookahead. Publish them at the pulse with the playhead.
  if (!preparedStep || performance.timeOrigin + performance.now() > preparedStep.clock.atMs + STEP_LOOKAHEAD_MS) frameTick();
}
setInterval(pushNiSurface, 33).unref();

function pauseLEDOutput(flag = true) {
  ledPaused = !!flag;
  if (ledPaused) {
    dirtyFrame = false;
    forceNextSend = true;
    frontFrame = new Array(GRID_SIZE).fill(0);
    backFrame = frontFrame.slice();
    resetLedBuffers();
    manageLedAnimation(true);
    serial.clearAll();
  } else {
    forceNextSend = true;
  }
}

function broadcastClockSource() {
  broadcast({ type: "clock_source", source: clockSource });
}

function broadcastClockInputs() {
  const inputs = midiInputsList();
  broadcast({ type: "clock_inputs", inputs, selected: clockInputId });
}


function midiInputsList() {
  // TODO: expose real MIDI input names; placeholder empty
  return [];
}

export function startServer(port = PORT, options = {}) {
  onTransportChange = options.onTransportChange;
  liveBridgePort = options.liveBridgePort;
  onLockTrace = options.onLockTrace;
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, options.host, () => {
      server.off("error", reject);
      if (!options.quiet) console.log(`sgrid web listening on http://localhost:${server.address().port}`);
      const frame = setInterval(publishPendingFrame, FRAME_INTERVAL_MS);
      const poll = setInterval(watchNordG2Slots, 15);
      poll.unref();
      const sample = setInterval(runNativeParameterSteps, 5);
      sample.unref();
      const pollLive = setInterval(() => {
        if (liveBrowsers.size) void pollLivePlayback();
      }, 300);
      pollLive.unref();
      server.once("close", () => {
        onLockTrace = undefined;
        clearInterval(frame);
        manageLedAnimation(true);
        clearInterval(poll);
        clearInterval(sample);
        clearInterval(pollLive);
        if (clockSource === "link") {
          clearInterval(linkTimer);
          link.startStopSyncEnabled = false;
          link.enabled = false;
        }
        abletonPlayback.disconnect();
        void disconnectNordG2();
      });
      if (options.serialosc !== false) serial.start();
      resolve(server);
    });
  });
}

export { serial, state };
export { pauseLEDOutput };

// If run directly (npm start), start the server. When imported (Electron), caller controls start/port.
import { pathToFileURL } from "node:url";
if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  startServer();
}
// studio grid server entrypoint: serves static files, hosts WebSocket API, drives clock/tick loop, and bridges to serialosc.
