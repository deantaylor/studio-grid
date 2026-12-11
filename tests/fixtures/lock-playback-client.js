import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import WebSocket from "ws";
import { PPQN, stepLookaheadForLockLeadMs } from "../../public/midi-clock.js";

export const now = () => performance.timeOrigin + performance.now();
const waitUntil = (at) => delay(Math.max(0, Math.ceil(at - now())));

export async function waitFor(get, description) {
  const end = performance.now() + 4000;
  while (performance.now() < end) {
    const result = await get();
    if (result) return result;
    await delay(5);
  }
  assert.fail(`Timed out waiting for ${description}`);
}

export async function openClient(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}`, { origin: `http://127.0.0.1:${port}` });
  const messages = [];
  socket.on("message", (bytes) => messages.push({ ...JSON.parse(bytes), receivedAt: now() }));
  await once(socket, "open");
  return {
    socket,
    messages,
    send(type, fields) { socket.send(JSON.stringify({ type, ...fields })); },
    wait(type, predicate = () => true) {
      return waitFor(() => messages.find((message) => message.type === type && predicate(message)), type);
    }
  };
}

export async function play(client, steps, bpm, requestId, leadMs) {
  const { send, wait } = client;
  send("transport", { action: "start", source: "internal", requestId });
  const { generation } = await wait("transport_ack", (reply) => reply.requestId === requestId && reply.running);
  const intervalMs = 60000 / (bpm * PPQN);
  const lookahead = stepLookaheadForLockLeadMs(leadMs) - 5;
  const firstAt = now() + lookahead + 25;
  for (let step = 0; step < steps; step++) {
    const tick = step * PPQN / 4;
    const atMs = firstAt + tick * intervalMs;
    // Match the renderer's two messages: prepare ahead of the boundary, then present on the pulse.
    await waitUntil(atMs - lookahead);
    const pulse = { source: "internal", tick, atMs, intervalMs };
    send("prepare_step", pulse);
    await waitUntil(atMs);
    send("clockTicks", pulse);
  }
  return { generation, firstAt };
}

export function playedNotes(messages, generation, page) {
  return messages.filter((message) => message.type === "events" && message.generation === generation)
    .flatMap(({ clock, events, receivedAt }) => events.filter((event) => event.type === "note_on" && event.page === page)
      .map((event) => ({
        triggerTick: event.triggerTick,
        at: clock.atMs + (event.tick - clock.tick) * clock.tickMs + event.offsetMs,
        receivedAt
      })));
}
