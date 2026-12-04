// aalink exposes the current beat but has no timeAtBeat method. Timestamp the
// beat read with the same monotonic clock that Studio Grid uses for MIDI.
export function sampleLinkClock(link, now = () => performance.timeOrigin + performance.now()) {
  const bpm = link.tempo;
  const before = now();
  const beat = link.beat;
  const after = now();
  if (!Number.isFinite(beat) || !Number.isFinite(bpm) || bpm <= 0 ||
      after - before > 2 || link.tempo !== bpm) return null;
  return { beat, bpm, atMs: (before + after) / 2 };
}

export function nextLinkBoundary(sample, quantum, leadMs) {
  const earliestBeat = sample.beat + leadMs * sample.bpm / 60000;
  return Math.ceil(earliestBeat / quantum) * quantum;
}

export function linkTimeAtBeat(sample, beat) {
  return sample.atMs + (beat - sample.beat) * 60000 / sample.bpm;
}

export function linkBeatAtTime(sample, atMs) {
  return sample.beat + (atMs - sample.atMs) * sample.bpm / 60000;
}
