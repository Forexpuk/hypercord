/** Serializes async work while recovering after failures and bounding queued work. */
export class SerialTaskQueue {
  private tail: Promise<void> = Promise.resolve();
  private pending = 0;

  constructor(private readonly maxPending = 256) {
    if (!Number.isSafeInteger(maxPending) || maxPending < 1) {
      throw new Error("SerialTaskQueue capacity must be a positive safe integer.");
    }
  }

  enqueue<T>(task: () => T | Promise<T>): Promise<T> {
    if (this.pending >= this.maxPending) {
      return Promise.reject(new Error("SerialTaskQueue capacity exceeded."));
    }
    this.pending++;
    const result = this.tail.then(task);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    ).finally(() => {
      this.pending--;
    });
    return result;
  }
}
