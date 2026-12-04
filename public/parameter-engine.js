export function nextParameterLockDistance(steps, step, length) {
  for (let distance = 1; distance < length; distance++) {
    if (steps[(step + distance) % length]?.lock != null) return distance;
  }
  return 0;
}

export function parameterSlideDistance(steps, step, length, trigs) {
  const distance = nextParameterLockDistance(steps, step, length);
  const target = trigs?.[(step + distance) % length];
  // A queued intermediate cannot anticipate a destination trig that may be skipped.
  if (target && target.condition !== "none" &&
      (target.condition !== "probability" || target.probability < 100)) return 0;
  return distance;
}

// Host-independent playback. Adapters supply synchronous normalization and a
// write result for due events. A successful write is never a device observation.
export class ParameterEngine {
  constructor(adapter) {
    this.adapter = adapter;
    this.parameters = new Map();
    this.sampleStart = 0;
  }

  register(id, address, baseline, { allowWithoutBaseline = false } = {}) {
    this.parameters.set(id, {
      address, baseline, allowWithoutBaseline, observed: null, desired: null, lastSent: null,
      modified: false, suspended: false, slide: null, sampledPosition: null
    });
  }

  getState(id) {
    const state = this.parameters.get(id);
    return state ? { ...state, slide: state.slide && { ...state.slide } } : null;
  }

  unregister(id) {
    this.parameters.delete(id);
  }

  observe(id, observation) {
    const state = this.parameters.get(id);
    if (!state) return;
    state.observed = observation;
    if (observation?.value !== state.lastSent) state.lastSent = null;
  }

  updateBaseline(id, value) {
    const state = this.parameters.get(id);
    if (!state || state.baseline === value) return;
    state.baseline = value;
    state.lastSent = null;
  }

  observeDefault(id, value) {
    const state = this.parameters.get(id);
    if (!state) return;
    this.observe(id, { value, source: "device" });
    state.baseline = value;
    state.modified = false;
  }

  rebase(id, address, value) {
    const state = this.parameters.get(id);
    state.address = address;
    state.baseline = value;
    if (state.lastSent === value) state.modified = false;
  }

  cancel(id) {
    const state = this.parameters.get(id);
    if (state) state.slide = null;
  }

  suspend(id) {
    const state = this.parameters.get(id);
    if (!state) return;
    state.slide = null;
    state.observed = null;
    state.lastSent = null;
    state.suspended = true;
  }

  write(id, raw, kind, timestamp, { force = false, context } = {}) {
    const state = this.parameters.get(id);
    if (!state || raw == null || state.suspended || (state.baseline == null && !state.allowWithoutBaseline)) return false;
    const value = this.adapter.normalize(raw, state.address);
    state.desired = value;
    // The G2 worker deduplicates completed writes. A queued slide can be dropped
    // and must never suppress a boundary or default with the same value.
    const g2Boundary = state.address?.adapter === "g2" && (kind === "boundary" || kind === "default");
    if (!force && !g2Boundary && state.lastSent === value) return true;
    if (!this.adapter.write(state.address, value, { kind, timestamp, ...context })) return false;
    state.lastSent = value;
    state.modified = value !== state.baseline;
    return true;
  }

  restore(id, timestamp) {
    const state = this.parameters.get(id);
    if (!state) return true;
    state.slide = null;
    if (!state.modified) return true;
    if (state.baseline == null) {
      state.modified = false;
      state.lastSent = null;
      return true;
    }
    return this.write(id, state.baseline, "restore", timestamp);
  }

  visit(id, { step, length, hasNote, position, positionAfter, steps, trigs, context }) {
    const state = this.parameters.get(id);
    if (!state || state.suspended || (state.baseline == null && !state.allowWithoutBaseline)) return;
    const source = steps[step];
    if (source?.lock == null) {
      if (state.slide && position >= state.slide.end) state.slide = null;
      if (state.slide) this.sampleParameter(id, state, position, context);
      else if (hasNote && state.baseline != null) this.write(id, state.baseline, "default", position, { context });
      return;
    }
    state.slide = null;
    const sent = this.write(id, source.lock, "boundary", position, { context });
    if (!source.slide || (!sent && state.address?.adapter === "live")) return;
    const distance = parameterSlideDistance(steps, step, length, trigs);
    if (!distance || state.suspended) return;
    const end = positionAfter(distance);
    if (end > position) {
      state.slide = { start: position, end, from: source.lock, to: steps[(step + distance) % length].lock };
      state.sampledPosition = position;
    }
  }

  sampleParameter(id, state, position, context) {
    const { slide } = state;
    if (!slide || position < state.sampledPosition || position <= slide.start || position >= slide.end) return;
    state.sampledPosition = position;
    const progress = (position - slide.start) / (slide.end - slide.start);
    this.write(id, slide.from + (slide.to - slide.from) * progress, "intermediate", position, { context });
  }

  sample(position) {
    const entries = [...this.parameters];
    for (let offset = 0; offset < entries.length; offset++) {
      const [id, state] = entries[(this.sampleStart + offset) % entries.length];
      this.sampleParameter(id, state, position);
    }
    this.sampleStart = entries.length ? (this.sampleStart + 1) % entries.length : 0;
  }
}
