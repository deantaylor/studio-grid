import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import console from "node:console";
import process from "node:process";

const file = process.argv[2];
if (!file) {
  console.error("Usage: node tests/manual/summarize-lock-trace.mjs <studio-grid.log>");
  process.exit(1);
}

const prefix = "[lock-trace] ";
const events = [];
for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
  if (line.startsWith(prefix)) events.push(JSON.parse(line.slice(prefix.length)));
}
if (!events.length) throw new Error("No lock trace records found.");

const noteTargets = new Map();
const plannedNotes = new Map();
const midiPorts = new Map();
const lockWrites = [];
const counts = {};
for (const event of events) {
  const { stage, kind, occurrenceId, targetAtMs, port } = event;
  counts[stage] = (counts[stage] || 0) + (stage === "trace-dropped" ? event.count : 1);
  if (stage === "resolved" && kind === "note_on") {
    plannedNotes.set(occurrenceId, Math.min(targetAtMs, plannedNotes.get(occurrenceId) ?? Infinity));
  }
  if (stage === "midi-submit") {
    if (kind === "note_on") noteTargets.set(occurrenceId, Math.min(targetAtMs, noteTargets.get(occurrenceId) ?? Infinity));
    if (port && Number.isFinite(targetAtMs) && Number.isFinite(event.bytes)) {
      if (!midiPorts.has(port)) midiPorts.set(port, []);
      midiPorts.get(port).push(event);
    }
    if (kind === "parameter_step") lockWrites.push(["midi lock timestamp vs note", event, targetAtMs]);
    else if (event.adapter === "g1") lockWrites.push(["G1 lock timestamp vs note", event, targetAtMs]);
  } else if (["g2-write-start", "g2-write-complete", "live-write-submit", "live-write-complete",
    "osc-submit", "osc-send-complete"].includes(stage)) {
    lockWrites.push([`${stage} vs note`, event, event.atMs]);
  }
}

const timing = new Map();
const g2LastWrite = new Map();
const g2Incomplete = new Set();
for (const [label, event, atMs] of lockWrites) {
  const noteId = event.pairedOccurrenceId ?? event.occurrenceId;
  const noteAt = noteTargets.get(noteId);
  if (!Number.isFinite(noteAt) || !Number.isFinite(atMs)) continue;
  if (!timing.has(label)) timing.set(label, []);
  timing.get(label).push(atMs - noteAt);
  if (event.stage === "g2-write-complete" && event.kind !== "intermediate") {
    g2LastWrite.set(noteId, Math.max(atMs - noteAt, g2LastWrite.get(noteId) ?? -Infinity));
  }
}
for (const event of events) {
  if (event.kind === "intermediate" || !["g2-write-failed", "g2-superseded", "g2-cancelled"].includes(event.stage)) continue;
  const noteId = event.pairedOccurrenceId ?? event.occurrenceId;
  if (noteTargets.has(noteId)) g2Incomplete.add(noteId);
}
timing.set("last G2 write vs note", [...g2LastWrite].filter(([id]) => !g2Incomplete.has(id)).map(([, offset]) => offset));
timing.set("scheduled note vs planned note", [...noteTargets].flatMap(([id, at]) =>
  plannedNotes.has(id) ? [at - plannedNotes.get(id)] : []));

function stats(values) {
  const ordered = values.toSorted((a, b) => a - b);
  const percentile = (fraction) => Number(ordered[Math.ceil(ordered.length * fraction) - 1].toFixed(2));
  return { count: values.length, late: values.filter((value) => value > 0).length,
    p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
}

function burstBytes(messages) {
  const sorted = messages.toSorted((a, b) => a.targetAtMs - b.targetAtMs);
  let start = 0;
  let bytes = 0;
  let max = 0;
  for (const [index, event] of sorted.entries()) {
    bytes += event.bytes;
    while (start < index && event.targetAtMs - sorted[start].targetAtMs >= 10) bytes -= sorted[start++].bytes;
    max = Math.max(max, bytes);
  }
  return max;
}

console.log(JSON.stringify({
  counts,
  incompleteG2Batches: g2Incomplete.size,
  timingMs: Object.fromEntries([...timing].filter(([, values]) => values.length).map(([label, values]) => [label, stats(values)])),
  midiPorts: Object.fromEntries([...midiPorts].map(([port, messages]) => [port, { messages: messages.length, peakBytesIn10Ms: burstBytes(messages) }]))
}, null, 2));
