import { LIVE_SEND_GROUP, MaxForLiveBridge } from "./max-for-live.js";
import { liveValueFromLock } from "../public/parameter-target.js";

const ECHO_MS = 500;
const HEALTH_INTERVAL_MS = 2000;
const normalizedValue = (entry) => 127 * (entry.baseline - entry.min) / (entry.max - entry.min);
const fingerprint = (lane) => JSON.stringify([lane.id, lane.liveTrack, lane.native]);
const sameValue = (a, b) => Number.isFinite(a) && Number.isFinite(b) &&
  Math.abs(a - b) <= Math.max(0.000001, Math.abs(b) * 0.000001);

function matchesWrite(entry, observed, sent) {
  if (sameValue(observed, sent)) return true;
  // Some Live parameters truncate fractional writes to whole units even without is_quantized.
  return entry.max - entry.min > 1 && Number.isInteger(entry.min) && Number.isInteger(entry.max) &&
    observed === Math.trunc(Math.fround(sent));
}

export class AbletonPlayback {
  constructor({ changed, catalogChanged = () => {}, status, trace = () => {}, now = () => performance.now(), open = (options) => new MaxForLiveBridge(options) }) {
    this.changed = changed;
    this.catalogChanged = catalogChanged;
    this.status = status;
    this.trace = trace;
    this.now = now;
    this.open = open;
    this.entries = new Map();
    this.problems = new Map();
    this.generation = 0;
    this.observation = 0;
    this.epoch = 0;
    this.lastHealthAt = -Infinity;
    this.layoutDirty = false;
  }

  disconnect(error) {
    const changed = !!this.version || this.entries.size > 0;
    this.epoch++;
    if (this.version) {
      for (const entry of this.entries.values()) {
        if (entry.listening && !entry.invalid) this.bridge.listenParameter(entry.address, false);
      }
    }
    this.bridge?.close();
    this.bridge = null;
    this.version = null;
    this.lastHealthAt = -Infinity;
    this.layoutDirty = false;
    this.entries.clear();
    this.status({ version: null, error });
    if (changed) this.changed();
  }

  async connect() {
    const options = {
      onLayout: () => {
        this.layoutDirty = true;
        this.problems.clear();
        this.catalogChanged();
      },
      onValue: (args, label) => this.receive(args, label)
    };
    this.bridge = this.open(options);
    this.version = await this.bridge.connect();
    this.lastHealthAt = this.now();
    this.status({ version: this.version, bridge: this.bridge.label });
  }

  poll(config) {
    if (this.polling) return this.polling;
    this.polling = this.scan(config).catch(() => {
      this.disconnect();
    }).finally(() => { this.polling = null; });
    return this.polling;
  }

  async scan(config) {
    if (!this.version) await this.connect();
    if (this.now() - this.lastHealthAt >= HEALTH_INTERVAL_MS) {
      await this.bridge.version();
      this.lastHealthAt = this.now();
    }
    const lanes = config.tracks.flatMap((track) => track?.device.adapter === "live"
      ? track.lanes.filter((lane) => lane && !lane.inactive && lane.liveTrack) : []);
    const wanted = new Set(lanes.map(fingerprint));
    let updated = false;
    for (const [key, entry] of this.entries) {
      if (wanted.has(key)) continue;
      if (entry.listening && !entry.invalid) this.bridge.listenParameter(entry.address, false);
      this.entries.delete(key);
      updated = true;
    }
    for (const key of this.problems.keys()) {
      if (!wanted.has(key)) this.problems.delete(key);
    }
    const layoutDirty = this.layoutDirty;
    this.layoutDirty = false;
    const checking = lanes.filter((lane) => {
      const key = fingerprint(lane);
      return !this.problems.has(key) && (layoutDirty || !this.entries.has(key));
    });
    if (checking.length) {
      const epoch = this.epoch;
      const tracks = await this.bridge.tracks();
      if (epoch !== this.epoch) return;
      const names = new Map();
      const get = (key, read) => {
        if (!names.has(key)) names.set(key, read());
        return names.get(key);
      };
      const results = await Promise.all(checking.map(async (lane) => {
        try {
          return await this.verify(lane, tracks, get, epoch);
        } catch {
          if (epoch !== this.epoch) return false;
          const key = fingerprint(lane);
          const entry = this.entries.get(key);
          if (!entry || entry.invalid) return false;
          if (entry.listening) this.bridge.listenParameter(entry.address, false);
          entry.invalid = true;
          return true;
        }
      }));
      updated ||= results.some(Boolean);
    }
    if (updated) this.changed();
  }

  reject(key, reason) {
    const entry = this.entries.get(key);
    if (entry) {
      if (entry.listening) this.bridge.listenParameter(entry.address, false);
      entry.invalid = true;
    }
    this.entries.delete(key);
    this.problems.set(key, reason);
    return true;
  }

