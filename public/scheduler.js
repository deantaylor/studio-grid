export class AudioEventScheduler {
  constructor(timeProvider, { lookaheadMs = 15, scheduleAheadMs = 150 } = {}) {
    this.timeProvider = timeProvider;
    this.lookaheadMs = lookaheadMs;
    this.scheduleAheadSec = scheduleAheadMs / 1000;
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

  enqueue(events) {
    if (!Array.isArray(events) || !events.length) return;
    events.forEach((evt) => {
      if (!evt || typeof evt.tick !== "number") return;
      this.queue.push({ ...evt });
    });
  }

  removeParameterSteps(page) {
    this.queue = this.queue.filter((evt) => evt.type !== "parameter_step" || (page != null && evt.page !== page));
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
    const nextQueue = [];
    this.queue.forEach((evt) => {
      const baseTime = this.resolveTickTime(evt.tick);
      if (!Number.isFinite(baseTime)) {
        nextQueue.push(evt);
        return;
      }
      const targetTime = baseTime + (Number(evt.offsetMs) || 0) / 1000;
      const dueNow = evt.type === "parameter_step" || (evt.type === "note_on" && evt.noteStep);
      const deadline = dueNow ? now : horizon;
      if (targetTime <= deadline && !(evt.noteStep && baseTime > now)) {
        this.scheduleFn(evt, targetTime);
      } else {
        nextQueue.push(evt);
      }
    });
    this.queue = nextQueue;
    this.afterTick?.();
  }
}
