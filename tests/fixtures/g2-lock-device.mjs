#!/usr/bin/env node
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import console from "node:console";
import { appendFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { g2Crc } from "../../server/nord-g2-usb.js";

const baseline = [30, 40, 50, 60, 0];
const tracks = Number(process.env.STUDIO_GRID_TEST_G2_TRACKS ?? 1);
const latencyMs = Number(process.env.STUDIO_GRID_TEST_G2_LATENCY_MS ?? 2);
const values = Array.from({ length: tracks }, () => [...baseline]);
const replies = [];
let bulk;

function section(type, fields) {
  const data = [];
  let bit = 0;
  for (const [value, width] of fields) {
    for (let shift = width - 1; shift >= 0; shift--, bit++) {
      data[bit >> 3] ??= 0;
      data[bit >> 3] |= ((value >> shift) & 1) << (7 - (bit & 7));
    }
  }
  return Buffer.from([type, data.length >> 8, data.length & 255, ...data]);
}

function checksum(payload) {
  const frame = Buffer.concat([Buffer.from(payload), Buffer.alloc(2)]);
  frame.writeUInt16BE(g2Crc(frame.subarray(0, -2)), frame.length - 2);
  return frame;
}

function notify(payload) {
  const reply = checksum(payload);
  const header = Buffer.alloc(16);
  header[0] = (reply.length << 4) | 2;
  reply.copy(header, 1);
  replies.push(header);
}

async function write(frame) {
  assert.equal(frame.readUInt16BE(), frame.length);
  assert.equal(frame.readUInt16BE(frame.length - 2), g2Crc(frame.subarray(2, -2)));
  const [format, scope, version, command, area, module, lane, value, variation] = frame.subarray(2, -2);
  assert.equal(format, 1);
  if (command === 0x7d) {
    notify([1, 0x0c, 0, 0x7f]);
  } else if (command === 0x35) {
    assert.equal(area, 0, "the benchmark uses G2 slot A");
    notify([1, 0x0c, 0x40, 0x36, 0, 1]);
  } else if (command === 0x3c) {
    assert.deepEqual([scope, version], [0x28, 1]);
    bulk = checksum(Buffer.concat([
      Buffer.from([1, 8, 1]),
      section(0x21, [[0, 32], [0, 32], [0, 32], [0, 24]]),
      Buffer.alloc(2),
      section(0x4a, [[1, 2], [tracks, 8], ...values.flatMap((_, track) =>
        [[19, 8], [track + 3, 8], [0, 30], [0, 4]])]),
      section(0x4d, [[1, 2], [tracks, 8], [1, 8], ...values.flatMap((entries, track) =>
        [[track + 3, 8], [5, 7], [0, 8], ...entries.map((entry) => [entry, 7])])])
    ]));
    const header = Buffer.alloc(16);
    header[0] = 1;
    header.writeUInt16BE(bulk.length, 1);
    replies.push(header);
  } else {
    assert.deepEqual([scope, version, command, area, variation], [0x38, 1, 0x40, 1, 0]);
    const track = module - 3;
    assert.ok(values[track] && lane < 4 && value <= 127);
    await delay(latencyMs);
    values[track][lane] = value;
    appendFileSync(process.env.STUDIO_GRID_TEST_G2_LOG, JSON.stringify({
      at: performance.timeOrigin + performance.now(), track, lane, value
    }) + "\n");
  }
}

console.log("ready");
for await (const command of createInterface({ input: process.stdin })) {
  let response;
  if (command.startsWith("w ")) {
    await write(Buffer.from(command.slice(2), "hex"));
  } else if (command.startsWith("b ")) {
    assert.equal(Number(command.slice(2)), bulk.length);
    response = bulk;
    bulk = undefined;
  } else {
    assert.ok(command === "p" || command === "i");
    response = replies.shift();
    if (command === "i") assert.ok(response, "missing G2 reply");
  }
  console.log(response ? `ok ${response.toString("hex")}` : "ok");
}
