import { describe, expect, it } from "vitest";
import { SerialTaskQueue } from "./serial_task_queue";

describe("SerialTaskQueue", () => {
  it("preserves receive order when asynchronous handlers complete at different speeds", async () => {
    const queue = new SerialTaskQueue();
    const order: string[] = [];
    const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    await Promise.all([
      queue.enqueue(async () => {
        order.push("first:start");
        await delay(25);
        order.push("first:end");
      }),
      queue.enqueue(async () => {
        order.push("second:start");
        await delay(1);
        order.push("second:end");
      }),
      queue.enqueue(async () => {
        order.push("third:start");
        order.push("third:end");
      }),
    ]);

    expect(order).toEqual([
      "first:start", "first:end",
      "second:start", "second:end",
      "third:start", "third:end",
    ]);
  });

  it("continues processing after a rejected handler", async () => {
    const queue = new SerialTaskQueue();
    const order: number[] = [];

    const failed = queue.enqueue(async () => {
      order.push(1);
      throw new Error("injected handler failure");
    });
    const next = queue.enqueue(() => {
      order.push(2);
    });

    await expect(failed).rejects.toThrow("injected handler failure");
    await expect(next).resolves.toBeUndefined();
    expect(order).toEqual([1, 2]);
  });
});


describe("SerialTaskQueue capacity", () => {
  it("rejects overflow without losing queued work and recovers after draining", async () => {
    const queue = new SerialTaskQueue(2);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
    const order: number[] = [];
    const first = queue.enqueue(async () => { await firstGate; order.push(1); });
    const second = queue.enqueue(() => { order.push(2); });

    await expect(queue.enqueue(() => { order.push(3); })).rejects.toThrow(/capacity/);
    releaseFirst();
    await Promise.all([first, second]);
    await expect(queue.enqueue(() => { order.push(4); })).resolves.toBeUndefined();
    expect(order).toEqual([1, 2, 4]);
  });
});
