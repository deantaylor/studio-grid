import { ParameterEngine } from "./parameter-engine.js";
import { createCCAdapter, parseControlChange } from "./parameter-midi.js";
import { parameterAddressKey, parameterValue } from "./parameter-target.js";

const PORT_INTERMEDIATES_PER_SECOND = 125;
const PORT_SLIDE_BURST = 2;
const ECHO_WINDOW_MS = 30;

const laneKey = (page, lane) => `${page}/${lane}`;
const baselineKey = (lane) => JSON.stringify([lane.id, parameterAddressKey(lane), lane.baseline]);
const feedbackKey = (lane) => JSON.stringify([lane.inputId, lane.inputChannel, lane.inputCC]);
const traversalKey = (track, swing, steps) => JSON.stringify([
  track.pattern, track.length, track.scale, swing, track.trigs?.[track.pattern],
  Object.entries(steps).map(([step, entry]) => [step, entry.lock != null, entry.slide])
]);

// The renderer already owns MIDI ports and clock resolution. Keep that wiring
// here while the engine works solely with parameter addresses and positions.
export class ParameterPlayback {
  constructor({
    send, sendG2 = () => false, sendG1 = () => false, sendLive = () => false,
    g1OutputId = () => null, now, available, invalidate, report,
    enabled = true, portIntermediatesPerSecond = PORT_INTERMEDIATES_PER_SECOND
  }) {
    this.now = now;
    this.available = available;
    this.invalidate = invalidate;
    this.report = report;
    this.send = send;
    this.portIntermediatesPerSecond = portIntermediatesPerSecond;
    this.owner = false;
    this.enabled = enabled;
    this.tracks = [];
    this.entries = new Map();
    this.validated = new Set();
    this.uncertain = new Set();
    this.echoes = new Map();
    this.portBudget = new Map();
    const midi = createCCAdapter((address, bytes, timing) => this.transmit(address, bytes, timing));
    this.engine = new ParameterEngine({
      normalize: (value, lane) => lane.adapter === "live" ? Math.max(0, Math.min(127, value)) : parameterValue(lane, value),
      write: (lane, value, timing) => {
        if (!lane.native) return midi.write(lane, value, timing);
        if (!this.owner || !lane.live) return false;
        if (lane.adapter === "live") return sendLive(lane, value, timing);
        if (lane.adapter === "g1") {
          return this.writeMidi(g1OutputId(), timing.kind, () => sendG1(lane, value, timing));
        }
        // The USB worker coalesces samples and owns the device's write budget.
        return sendG2({ page: lane.page, lane: lane.index, id: lane.id, address: parameterAddressKey(lane), value,
          restore: timing.kind === "restore", useDefault: timing.kind === "default" }, lane, timing);
      }
    });
  }

  writeMidi(port, kind, write) {
    if (kind !== "intermediate") return write();
    const now = this.now();
    const previous = this.portBudget.get(port);
    const credit = previous
      ? Math.min(PORT_SLIDE_BURST, previous.credit + (now - previous.at) * this.portIntermediatesPerSecond / 1000)
      : PORT_SLIDE_BURST;
    if (credit < 1 || !write()) return false;
    this.portBudget.set(port, { at: now, credit: credit - 1 });
    return true;
  }

  transmit(lane, bytes, { kind }) {
    if (!this.owner) return false;
    if (!this.available(lane.outId)) {
      this.failedWrite(lane, "MIDI output disconnected");
      return false;
    }
    return this.writeMidi(lane.outId, kind, () => {
      const now = this.now();
      let sentAt;
      try {
        sentAt = this.send(lane.outId, bytes, { kind })?.at;
      } catch {
        this.failedWrite(lane, "MIDI transmission failed");
        return false;
      }
      if (lane.echo && lane.inputId) {
        const input = feedbackKey({ inputId: lane.inputId, inputChannel: lane.channel, inputCC: lane.cc });
        const echoes = (this.echoes.get(input) || []).filter(({ at }) => now - at < ECHO_WINDOW_MS);
        echoes.push({ value: bytes[2], at: Number.isFinite(sentAt) ? Math.max(now, sentAt) : now });
        this.echoes.set(input, echoes);
      }
      return true;
    });
  }

  failedWrite(lane, reason) {
    for (const [key, entry] of this.entries) {
      if (entry.lane.id === lane.id && parameterAddressKey(entry.lane) === parameterAddressKey(lane)) {
        this.markUncertain(key, entry, reason);
      }
    }
  }

