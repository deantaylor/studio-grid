import dgram from "node:dgram";
import osc from "osc";

const LOCALHOST = "127.0.0.1";
export class AbletonOSC {
  constructor({ outputPort = 11000, inputPort = 11001, onValue = () => {}, onStartup = () => {} } = {}) {
    this.outputPort = outputPort;
    this.inputPort = inputPort;
    this.pending = new Map();
    this.socket = dgram.createSocket("udp4");
    this.socket.on("message", (bytes, remote) => {
      if (remote.address !== LOCALHOST) return;
      let packet;
      try { packet = osc.readPacket(bytes, { metadata: false }); } catch { return; }
      const { address, args } = packet;
      if (!Array.isArray(args)) return;
      if (address === "/live/startup") onStartup();
      for (const [key, request] of this.pending) {
        if (request.address !== address || !request.prefix.every((value, index) => args[index] === value)) continue;
        this.finish(key, null, args.slice(request.prefix.length));
        return;
      }
      if (address === "/live/device/get/parameter/value" && args.length === 4) onValue(args);
    });
    this.socket.on("error", () => this.close());
  }

  finish(key, error, result) {
    const request = this.pending.get(key);
    if (!request) return;
    this.pending.delete(key);
    clearTimeout(request.timer);
    if (error) request.reject(error);
    else request.resolve(result);
  }

  async connect() {
    await new Promise((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(this.inputPort, LOCALHOST, () => {
        this.socket.off("error", reject);
        resolve();
      });
    });
    const version = await this.version();
    if (version.length < 2 || !version.slice(0, 2).every(Number.isInteger)) throw new Error("AbletonOSC sent an invalid Live version.");
    return version.join(".");
  }

  version() { return this.request("/live/application/get/version"); }

  close() {
    if (this.closed) return;
    this.closed = true;
    const error = new Error("AbletonOSC disconnected.");
    for (const key of this.pending.keys()) this.finish(key, error);
    try { this.socket.close(); } catch { /* The socket may not have bound. */ }
  }

  request(address, indices = []) {
    if (this.closed) throw new Error("AbletonOSC is disconnected.");
    const key = JSON.stringify([address, indices]);
    if (this.pending.has(key)) return this.pending.get(key).promise;
    let task;
    const promise = new Promise((resolve, reject) => { task = { resolve, reject }; });
    const timer = setTimeout(() => this.finish(key, new Error("AbletonOSC did not reply. Check the control surface in Live.")), 1500);
    this.pending.set(key, { address, prefix: indices, timer, ...task, promise });
    try {
      if (!this.send(address, indices, (error) => { if (error) this.finish(key, error); })) {
        this.finish(key, new Error("AbletonOSC is disconnected."));
      }
    } catch (error) { this.finish(key, error); }
    return promise;
  }

  send(address, args, callback) {
    if (this.closed) return false;
    const packet = osc.writePacket({ address, args: args.map((value) => ({
      type: Number.isInteger(value) ? "i" : "f", value
    })) }, { metadata: true });
    this.socket.send(packet, this.outputPort, LOCALHOST, callback);
    return true;
  }

  setParameter(address, value, completed) {
    return this.send("/live/device/set/parameter/value", [...address, value], (error) => {
      completed?.(error);
      if (error) this.close();
    });
  }

  listenParameter(address, enabled) {
    const verb = enabled ? "start_listen" : "stop_listen";
    return this.send(`/live/device/${verb}/parameter/value`, address, (error) => {
      if (error) this.close();
    });
  }

  parameterValue(address) { return this.request("/live/device/get/parameter/value", address); }
  deviceNames(track) { return this.request("/live/track/get/devices/name", [track]); }
  parameterProperty(track, device, property) {
    return this.request(`/live/device/get/parameters/${property}`, [track, device]);
  }

  async tracks() {
    const names = await this.request("/live/song/get/track_names");
    if (names.length > 512 || names.some((name) => typeof name !== "string")) {
      throw new Error("AbletonOSC sent an invalid track list.");
    }
    return names.map((name, index) => ({ index, name }));
  }

  async devices(track) {
    const names = await this.deviceNames(track);
    const devices = [];
    for (const [index, name] of names.entries()) {
      const [labels, values, min, max] = await Promise.all(["name", "value", "min", "max"]
        .map((property) => this.parameterProperty(track, index, property)));
      devices.push({ name, index, parameters: labels.flatMap((label, parameter) =>
        [min[parameter], max[parameter], values[parameter]].every(Number.isFinite)
          ? [{ index: parameter, name: label, value: values[parameter], min: min[parameter], max: max[parameter] }] : []) });
    }
    return devices;
  }
}
