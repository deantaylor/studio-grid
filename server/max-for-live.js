import dgram from "node:dgram";

const HOST = "127.0.0.1";
const LEGACY_WRITE_LIMIT = 8;
const BATCH_SIZE = 40;
export const LIVE_SEND_GROUP = "Mixer Sends";

export class MaxForLiveBridge {
  constructor({ port = 11002, onValue = () => {}, onLayout = () => {} } = {}) {
    this.port = port;
    this.label = "Max for Live";
    this.socket = dgram.createSocket("udp4");
    this.pending = new Map();
    this.targets = new Map();
    this.legacyPages = new Map();
    this.writesInFlight = 0;
    this.batches = new Map();
    this.next = 0;
    this.socket.on("message", (bytes, remote) => {
      if (remote.address !== HOST || remote.port !== this.port) return;
      let reply;
      try { reply = JSON.parse(bytes.toString("utf8")); } catch { return; }
      if (reply?.event === "value") {
        if (reply.address?.length === 3 && reply.address.every(Number.isSafeInteger) && Number.isFinite(reply.value)) {
          onValue([...reply.address, reply.value], typeof reply.display === "string" ? reply.display : undefined);
        }
        return;
      }
      if (reply?.event === "layout" && this.liveCatalog) {
        onLayout();
        return;
      }
      this.finish(reply?.id, reply?.error ? new Error(reply.error) : null, reply?.result);
    });
    this.socket.on("error", (error) => this.close(error));
  }

  finish(id, error, result) {
    const request = this.pending.get(id);
    if (!request) return;
    this.pending.delete(id);
    clearTimeout(request.timer);
    if (error) request.reject(error);
    else request.resolve(result);
  }

  async connect(timeout = 500) {
    await new Promise((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(0, HOST, () => {
        this.socket.off("error", reject);
        resolve();
      });
    });
    await this.version(timeout);
    if (this.liveCatalog) await this.request("watchLayout");
    return "2";
  }

  async version(timeout) {
    const details = await this.request("hello", {}, timeout);
    if (details?.protocol !== 2) throw new Error("The Studio Grid Max for Live device version is incompatible.");
    if (this.device != null && this.device !== details.device) throw new Error("The Live device changed.");
    this.device = details.device;
    this.liveCatalog = details.liveCatalog === true;
    this.batchWrites = details.batchWrites === true;
    this.sendDeviceIndex = Number.isSafeInteger(details.sendDeviceIndex) ? details.sendDeviceIndex : null;
    return "2";
  }

  request(op, args = {}, timeout = 4200) {
    if (this.closed) return Promise.reject(new Error("The Max for Live bridge is disconnected."));
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.finish(id, new Error("The Max for Live device did not reply.")), timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, op, ...args }), this.port, HOST, (error) => {
        if (error) this.finish(id, error);
      });
    });
  }

  tracks() { return this.request("tracks"); }

  deviceNames(track) { return this.request("deviceNames", { track }); }

  async readParameters(track, device) {
    const all = [];
    let start = 0;
    do {
      const { parameters, next } = await this.request("parameters", { track, device, start });
      all.push(...parameters);
      if (next != null && (!Number.isInteger(next) || next <= start)) throw new Error("Invalid Max for Live parameter list.");
      start = next;
    } while (start != null);
    return all;
  }

  async devices(track) {
    const names = await this.deviceNames(track);
    const devices = [];
    if (this.sendDeviceIndex != null) {
      const parameters = await this.readParameters(track, this.sendDeviceIndex);
      if (parameters.length) devices.push({ name: LIVE_SEND_GROUP, index: this.sendDeviceIndex, parameters });
    }
    for (const [index, name] of names.entries()) {
      devices.push({ name, index, parameters: await this.readParameters(track, index) });
    }
    return devices;
  }

  async readTarget(op, address) {
    const [track, device, parameter] = address;
    const key = address.join("/");
    const info = await this.request(op, { track, device, parameter, parameterId: this.targets.get(key) });
    this.targets.set(key, info.id);
    return info;
  }

  async parameterDetails(address) {
    if (this.liveCatalog) return this.readTarget("parameterDetails", address);
    const [track, device, parameter] = address;
    // Share parameter pages across assignments to the same device on the original frozen bridge.
    const start = parameter - parameter % 48;
    const key = [track, device, start].join("/");
    if (!this.legacyPages.has(key)) {
      this.legacyPages.set(key, this.request("parameters", { track, device, start })
        .finally(() => this.legacyPages.delete(key)));
    }
    const { parameters } = await this.legacyPages.get(key);
    const details = parameters[parameter - start];
    if (!details || details.index !== parameter) throw new Error("The Live parameter is no longer available.");
    const { value } = await this.readTarget("value", address);
    return { ...details, value };
  }

  async parameterValue(address) { return [(await this.readTarget("value", address)).value]; }

  setParameter(address, value, completed, { kind } = {}) {
    const parameterId = this.targets.get(address.join("/"));
    if (this.closed || !parameterId) return false;
    const timed = kind && kind !== "restore";
    const slide = kind === "intermediate";
    const write = { parameterId, value };
    if (timed && this.batchWrites) return this.queueBatch(slide ? "slide" : "step", write, completed);

    // Keep room for step boundaries while slides are active. A missed step never
    // queues behind a slow reply and arrives during a later step.
    if (timed && this.writesInFlight >= (slide ? LEGACY_WRITE_LIMIT / 2 : LEGACY_WRITE_LIMIT)) return false;
    this.writesInFlight++;
    this.request("set", write).then(() => completed?.(), (error) => completed?.(error))
      .finally(() => { this.writesInFlight--; });
    return true;
  }

  queueBatch(group, write, completed) {
    let batch = this.batches.get(group);
    if (!batch) {
      batch = { writes: [], callbacks: [] };
      this.batches.set(group, batch);
      queueMicrotask(() => this.flushBatch(group, batch));
    }
    if (batch.sent || batch.writes.length >= BATCH_SIZE) return false;
    batch.writes.push(write);
    batch.callbacks.push(completed);
    return true;
  }

  async flushBatch(group, batch) {
    batch.sent = true;
    let errors;
    try {
      errors = await this.request("setBatch", { writes: batch.writes });
      if (!Array.isArray(errors) || errors.length !== batch.writes.length) throw new Error("Invalid Max for Live batch reply.");
    } catch (error) {
      errors = batch.writes.map(() => error.message);
    }
    this.batches.delete(group);
    batch.callbacks.forEach((completed, index) => {
      completed?.(errors[index] ? new Error(errors[index]) : undefined);
    });
  }

  listenParameter(address, enabled) {
    const [track, device, parameter] = address;
    const key = address.join("/");
    if (this.closed) return false;
    this.request("listen", { track, device, parameter, parameterId: this.targets.get(key), enabled }).catch(() => {});
    if (!enabled) this.targets.delete(key);
    return true;
  }

  testParameter({ track, device, parameter, value }) {
    return this.request("test", { track, device, parameter, value });
  }

  close(error = new Error("The Max for Live bridge disconnected.")) {
    if (this.closed) return;
    this.closed = true;
    for (const id of this.pending.keys()) this.finish(id, error);
    try {
      if (this.device) {
        this.socket.send(JSON.stringify({ id: ++this.next, op: "unlistenAll" }), this.port, HOST, () => this.socket.close());
      } else {
        this.socket.close();
      }
    } catch { /* The socket may not have bound. */ }
  }
}
