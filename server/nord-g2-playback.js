import { setTimeout as delay } from "node:timers/promises";
import { parameterAddressKey, parameterValue } from "../public/parameter-target.js";
import { NordG2ParameterAdapter, nordG2Target } from "./nord-g2-parameter.js";

const USB_BUSY_RETRY_MS = 25;
const USB_BUSY_TIMEOUT_MS = 750;
const PREPARED_PATCH_MAX_AGE_MS = 200;
const USB_WRITE_BURST_SIZE = 4;

export function liveG2Target(patch, lane) {
  if (!patch || patch.topology !== lane.native.topology) throw new Error("The Nord G2 patch changed. Reassign the parameter.");
  const target = nordG2Target(patch, { slot: lane.slot, ...lane.native, variation: patch.activeVariation });
  if (target.address.type !== lane.native.type || target.parameter.min !== lane.native.min ||
      target.parameter.max !== lane.native.max || !Number.isInteger(target.parameter.min) ||
      !Number.isInteger(target.parameter.max) || target.value < target.parameter.min ||
      target.value > target.parameter.max) throw new Error("The Nord G2 parameter changed. Reassign it.");
  return target;
}

// Refresh slots outside the step deadline when possible. A batch uses the
// prepared context and restoration still checks the device directly.
export class NordG2Playback {
  constructor({ connect, report }) {
    this.connect = connect;
    this.report = report;
    this.pending = new Map();
    this.owned = new Map();
    this.epochs = new Map();
    this.operation = null;
    this.request = null;
    this.busySince = null;
    this.prepared = new Map();
  }

  enqueue(lane, raw, { restore = false, useDefault = false, defer = false } = {}) {
    const key = parameterAddressKey(lane);
    if (restore) {
      this.cancel(key);
    } else {
      this.pending.set(key, { lane, value: parameterValue(lane, raw), useDefault, epoch: this.epochs.get(key) || 0 });
    }
    if (!defer) this.pump();
  }

  cancel(key) {
    this.epochs.set(key, (this.epochs.get(key) || 0) + 1);
    this.pending.delete(key);
    const target = this.owned.get(key);
    if (target) target.restore = true;
  }

  release(lane) {
    this.cancel(parameterAddressKey(lane));
    this.pump();
  }

  runExclusive(run) {
    return new Promise((resolve, reject) => {
      this.request = { run, resolve, reject };
      this.pump();
    });
  }

  async readDefaults(usb, slot) {
    const adapter = new NordG2ParameterAdapter(usb);
    const observed = await this.prepareSlot(adapter, slot);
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
    const patch = await adapter.discover(slot);
    for (const entry of this.owned.values()) {
      if (entry.lane.slot !== slot || entry.restore) continue;
      const actual = liveG2Target(patch, entry.lane);
      if (!this.matches(actual, entry)) throw new Error("The Nord G2 patch or parameter changed during playback.");
      this.observeActual(actual, entry);
    }
    this.prepared.set(slot, { patch, observedAt: performance.now() });
    return patch;
  }

  observeActual(actual, entry) {
    // SET_PARAM has no acknowledgement. A read of the value immediately
    // preceding an unconfirmed write can also mean the G2 dropped that write.
    if (![entry.last, entry.attempted, entry.beforeWrite].includes(actual.value)) {
      entry.target.value = actual.value;
    }
    entry.last = actual.value;
    entry.attempted = undefined;
    entry.beforeWrite = undefined;
  }

  stop() {
    this.pending.clear();
    for (const key of this.epochs.keys()) this.cancel(key);
    this.pump();
  }

  pump() {
    if (this.operation) return;
    const restoring = [...this.owned.values()].some(({ restore }) => restore);
    const finish = () => {
      this.operation = null;
      this.pump();
    };
    if (this.request && !restoring) {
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
      const batch = this.request ? [] : [...this.pending];
      for (const [key, command] of batch) {
        this.pending.delete(key);
        if (!this.epochs.has(key)) this.epochs.set(key, command.epoch);
      }
      const failures = [];
      for (const [key, entry] of this.owned) {
        if (!entry.restore) continue;
        this.owned.delete(key);
        this.prepared.delete(entry.lane.slot);
        try {
          const actual = await adapter.read(entry.target.address);
          if (!this.matches(actual, entry)) throw new Error("The patch changed before restoration.");
          this.observeActual(actual, entry);
          if (actual.value !== entry.target.value) await adapter.write(actual, entry.target.value);
        } catch (error) {
          failures.push(`${entry.lane.name || "G2 parameter"} could not be restored to ${entry.target.value}. ${error.message}`);
        }
      }
      if (failures.length) throw new Error(failures.join(" "));
      const patches = new Map();
      let writes = 0;
      for (const [key, { lane, value, useDefault, epoch }] of batch) {
        if (epoch !== this.epochs.get(key)) continue;
        if (!patches.has(lane.slot)) {
          const prepared = this.prepared.get(lane.slot);
          const patch = prepared && performance.now() - prepared.observedAt <= PREPARED_PATCH_MAX_AGE_MS ?
            prepared.patch : await this.prepareSlot(adapter, lane.slot);
          patches.set(lane.slot, patch);
        }
        if (epoch !== this.epochs.get(key)) continue;
        const actual = liveG2Target(patches.get(lane.slot), lane);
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
        await usb.writeModuleParameter({ ...actual.address, version: actual.context.version }, next);
        entry.last = next;
        entry.attempted = undefined;
        if (++writes % USB_WRITE_BURST_SIZE === 0) await delay(10);
      }
      if (writes % USB_WRITE_BURST_SIZE) await delay(10);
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
