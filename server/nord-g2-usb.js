import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

const MAX_TRANSFER = 32768;
const MAX_REPLIES = 64;
const TIMEOUT_MS = 3000;

export function g2Crc(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ ((crc & 0x8000) ? 0x1021 : 0)) & 0xffff;
    }
  }
  return crc;
}

export function g2Frame(scope, session, command, ...payload) {
  const bytes = Buffer.from([0, 0, 0x01, scope, session, command, ...payload, 0, 0]);
  bytes.writeUInt16BE(bytes.length, 0);
  bytes.writeUInt16BE(g2Crc(bytes.subarray(2, -2)), bytes.length - 2);
  return bytes;
}

function checkCrc(bytes) {
  if (bytes.length < 3 || bytes.readUInt16BE(bytes.length - 2) !== g2Crc(bytes.subarray(0, -2))) {
    throw new Error("The Nord G2 USB reply has an invalid checksum.");
  }
}

function assertSlot(slot) {
  if (!Number.isInteger(slot) || slot < 0 || slot > 3) throw new Error("Select Nord G2 slot A–D.");
}

// The transport is injected so the protocol can be tested without a USB device.
export class NordG2Usb {
  constructor(transport) {
    this.transport = transport;
  }

  async request(frame, matches) {
    await this.transport.write(frame);
    const deadline = Date.now() + TIMEOUT_MS;
    for (let index = 0; index < MAX_REPLIES && Date.now() < deadline; index++) {
      const { type, data } = await this.readReply(await this.transport.readInterrupt(), deadline);
      if (type === 2 && data[1] === 0x0c && data[3] === 0x7e) {
        throw new Error("The Nord G2 rejected the editor request.");
      }
      if (matches(type, data)) return data;
      this.notify(type, data);
    }
    throw new Error("The Nord G2 did not reply to the editor request.");
  }

  async readReply(header, deadline) {
    if (header.length !== 16) throw new Error("Invalid Nord G2 USB reply header.");
    const type = header[0] & 0x0f;
    let bytes;
    if (type === 1) {
      const size = header.readUInt16BE(1);
      if (size < 3 || size > MAX_TRANSFER) throw new Error("Invalid Nord G2 USB reply length.");
      bytes = Buffer.alloc(size);
      let offset = 0;
      for (let attempt = 0; offset < size && attempt < 16 && Date.now() < deadline; attempt++) {
        const part = await this.transport.readBulk(size - offset);
        if (part.length > size - offset) throw new Error("Invalid Nord G2 USB reply length.");
        offset += part.copy(bytes, offset);
      }
      if (offset !== size) throw new Error("Incomplete Nord G2 USB reply.");
    } else if (type === 2) {
      bytes = header.subarray(1, 1 + (header[0] >> 4));
    } else {
      throw new Error("Unsupported Nord G2 USB reply type.");
    }
    checkCrc(bytes);
    return { type, data: bytes.subarray(0, -2) };
  }

  notify(type, data) {
    const [format, scope, version, command, area, module, parameter, value, variation] = data;
    if (format !== 1) return;
    if (scope === 4 && version === 0x40 && command === 0x1f) {
      this.notifications?.({ rearm: true });
    } else if (type === 2 && (scope === 4 || scope === 0x0c) && version === 0x40 &&
      command === 0x38 && area < 4) {
      this.notifications?.({ slot: area, rearm: true });
    } else if (scope < 4 || (scope >= 8 && scope < 12)) {
      const slot = scope & 3;
      if (type === 2 && command === 0x40 && area <= 2 && module > 0 && value <= 127 && variation < 9) {
        this.notifications?.({ slot, version, area, module, parameter, value, variation });
      } else if (command === 0x21 || command === 0x3c || command === 0x44 || command === 0x6a) {
        this.notifications?.({ slot });
      }
    }
  }

  async setNotifications(enabled) {
    await this.request(g2Frame(0x2c, 0x41, 0x7d, enabled ? 0 : 1), (type, data) =>
      type === 2 && data[0] === 1 && data[1] === 0x0c && data[3] === 0x7f);
  }

  async pollNotification() {
    const header = await this.transport.readInterrupt(true);
    if (!header.length) return;
    const { type, data } = await this.readReply(header, Date.now() + TIMEOUT_MS);
    this.notify(type, data);
  }

  async patchVersion(slot) {
    assertSlot(slot);
    const reply = await this.request(g2Frame(0x2c, 0x41, 0x35, slot), (type, data) =>
      type === 2 && data.length >= 6 && data[0] === 1 && data[2] === 0x40 && data[3] === 0x36 && data[4] === slot);
    return reply[5];
  }

