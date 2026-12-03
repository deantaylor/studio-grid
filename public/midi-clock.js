export const PPQN = 24;
export const STEP_LOOKAHEAD_MS = 32;
export const DEFAULT_G2_LOCK_LEAD_MS = 48;
export const DEFAULT_MAX_FOR_LIVE_LOCK_LEAD_MS = 40;
export const MAX_LOCK_LEAD_MS = 100;

export function isLiveLockLeadMs(value) {
  return Number.isFinite(value) && value >= 0 && value <= MAX_LOCK_LEAD_MS;
}

export function isG2LockLeadMs(value) {
  return Number.isInteger(value) && isLiveLockLeadMs(value);
}

export function stepLookaheadForLockLeadMs(lead) {
  return Math.max(STEP_LOOKAHEAD_MS, lead + 12);
}

const DISPLAY_WINDOW = PPQN * 4;
const DISPLAY_DEADBAND = 0.075;

export class ExternalMidiClock {
  constructor() {
    this.reset();
  }

  reset() {
    this.lastPulseMs = null;
    this.intervalMs = null;
    this.phaseMs = null;
    this.intervals = 0;
    this.displayBpm = null;
    this.displayCandidate = null;
    this.displayPulses = [];
    this.displayIndex = 0;
  }

  pulse(atMs) {
    if (this.lastPulseMs != null) atMs = Math.max(atMs, this.lastPulseMs);
    const observedMs = this.lastPulseMs == null ? null : atMs - this.lastPulseMs;
    if (this.intervalMs != null && observedMs > 4 * this.intervalMs) {
      const lastDisplay = this.displayBpm;
      this.reset();
      this.displayBpm = lastDisplay;
    }
    if (this.lastPulseMs != null && observedMs > 0) {
      this.intervals++;
      const interval = this.intervalMs ?? observedMs;
      const limit = interval * 0.25;
      const error = Math.max(-limit, Math.min(limit, observedMs - interval));
      this.intervalMs = interval + error * (this.intervals <= PPQN ? 0.2 : 0.05);
    }
    this.lastPulseMs = atMs;
    const predicted = this.phaseMs == null ? atMs : this.phaseMs + (this.intervalMs ?? 0);
    this.phaseMs = predicted + (atMs - predicted) * 0.15;

    const previous = this.displayPulses[this.displayIndex];
    this.displayPulses[this.displayIndex] = atMs;
    this.displayIndex = (this.displayIndex + 1) % DISPLAY_WINDOW;
    if (previous != null && atMs > previous && this.displayIndex % PPQN === 0) {
      // Fit the whole clock window so a late pulse at either end cannot move the readout by itself.
      const center = (DISPLAY_WINDOW - 1) / 2;
      let sum = 0;
      for (let i = 0; i < DISPLAY_WINDOW; i++) {
        sum += (i - center) * (this.displayPulses[(this.displayIndex + i) % DISPLAY_WINDOW] - atMs);
      }
      const tickMs = sum / (DISPLAY_WINDOW * (DISPLAY_WINDOW ** 2 - 1) / 12);
      const bpm = 60000 / (PPQN * tickMs);
      const rounded = Math.round(Math.max(20, Math.min(300, bpm)) * 10) / 10;
      if (this.displayBpm == null || (Math.abs(bpm - this.displayBpm) >= DISPLAY_DEADBAND &&
          this.displayCandidate === rounded)) {
        this.displayBpm = rounded;
      }
      this.displayCandidate = rounded;
    }
    return observedMs;
  }

  get ready() {
    return this.intervals >= PPQN;
  }
}
