import dgram from "node:dgram";

export class MaxForLiveBridge {
  constructor(port = 11002) {
    this.port = port;
    this.socket = dgram.createSocket("udp4");
    this.pending = new Map();
    this.next = 0;
    this.socket.on("message", (bytes, remote) => {
      if (remote.address !== "127.0.0.1" || remote.port !== this.port) return;
      let reply;
      try { reply = JSON.parse(bytes.toString("utf8")); } catch { return; }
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

  async connect() {
    await new Promise((resolve, reject) => {
      this.socket.once("error", reject);
      this.socket.bind(0, "127.0.0.1", () => {
        this.socket.off("error", reject);
        resolve();
      });
    });
    // Live may still be starting the device when Connect is clicked. Only
    // retry the read-only handshake, so a temporary write is never repeated.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const details = await this.request("hello", {}, 1400);
        if (details?.protocol !== 1) throw new Error("The Studio Grid Bridge version is incompatible.");
        return "1";
      } catch (error) {
        if (error.code !== "ETIMEDOUT" || attempt === 2) throw error;
      }
    }
  }

  request(op, args = {}, timeout = 4200) {
    if (this.closed) throw new Error("The Max for Live bridge is disconnected.");
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error("Studio Grid Bridge did not reply. Check that the device in Live says Listening on localhost.");
        error.code = "ETIMEDOUT";
        this.finish(id, error);
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, op, ...args }), this.port, "127.0.0.1", (error) => {
        if (error) this.finish(id, error);
      });
    });
  }

  tracks() { return this.request("tracks"); }

  devices(track) { return this.request("devices", { track }); }

  testParameter({ track, device, parameter, value }) {
    return this.request("test", { track, device, parameter, value });
  }

  close(error = new Error("The Max for Live bridge disconnected.")) {
    if (this.closed) return;
    this.closed = true;
    for (const id of this.pending.keys()) this.finish(id, error);
    try { this.socket.close(); } catch { /* The socket may not have bound. */ }
  }
}
