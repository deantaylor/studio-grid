import { setTimeout as delay } from "node:timers/promises";
import { parameterAddressKey, parameterValue } from "../public/parameter-target.js";
import { NordG2ParameterAdapter, nordG2Target } from "./nord-g2-parameter.js";

const USB_BUSY_RETRY_MS = 25;
const USB_BUSY_TIMEOUT_MS = 750;
const USB_WRITE_BURST_SIZE = 4;
export const G2_USB_WRITE_PAUSE_MS = 10;

const isSlide = (command) => command.timing?.kind === "intermediate";

export function liveG2Target(patch, lane) {
  if (!patch || patch.topology !== lane.native.topology) throw new Error("The Nord G2 patch changed. Reassign the parameter.");
  const target = nordG2Target(patch, { slot: lane.slot, ...lane.native, variation: patch.activeVariation });
  if (target.address.type !== lane.native.type || target.parameter.min !== lane.native.min ||
      target.parameter.max !== lane.native.max || !Number.isInteger(target.parameter.min) ||
      !Number.isInteger(target.parameter.max) || target.value < target.parameter.min ||
      target.value > target.parameter.max) throw new Error("The Nord G2 parameter changed. Reassign it.");
  return target;
}

// Playback uses discovered patch context and incoming parameter changes.
export class NordG2Playback {
  constructor({ connect, report, trace = () => {}, allowSlide = () => true, allowWrite = () => true }) {
    this.connect = connect;
    this.report = report;
    this.trace = trace;
    this.allowSlide = allowSlide;
    this.allowWrite = allowWrite;
    this.pending = new Map();
    this.owned = new Map();
    this.epochs = new Map();
    this.operation = null;
    this.request = null;
    this.busySince = null;
    this.prepared = new Map();
    this.burstWrites = 0;
    this.lastWriteAt = -Infinity;
  }

  enqueue(lane, raw, { restore = false, useDefault = false, defer = false, timing } = {}) {
    const key = parameterAddressKey(lane);
    if (restore) {
      this.cancel(key);
    } else {
      const previous = this.pending.get(key);
      // A slide sample may yield to a boundary. A newer due boundary replaces an already missed one.
      if (timing?.kind === "intermediate") {
        const reason = previous && !isSlide(previous) ? "boundary-pending" :
          this.allowSlide() ? null : "boundary-window";
        if (reason) {
          this.trace("g2-superseded", { ...timing, address: key, reason });
          return false;
        }
      }
      if (previous) this.trace("g2-superseded", { ...previous.timing, address: key, reason: "newer-write" });
      const value = parameterValue(lane, raw);
      this.pending.set(key, { lane, value, useDefault, timing, epoch: this.epochs.get(key) || 0 });
      this.trace("g2-queued", { ...timing, address: key, value, depth: this.pending.size });
    }
    if (!defer) this.pump();
    return true;
  }

  cancel(key) {
    this.epochs.set(key, (this.epochs.get(key) || 0) + 1);
    const pending = this.pending.get(key);
    if (pending) this.trace("g2-cancelled", { ...pending.timing, address: key });
    this.pending.delete(key);
    const target = this.owned.get(key);
    if (target) target.restore = true;
  }

  release(lane) {
    this.cancel(parameterAddressKey(lane));
    this.pump();
  }

  runExclusive(run, { background = false } = {}) {
    return new Promise((resolve, reject) => {
      this.request = { run, resolve, reject, background };
      this.pump();
    });
  }

  async readDefaults(usb, slot) {
    const adapter = new NordG2ParameterAdapter(usb);
    await this.prepareSlot(adapter, slot);
    return this.defaults(slot);
  }

  defaults(slot) {
    const observed = this.prepared.get(slot);
    if (!observed) return;
    const patch = structuredClone(observed);
    for (const entry of this.owned.values()) {
      if (entry.lane.slot !== slot) continue;
      const actual = liveG2Target(patch, entry.lane);
      actual.parameter.values[actual.address.variation] = entry.target.value;
    }
    return patch;
  }