  async writeModuleParameter({ slot, version, area, module, parameter, variation }, value) {
    assertSlot(slot);
    const values = [[version, 63], [area, 2], [module, 127],
      [parameter, 126], [value, 127], [variation, 9]];
    if (module < 1 || values.some(([part, max]) => !Number.isInteger(part) || part < 0 || part > max)) {
      throw new Error("Invalid Nord G2 module parameter address or value.");
    }
    await this.transport.write(g2Frame(0x38 + slot, version, 0x40, area, module, parameter, value, variation));
  }

  async readPatch(slot) {
    const version = await this.patchVersion(slot);
    const reply = await this.request(g2Frame(0x28 + slot, version, 0x3c), (type, data) =>
      type === 1 && data.length > 23 && data[0] === 1 && data[1] === 0x08 + slot &&
      data[2] === version && data[3] === 0x21 && data[23] === 0x4a);
    return { version, sections: Buffer.concat([reply.subarray(3, 21), reply.subarray(23)]) };
  }
}

function openNordG2Helper(binary) {
  const child = spawn(binary, [], { stdio: ["pipe", "pipe", "ignore"] });
  const closed = new Promise((resolve) => child.once("close", resolve));
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let processError = null;
  let timedOut = false;
  child.on("error", (error) => { processError = error; });
  child.stdin.on("error", (error) => { processError = error; });

  async function run(operation) {
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, 8000);
    try {
      return await operation();
    } finally {
      clearTimeout(timer);
    }
  }

  async function readLine() {
    const { value } = await lines.next();
    if (processError) throw processError;
    if (!value) throw new Error(timedOut
      ? "Timed out waiting for the Nord G2 editor reply."
      : "Nord G2 USB helper disconnected.");
    if (value.startsWith("error ")) {
      const code = value.slice(6);
      const detail = {
        missing: "Connect the Nord G2 by USB.",
        multiple: "Connect only one Nord G2 for USB discovery.",
        e00002c5: "The Nord G2 USB interface is in use. Close the other G2 editor before connecting.",
        e0004051: "Timed out reading patch data from the Nord G2 USB interface."
      };
      const error = new Error(detail[code] || `Nord G2 USB error ${code}.`);
      if (code === "e00002c5") error.code = "G2_USB_BUSY";
      throw error;
    }
    return value;
  }

  async function command(request) {
    try {
      child.stdin.write(`${request}\n`);
      const reply = await readLine();
      if (reply === "ok" || reply === "ok ") return Buffer.alloc(0);
      if (/^ok (?:[0-9a-f]{2})+$/.test(reply)) return Buffer.from(reply.slice(3), "hex");
      throw new Error("Invalid reply from the Nord G2 USB helper.");
    } catch (error) {
      processError = error;
      child.kill();
      throw error;
    }
  }

  const usb = new NordG2Usb({
    write: (bytes) => command(`w ${bytes.toString("hex")}`),
    readInterrupt: (poll) => command(poll ? "p" : "i"),
    readBulk: (size) => command(`b ${size}`)
  });
  let opened = false;
  const ready = run(async () => {
    if (await readLine() !== "ready") throw new Error("The Nord G2 USB helper could not open the device.");
    opened = true;
  });
  return {
    ready, closed,
    get opened() { return opened; },
    run(operation) { return run(() => operation(usb)); },
    close() {
      child.stdin.end();
      return closed;
    },
    error: () => processError
  };
}

export async function withNordG2Usb(binary, operation) {
  const helper = openNordG2Helper(binary);
  try {
    await helper.ready;
    return await helper.run(operation);
  } finally {
    await helper.close();
  }
}

export function createNordG2Connection(binary, onDisconnect) {
  let session;

  return {
    get connected() { return !!session?.opened; },
    async open() {
      if (session) return session.ready;
      const helper = openNordG2Helper(binary);
      session = helper;
      try {
        await helper.ready;
      } catch (error) {
        if (session === helper) session = undefined;
        await helper.close();
        throw error;
      }
      void helper.closed.then(() => {
        if (session !== helper) return;
        session = undefined;
        onDisconnect(helper.error());
      });
    },
    async run(operation) {
      const helper = session;
      if (!helper) throw new Error("Choose Connect G2 to open the USB connection.");
      if (!helper.opened) await helper.ready;
      return helper.run(operation);
    },
    async close() {
      const helper = session;
      session = undefined;
      await helper?.close();
    }
  };
}