  async verify(lane, tracks, get, epoch) {
    const key = fingerprint(lane);
    const { liveTrack, native } = lane;
    const track = tracks[liveTrack.index];
    if (track?.name !== liveTrack.name) {
      return this.reject(key, `Live track “${liveTrack.name}” was deleted, moved, or renamed.`);
    }
    if (tracks.filter(({ name }) => name === liveTrack.name).length !== 1) {
      return this.reject(key, `More than one Live track is named “${liveTrack.name}”. Give the target a unique name, then choose it again.`);
    }
    const mixerSend = native.device === this.bridge.sendDeviceIndex && native.deviceName === LIVE_SEND_GROUP;
    if (!mixerSend) {
      const devices = await get(`devices/${track.index}`, () => this.bridge.deviceNames(track.index));
      if (epoch !== this.epoch) return false;
      if (devices[native.device] !== native.deviceName) {
        return this.reject(key, `Live device “${native.deviceName}” was removed, moved, or renamed.`);
      }
      if (devices.filter((name) => name === native.deviceName).length !== 1) {
        return this.reject(key, `More than one device on “${liveTrack.name}” is named “${native.deviceName}”. Give the target a unique name, then choose it again.`);
      }
    }
    const address = [track.index, native.device, native.parameter];
    const details = await this.bridge.parameterDetails(address);
    if (epoch !== this.epoch) return false;
    if (details.name !== native.parameterName) return this.reject(key, `Live parameter “${native.parameterName}” is no longer available.`);
    const existing = this.entries.get(key);
    if (existing && !existing.invalid) return false;
    const { value, min, max, quantized } = details;
    if (![min, max, value].every(Number.isFinite) || max <= min || value < min || value > max) {
      return this.reject(key, `Live parameter “${native.parameterName}” has no usable value range.`);
    }
    const entry = {
      address, key, min, max, quantized, baseline: value, receivedInitialValue: false,
      version: ++this.generation, observation: 0, echoes: []
    };
    this.entries.set(key, entry);
    entry.listening = this.bridge.listenParameter(address, true);
    return true;
  }

  observe(entry, value, initial) {
    if (!Number.isFinite(value) || value < entry.min || value > entry.max) return false;
    const now = this.now();
    entry.echoes = entry.echoes.filter(({ until }) => until >= now);
    const echo = entry.echoes.findLast((candidate) => matchesWrite(entry, value, candidate.value));
    const matchesRecent = !!echo || matchesWrite(entry, value, entry.lastWrite);
    this.trace("live-observed", { ...echo?.context, address: entry.address, version: entry.version, value, matchesRecent, initial });
    if (matchesRecent || (initial && sameValue(entry.baseline, value))) return false;
    if (sameValue(entry.baseline, value) && entry.lastWrite == null) return false;
    entry.lastWrite = null;
    entry.baseline = value;
    delete entry.display;
    entry.observation = ++this.observation;
    return true;
  }

  receive([track, device, parameter, value], label) {
    const display = label?.trim().slice(0, 64);
    let changed = false;
    for (const entry of this.entries.values()) {
      const [t, d, p] = entry.address;
      if (entry.invalid || track !== t || device !== d || parameter !== p) continue;
      const initial = !entry.receivedInitialValue;
      entry.receivedInitialValue = true;
      if (this.observe(entry, value, initial)) changed = true;
      if (display && sameValue(value, entry.baseline) && entry.display !== display) {
        entry.display = display;
        changed = true;
      }
    }
    if (changed) this.changed();
  }

  enrich(config) {
    for (const track of config.tracks) {
      if (track?.device.adapter !== "live") continue;
      for (const lane of track.lanes) {
        if (!lane || lane.inactive) continue;
        const key = fingerprint(lane);
        const entry = this.entries.get(key);
        const problem = this.problems.get(key);
        if (problem) lane.liveProblem = problem;
        if (!entry || entry.invalid) continue;
        lane.baseline = { value: normalizedValue(entry), source: "device" };
        lane.live = {
          version: entry.version, observation: entry.observation, value: entry.baseline, min: entry.min, max: entry.max,
          ...(entry.quantized && { quantized: true }),
          ...(entry.display && { display: entry.display })
        };
      }
    }
    return config;
  }

  write(lane, stepValue, { kind, occurrenceId, pairedOccurrenceId, targetAtMs, noteDeadline }) {
    const entry = this.entries.get(fingerprint(lane));
    const now = this.now();
    if (!this.version || !entry || entry.invalid || lane.live?.version !== entry.version) return false;
    const restore = kind === "restore" || kind === "default";
    const value = restore ? entry.baseline : liveValueFromLock(stepValue, entry);
    if (sameValue(entry.lastWrite ?? entry.baseline, value)) return true;
    const context = { kind, occurrenceId, pairedOccurrenceId, targetAtMs,
      address: entry.address, version: entry.version, value };
    if (kind !== "restore") {
      if (noteDeadline && performance.timeOrigin + now > targetAtMs + 4) {
        this.trace("live-write-skipped", { ...context, reason: "note-deadline-passed" });
        return false;
      }
      const pending = entry.echoes.some((echo) => echo.until === Infinity &&
        (kind === "intermediate" || echo.context.kind !== "intermediate"));
      if (pending) {
        this.trace("live-write-skipped", { ...context, reason: "parameter-write-in-flight" });
        return false;
      }
    }
    const echo = { value, until: Infinity, context };
    if (!this.bridge.setParameter(entry.address, value, (error) => {
      echo.until = this.now() + ECHO_MS;
      this.trace(error ? "live-write-failed" : "live-write-complete", { ...context, error: error?.message });
      if (error && this.bridge && this.entries.get(entry.key) === entry && !entry.invalid) {
        if (entry.listening) this.bridge.listenParameter(entry.address, false);
        entry.invalid = true;
        this.changed();
      }
    }, { kind })) {
      this.trace("live-write-skipped", { ...context, reason: "bridge-write-limit" });
      return false;
    }
    this.trace("live-write-submit", context);
    entry.lastWrite = value;
    entry.echoes = entry.echoes.filter(({ until }) => until >= now);
    entry.echoes.push(echo);
    return true;
  }
}