  async prepareSlot(adapter, slot) {
    this.prepared.delete(slot);
    this.trace("g2-read-start", { slot });
    const patch = await adapter.discover(slot);
    this.trace("g2-read-complete", { slot, version: patch.version, variation: patch.activeVariation });
    for (const entry of this.owned.values()) {
      if (entry.lane.slot !== slot || entry.restore) continue;
      const actual = liveG2Target(patch, entry.lane);
      if (!this.matches(actual, entry)) throw new Error("The Nord G2 patch or parameter changed during playback.");
      this.observeActual(actual, entry);
    }
    this.prepared.set(slot, patch);
    return patch;
  }

  parameterChanged({ slot, version, area, module, parameter, value, variation }) {
    const patch = this.prepared.get(slot);
    if (!patch || patch.version !== version) return false;
    let actual;
    try {
      actual = nordG2Target(patch, { slot, area, module, parameter, variation });
    } catch {
      return false;
    }
    if (value < actual.parameter.min || value > actual.parameter.max) return false;
    const key = parameterAddressKey({ slot, native: actual.address });
    const entry = this.owned.get(key);
    if (entry && this.matches(actual, entry)) {
      // The G2 sends front-panel changes separately from write-only SET_PARAM.
      entry.target.value = value;
      entry.last = value;
      entry.attempted = undefined;
      entry.beforeWrite = undefined;
    }
    actual.parameter.values[variation] = value;
    return true;
  }

  observeActual(actual, entry) {
    // SET_PARAM has no acknowledgement. A read of the value immediately
    // preceding an unconfirmed write can also mean the G2 dropped that write.
    const matchesRecent = [entry.last, entry.attempted, entry.beforeWrite].includes(actual.value);
    this.trace("g2-observed", { ...entry.lastTiming, address: parameterAddressKey(entry.lane), value: actual.value, matchesRecent });
    if (!matchesRecent) {
      entry.target.value = actual.value;
    }
    entry.last = actual.value;
    entry.attempted = undefined;
    entry.beforeWrite = undefined;
  }

  stop() {
    for (const key of new Set([...this.epochs.keys(), ...this.pending.keys()])) this.cancel(key);
    this.pump();
  }