  release(key, entry) {
    if (this.engine.restore(key) || this.engine.getState(key)?.suspended) return;
    this.markUncertain(key, entry, "Default restoration is unresolved");
  }

  markUncertain(key, entry, reason) {
    const state = this.engine.getState(key);
    if (state?.suspended) return;
    this.validated.delete(baselineKey(entry.lane));
    if (!["g1", "live"].includes(entry.lane.adapter)) this.uncertain.add(parameterAddressKey(entry.lane));
    this.engine.suspend(key);
    const name = entry.lane.name || `CC ${entry.lane.cc}`;
    this.report(`${state?.modified ? "Default restoration is unresolved" : reason} for ${name}. Check the device and confirm its default.`);
  }

  reset({ clearValidation = false } = {}) {
    this.invalidate();
    for (const [key, entry] of this.entries) this.release(key, entry);
    if (clearValidation) {
      this.echoes.clear();
      this.validated.clear();
      for (const key of this.entries.keys()) this.engine.suspend(key);
    }
  }

  setEnabled(enabled) {
    if (this.enabled === enabled) return;
    this.enabled = enabled;
    if (!enabled) this.reset();
  }

  releaseAdapter(adapter) {
    for (const [key, entry] of this.entries) {
      if (entry.lane.adapter === adapter) this.release(key, entry);
    }
  }

  configure({ tracks, reserved, swing }, { verified, preview = false, reset, keepValidation } = {}) {
    const resetValidation = reset && !keepValidation;
    if (reset) this.reset({ clearValidation: resetValidation });
    const nextKeys = new Set();
    const claimed = new Set(reserved);
    const currentBaselines = new Set();
    let previewSent = null;
    tracks.forEach((track, page) => {
      track?.lanes.forEach((lane, index) => {
        if (!lane) return;
        const key = laneKey(page, index);
        const address = parameterAddressKey(lane);
        const validation = baselineKey(lane);
        currentBaselines.add(validation);
        const steps = track.steps[track.pattern]?.[index] ?? {};
        const traversal = traversalKey(track, swing, steps);
        const locks = JSON.stringify(steps);
        const previous = this.entries.get(key);
        const collision = !!(lane.native || lane.outId) && claimed.has(address);
        const confirmed = this.owner && verified === lane.id && !!lane.outId &&
          this.available(lane.outId) && !collision && !lane.stale;
        if (lane.stale) this.validated.delete(validation);
        if (confirmed) {
          if (lane.baseline) this.validated.add(validation);
          this.uncertain.delete(address);
        }
        const valid = this.owner && !lane.stale && !collision && !this.uncertain.has(address) &&
          (lane.native ? !!lane.live && !!lane.baseline : !!lane.outId && this.available(lane.outId));
        const baseline = valid && (lane.native || this.validated.has(validation)) ? lane.baseline?.value ?? null : null;
        const registration = JSON.stringify([lane.native ? {
          ...lane, baseline: undefined,
          live: lane.live && { version: lane.live.version, variation: lane.live.variation }
        } : lane, valid, lane.native ? null : baseline]);
        const contextChanged = previous && (this.tracks[page].pattern !== track.pattern ||
          this.tracks[page].stopped !== track.stopped);
        const oldState = confirmed && previous ? this.engine.getState(key) : null;
        const rebase = confirmed && baseline != null && !preview && !reset && !contextChanged && previous?.lane.id === lane.id &&
          parameterAddressKey(previous.lane) === address && oldState?.allowWithoutBaseline && !oldState.suspended;
        if (resetValidation || !previous || previous.registration !== registration) {
          if (rebase) {
            this.engine.rebase(key, { ...lane, page, index }, lane.baseline.value);
          } else {
            this.invalidate(page);
            if (previous && !reset) this.release(key, previous);
            this.engine.register(key, { ...lane, page, index }, baseline, { allowWithoutBaseline: valid && !lane.native });
          }
        } else {
          if (["g1", "live"].includes(lane.adapter) && valid && lane.live.observation !== previous.lane.live?.observation) {
            this.engine.observeDefault(key, lane.baseline.value);
          } else if (lane.native && valid) {
            this.engine.updateBaseline(key, lane.baseline.value);
          }
          if (contextChanged) {
            this.invalidate(page);
            this.release(key, previous);
          } else if (previous.traversal !== traversal || previous.locks !== locks) {
            // Queued visits read the current value at dispatch. Keep them when only values changed.
            if (previous.traversal !== traversal) this.invalidate(page);
            this.engine.cancel(key);
          }
        }
        if (collision && !previous?.collision && this.owner) {
          this.report(`${lane.name || `CC ${lane.cc}`} overlaps another CC destination. Parameter playback is disabled for this lane.`);
        }
        if (lane.native || lane.outId) claimed.add(address);
        nextKeys.add(key);
        this.entries.set(key, { lane, registration, collision, traversal, locks });
        if (preview && this.owner && verified === lane.id) {
          previewSent = confirmed && baseline != null && this.engine.write(key, baseline, "preview", undefined, { force: true });
        }
      });
    });
    for (const [key, entry] of this.entries) {
      if (nextKeys.has(key)) continue;
      this.invalidate(Number(key.split("/")[0]));
      if (!reset) this.release(key, entry);
      this.engine.unregister(key);
      this.entries.delete(key);
    }
    for (const key of this.validated) {
      if (!currentBaselines.has(key)) this.validated.delete(key);
    }
    this.tracks = tracks;
    return previewSent;
  }

