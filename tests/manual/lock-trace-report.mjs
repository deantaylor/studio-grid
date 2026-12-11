import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";

export async function readLockTrace(file) {
  const prefix = "[lock-trace] ";
  const events = [];
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (line.startsWith(prefix)) events.push(JSON.parse(line.slice(prefix.length)));
  }
  if (!events.length) throw new Error("No lock trace records found.");
  return events;
}

function stats(values) {
  if (!values.length) return null;
  const ordered = values.toSorted((a, b) => a - b);
  const percentile = (fraction) => Number(ordered[Math.ceil(ordered.length * fraction) - 1].toFixed(2));
  return { count: values.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: percentile(1) };
}

function noteReport(events, writes, { lanes, samples, budgetMs }) {
  const notes = new Map();
  for (const { stage, kind, occurrenceId, targetAtMs } of events) {
    if (kind !== "note_on" || !occurrenceId || !Number.isFinite(targetAtMs)) continue;
    if (stage !== "resolved" && stage !== "midi-submit") continue;
    if (!notes.has(occurrenceId)) notes.set(occurrenceId, { at: Infinity, writes: new Map(), failed: false });
    const note = notes.get(occurrenceId);
    if (stage === "midi-submit") note.at = Math.min(note.at, targetAtMs);
  }
  for (const write of writes) {
    if (write.kind !== "boundary") continue;
    const note = notes.get(write.pairedOccurrenceId ?? write.occurrenceId);
    if (!note) continue;
    if (write.failed || write.skipped) note.failed = true;
    if (write.complete) note.writes.set(write.key, Math.max(write.atMs, note.writes.get(write.key) ?? -Infinity));
  }
  const offsets = [];
  const problems = { noMidi: 0, incomplete: 0, failed: 0, late: 0 };
  for (const note of notes.values()) {
    if (!Number.isFinite(note.at)) problems.noMidi++;
    if (note.writes.size !== lanes) problems.incomplete++;
    if (note.failed) problems.failed++;
    if (!Number.isFinite(note.at) || note.writes.size !== lanes || note.failed) continue;
    const offset = Math.max(...note.writes.values()) - note.at;
    offsets.push(offset);
    if (offset > budgetMs) problems.late++;
  }
  return {
    passed: notes.size >= samples && Object.values(problems).every((count) => count === 0),
    expectedNotes: notes.size,
    problems,
    lastWriteRelativeToNoteMs: stats(offsets)
  };
}

function slideReport(writes, { lanes, samples, budgetMs }) {
  const previous = new Map();
  const gaps = new Map();
  for (const write of writes) {
    if (!write.complete) continue;
    if (write.kind !== "intermediate") {
      previous.delete(write.key);
      continue;
    }
    if (!gaps.has(write.key)) gaps.set(write.key, []);
    if (previous.has(write.key)) gaps.get(write.key).push(write.atMs - previous.get(write.key));
    previous.set(write.key, write.atMs);
  }
  const failedWrites = writes.filter(({ failed, kind }) => failed && kind === "intermediate").length;
  return {
    passed: !failedWrites && gaps.size === lanes &&
      [...gaps.values()].every((values) => values.length >= samples && values.every((gap) => gap <= budgetMs)),
    failedWrites,
    gapMsByAddress: Object.fromEntries([...gaps].map(([key, values]) => [key, stats(values)]))
  };
}

export function checkLockTrace(events, options) {
  const { adapter, mode } = options;
  const sorted = events.toSorted((a, b) => (a.atMs ?? 0) - (b.atMs ?? 0));
  const writes = [];
  const starts = new Map();
  const queued = new Map();
  const queueTimes = [];
  const writeTimes = [];
  const skips = {};
  const dropped = events.reduce((count, event) => count + (event.stage === "trace-dropped" ? event.count : 0), 0);
  const start = adapter === "g2" ? "g2-write-start" : "live-write-submit";
  for (const event of sorted) {
    const { stage, kind, atMs, address, occurrenceId, pairedOccurrenceId, value } = event;
    if (!stage.startsWith(`${adapter}-`) || address == null || !Number.isFinite(atMs)) continue;
    const key = JSON.stringify(address);
    const command = JSON.stringify([address, occurrenceId, kind, value]);
    const complete = stage === `${adapter}-write-complete`;
    const failed = stage === `${adapter}-write-failed`;
    const skip = ["g2-cancelled", "g2-superseded", "live-write-skipped"].includes(stage);
    if (stage === "g2-queued") queued.set(command, atMs);
    if (stage === start) {
      starts.set(command, atMs);
      if (queued.has(command)) queueTimes.push(atMs - queued.get(command));
      queued.delete(command);
    }
    if (skip) {
      const reason = event.reason || stage;
      skips[reason] = (skips[reason] ?? 0) + 1;
      queued.delete(command);
    }
    if (complete || failed) {
      if (starts.has(command)) writeTimes.push(atMs - starts.get(command));
      starts.delete(command);
    }
    if (complete || failed || skip) writes.push({ kind, atMs, key, occurrenceId, pairedOccurrenceId, complete, failed, skipped: skip });
  }
  const result = mode === "notes" ? noteReport(events, writes, options) : slideReport(writes, options);
  return {
    ...result,
    passed: result.passed && dropped === 0,
    dropped,
    skips,
    queueMs: stats(queueTimes),
    writeMs: stats(writeTimes)
  };
}
