export const LOCK_TRACE_BATCH = 128;

export class LockTrace {
  constructor(send, { now = () => performance.timeOrigin + performance.now(), limit = LOCK_TRACE_BATCH } = {}) {
    this.send = send;
    this.now = now;
    this.limit = limit;
    this.records = [];
    this.dropped = 0;
    this.timer = null;
  }

  record(stage, fields) {
    if (this.records.length < this.limit) this.records.push({ stage, atMs: this.now(), ...fields });
    else this.dropped++;
    if (this.timer !== null) return;
    this.timer = setTimeout(() => this.flush(), 100);
    this.timer?.unref?.();
  }

  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    const records = this.records;
    const dropped = this.dropped;
    this.records = [];
    this.dropped = 0;
    if ((records.length || dropped) && this.send(records, dropped) === false) this.dropped += records.length + dropped;
  }
}