  visit({ page, pattern, step, length, hasNote, tick, baseTick, stepTicks, swingTicks, firstStepTicks = stepTicks,
    occurrenceId, pairedOccurrenceId, targetAtMs, noteDeadline }) {
    const track = this.tracks[page];
    if (!this.enabled || !this.owner || !track || track.stopped || pattern !== track.pattern) return;
    const positionAfter = (distance) => baseTick + firstStepTicks + (distance - 1) * stepTicks +
      (((step + distance) % length) % 2 ? swingTicks : 0);
    const context = occurrenceId == null ? undefined : { occurrenceId, pairedOccurrenceId, targetAtMs, noteDeadline };
    track.lanes.forEach((lane, index) => {
      if (!lane) return;
      this.engine.visit(laneKey(page, index), {
        step, length, hasNote, position: tick, positionAfter, context,
        trigs: track.trigs?.[pattern], steps: track.steps[pattern]?.[index] || {}
      });
    });
  }

  sample(position) {
    if (this.enabled && this.owner && Number.isFinite(position)) this.engine.sample(position);
  }

  refreshPorts() {
    for (const [key, entry] of this.entries) {
      const state = this.engine.getState(key);
      if (!entry.lane.native && !this.available(entry.lane.outId) && state?.allowWithoutBaseline && !state.suspended) {
        this.markUncertain(key, entry, "MIDI output disconnected");
      }
    }
  }

  receive(inputId, bytes, trace) {
    const cc = parseControlChange(bytes);
    if (!cc) {
      if (bytes?.length === 2 && (bytes[0] & 0xf0) === 0xc0) {
        const channel = (bytes[0] & 0x0f) + 1;
        for (const [key, entry] of this.entries) {
          if (entry.lane.inputId === inputId && entry.lane.inputChannel === channel) {
            this.markUncertain(key, entry, "MIDI program changed");
          }
        }
        return { inputId, channel, contextChanged: true };
      }
      return null;
    }
    const key = feedbackKey({ inputId, inputChannel: cc.channel, inputCC: cc.cc });
    const now = this.now();
    const matchesRecent = !!this.echoes.get(key)?.some(({ value, at }) => value === cc.value && now >= at && now - at < ECHO_WINDOW_MS);
    if (trace) trace({ ...cc, inputId, matchesRecent });
    if (matchesRecent) return null;
    const observation = { ...cc, inputId, source: "observed", at: Date.now() };
    for (const [id, entry] of this.entries) {
      if (feedbackKey(entry.lane) === key) this.engine.observe(id, observation);
    }
    return observation;
  }

  status(page, index) {
    const key = laneKey(page, index);
    const entry = this.entries.get(key);
    const state = this.engine.getState(key);
    return {
      observed: state?.observed,
      lastSent: state?.lastSent,
      collision: entry?.collision,
      suspended: !!state?.suspended || !!entry && (entry.lane.stale || this.uncertain.has(parameterAddressKey(entry.lane))),
      automating: !!(state?.modified || state?.slide),
      valid: !!state && !state.suspended && (state.baseline != null || state.allowWithoutBaseline),
      defaultConfirmed: state?.baseline != null && !state.suspended
    };
  }
}
