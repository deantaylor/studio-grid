export class AudioEventScheduler {
  constructor(timeProvider, { lookaheadMs = 15, scheduleAheadMs = 150, commitLeadMs = 20 } = {}) {
    this.timeProvider = timeProvider;
    this.lookaheadMs = lookaheadMs;
    this.scheduleAheadSec = scheduleAheadMs / 1000;
    this.commitLeadSec = commitLeadMs / 1000;
    this.queue = [];
    this.resolveTickTime = null;
    this.timer = null;
    this.scheduleFn = null;
  }

  setTimeProvider(provider) {
    this.timeProvider = provider;
  }

  setTickTimeResolver(resolver) {
    this.resolveTickTime = resolver;
  }

  enqueue(events, clock) {
    if (!Array.isArray(events) || !events.length) return;
    events.forEach((evt) => {
      if (!evt || typeof evt.tick !== "number") return;
      this.queue.push({ ...evt, clock });
    });
  }

  removeParameterSteps(page) {
    this.queue = this.queue.filter((evt) => evt.type !== "parameter_step" || (page != null && evt.page !== page));
  }

  cancelTracks(pages, tick) {
    const before = this.queue.length;
    this.queue = this.queue.filter((event) => {
      if ((!pages.includes(event.page) && !pages.includes(event.pairedPage)) ||
          (event.type === "note_off" && event.timing?.onTime != null)) return true;
      const offsetTicks = event.clock?.tickMs ? (event.offsetMs || 0) / event.clock.tickMs : 0;
      return event.tick + offsetTicks < tick;
    });
    return before - this.queue.length;
  }

  clear() {
    this.queue = [];
  }

  start(scheduleFn, afterTick = null) {
    this.scheduleFn = scheduleFn;
    this.afterTick = afterTick;
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), this.lookaheadMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  nowSec() {
    if (!this.timeProvider) return null;
    if (typeof this.timeProvider === "function") return this.timeProvider();
    if (typeof this.timeProvider.currentTime === "number") return this.timeProvider.currentTime;
    return null;
  }

  tick() {
    if (!this.scheduleFn || !this.resolveTickTime) return;
    const now = this.nowSec();
    if (!Number.isFinite(now)) return;
    const horizon = now + this.scheduleAheadSec;
    const commitHorizon = now + this.commitLeadSec;
    const nextQueue = [];
    const ready = [];
    this.queue.forEach((evt) => {
      const baseTime = this.resolveTickTime(evt.tick, evt.clock);
      if (!Number.isFinite(baseTime)) {
        nextQueue.push(evt);
        return;
      }
      const targetTime = baseTime + (Number(evt.offsetMs) || 0) / 1000;
      // Keep sequenced messages editable until the same cutoff, then submit in time order.
      const deadline = evt.clock || evt.type === "parameter_step" ? commitHorizon : horizon;
      if (targetTime <= deadline) {
        ready.push({ evt, targetTime });
      } else {
        nextQueue.push(evt);
      }
    });
    this.queue = nextQueue;
    ready.sort((a, b) => a.targetTime - b.targetTime);
    ready.forEach(({ evt, targetTime }) => this.scheduleFn(evt, targetTime));
    this.afterTick?.();
  }
}