  pump() {
    if (!this.allowWrite()) this.pending.clear();
    if (this.operation) return;
    const restoring = [...this.owned.values()].some(({ restore }) => restore);
    const finish = () => {
      this.operation = null;
      this.pump();
    };
    const boundaryPending = [...this.pending.values()].some((command) => !isSlide(command));
    if (this.request && !restoring && !boundaryPending && (!this.request.background || !this.pending.size)) {
      const request = this.request;
      this.request = null;
      this.operation = this.connect(request.run).then(request.resolve, request.reject).finally(finish);
      return;
    }
    if (!this.pending.size && !restoring) {
      this.busySince = null;
      return;
    }
    let opened = false;
    this.operation = this.connect(async (usb) => {
      opened = true;
      this.busySince = null;
      const adapter = new NordG2ParameterAdapter(usb);
      const failures = [];
      for (const [key, entry] of this.owned) {
        if (!entry.restore) continue;
        this.owned.delete(key);
        try {
          const actual = await adapter.read(entry.target.address);
          if (!this.matches(actual, entry)) throw new Error("The patch changed before restoration.");
          this.observeActual(actual, entry);
          if (actual.value !== entry.target.value) await adapter.write(actual, entry.target.value);
          const cached = this.prepared.get(entry.lane.slot);
          if (cached) {
            const { parameter, address } = liveG2Target(cached, entry.lane);
            parameter.values[address.variation] = entry.target.value;
          }
        } catch (error) {
          failures.push(`${entry.lane.name || "G2 parameter"} could not be restored to ${entry.target.value}. ${error.message}`);
        }
      }
      if (failures.length) throw new Error(failures.join(" "));
      while (this.pending.size) {
        if (!this.allowWrite() || [...this.owned.values()].some(({ restore }) => restore)) break;
        const idleMs = performance.now() - this.lastWriteAt;
        if (idleMs >= G2_USB_WRITE_PAUSE_MS) this.burstWrites = 0;
        // Keep the four-write limit across pump runs without pausing after every partial burst.
        if (this.burstWrites >= USB_WRITE_BURST_SIZE) {
          await delay(Math.ceil(G2_USB_WRITE_PAUSE_MS - idleMs));
          continue;
        }
        let nextWrite;
        for (const candidate of this.pending) {
          const command = candidate[1];
          if (isSlide(command)) continue;
          if (!nextWrite || (command.timing?.targetAtMs ?? Infinity) <
              (nextWrite[1].timing?.targetAtMs ?? Infinity)) nextWrite = candidate;
        }
        if (!nextWrite && this.request && !this.request.background) break;
        const [key, command] = nextWrite ?? this.pending.entries().next().value;
        const { lane, value, useDefault, epoch, timing } = command;
        this.pending.delete(key);
        if (!this.epochs.has(key)) this.epochs.set(key, epoch);
        if (epoch !== this.epochs.get(key)) continue;
        if (isSlide(command) && !this.allowSlide()) {
          this.trace("g2-superseded", { ...timing, address: key, reason: "boundary-window" });
          continue;
        }
        const patch = this.prepared.get(lane.slot);
        if (!patch) {
          this.trace("g2-cancelled", { ...timing, address: key, reason: "patch-invalidated" });
          continue;
        }
        const actual = liveG2Target(patch, lane);
        let entry = this.owned.get(key);
        if (!entry) {
          if (actual.context.version !== lane.live.version || actual.address.variation !== lane.live.variation) {
            throw new Error("The Nord G2 patch or variation changed.");
          }
          if (useDefault || actual.value === value) continue;
          entry = { lane, target: actual, last: actual.value, restore: false };
          this.owned.set(key, entry);
        }
        if (!this.matches(actual, entry)) {
          throw new Error("The Nord G2 patch or parameter changed during playback.");
        }
        const next = useDefault ? entry.target.value : value;
        if (next === entry.last) continue;
        entry.beforeWrite = entry.last;
        entry.attempted = next;
        const context = { ...timing, address: key, value: next, version: actual.context.version,
          slot: lane.slot, variation: actual.address.variation };
        entry.lastTiming = timing;
        this.trace("g2-write-start", context);
        try {
          await usb.writeModuleParameter({ ...actual.address, version: actual.context.version }, next);
        } catch (error) {
          this.trace("g2-write-failed", { ...context, error: error.message });
          throw error;
        }
        this.lastWriteAt = performance.now();
        this.burstWrites++;
        this.trace("g2-write-complete", { ...context, deadlineMiss: !!timing?.noteDeadline &&
          !isSlide(command) && performance.timeOrigin + this.lastWriteAt > timing.targetAtMs });
        entry.last = next;
        entry.attempted = undefined;
      }
    }).catch(async (error) => {
      if (!opened && error.code === "G2_USB_BUSY") {
        this.busySince ??= performance.now();
        if (performance.now() - this.busySince < USB_BUSY_TIMEOUT_MS) {
          // The USB callback never started, so the pending commands are intact.
          await delay(USB_BUSY_RETRY_MS);
          return;
        }
      }
      this.busySince = null;
      this.prepared.clear();
      const alreadyRestoring = !this.pending.size && [...this.owned.values()].every(({ restore }) => restore);
      if (alreadyRestoring && this.owned.size) {
        for (const entry of this.owned.values()) this.report(`${entry.lane.name || "G2 parameter"} could not be restored to ${entry.target.value}.`);
        this.owned.clear();
      }
      this.report(error.message);
      this.stop();
    }).finally(finish);
  }

  matches(actual, entry) {
    const { target } = entry;
    return target.address.type === actual.address.type && target.address.variation === actual.address.variation &&
      target.context.version === actual.context.version && target.context.topology === actual.context.topology &&
      target.context.activeVariation === actual.context.activeVariation;
  }
}
