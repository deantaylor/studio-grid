export function beatDurationMs(bpm) {
  return 60000 / bpm;
}

export function animationPhase(beat, period) {
  const phase = beat / period;
  return phase - Math.floor(phase);
}

export function noteChainSweepTiming(length, beatMs) {
  return {
    sweepMs: Math.min(0.82, 0.2 + 0.044 * length) * beatMs,
    holdMs: 0.14 * beatMs,
    fadeMs: 0.72 * beatMs
  };
}
