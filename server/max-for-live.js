import dgram from "node:dgram";

const HOST = "127.0.0.1";

export class MaxForLiveBridge {
  constructor({ port = 11002, onValue = () => {}, onLayout = () => {} } = {}) {
    this.port = port;
    this.label = "Max for Live";
    this.assignedOnly = true;
    this.socket = dgram.createSocket("udp4");
    this.pending = new Map();
    this.targets = new Map();
    this.next = 0;
    this.socket.on("message", (bytes, remote) => {
      if (remote.address !== HOST || remote.port !== this.port) return;
      let reply;
      try { reply = JSON.parse(bytes.toString("utf8")); } catch { return; }
      if (reply?.event === "value") {
        if (reply.address?.length === 3 && reply.address.every(Number.isSafeInteger) && Number.isFinite(reply.value)) {
          onValue([...reply.address, reply.value]);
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
    // The original frozen v2 device can start its parameter page at the assigned index.
    const { parameters } = await this.request("parameters", { track, device, start: parameter });
    const details = parameters[0];
    if (!details || details.index !== parameter) throw new Error("The Live parameter is no longer available.");
    const { value } = await this.readTarget("value", address);
    return { ...details, value };
  }

  async parameterValue(address) { return [(await this.readTarget("value", address)).value]; }

  setParameter(address, value, completed) {
    const parameterId = this.targets.get(address.join("/"));
    if (this.closed || !parameterId) return false;
    this.request("set", { parameterId, value }).then(() => completed?.(), (error) => completed?.(error));
    return true;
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
