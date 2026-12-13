import { describe, expect, it } from "vitest";
import type { ModuleEvent } from "./contracts";
import { ModuleEventBus } from "./event-bus";

describe("ModuleEventBus isolation and unsubscribe barrier", () => {
  it("isolates event payloads across subscribers and protects the publisher object", () => {
    const bus = new ModuleEventBus();
    const published: ModuleEvent = {
      eventId: "ev-1",
      topic: "kanban.card.moved",
      sourceModule: "core",
      timestamp: 1700000000,
      payload: {
        title: "original",
        nested: { column: "todo", labels: ["a", "b"] },
        bytes: new Uint8Array([1, 2, 3]),
      },
    };

    let secondSeen: ModuleEvent | null = null;
    bus.subscribe("mod-mutator", "kanban.*", (ev) => {
      ev.payload.title = "tampered";
      ev.payload.injected = "bad";
      const nested = ev.payload.nested as { column: string; labels: string[] };
      nested.column = "deleted";
      nested.labels.push("poison");
      (ev.payload.bytes as Uint8Array)[0] = 255;
    });
    bus.subscribe("mod-observer", "kanban.*", (ev) => {
      secondSeen = ev;
    });

    bus.publish(published);

    expect(secondSeen).not.toBeNull();
    expect(secondSeen!.payload).toEqual({
      title: "original",
      nested: { column: "todo", labels: ["a", "b"] },
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(published.payload).toEqual({
      title: "original",
      nested: { column: "todo", labels: ["a", "b"] },
      bytes: new Uint8Array([1, 2, 3]),
    });
  });

  it("stops delivery to subscribers unsubscribed during fan-out", () => {
    const bus = new ModuleEventBus();
    let unsubSecond: () => void = () => {};
    let secondCalls = 0;

    bus.subscribe("mod-first", "demo.*", () => {
      unsubSecond();
    });
    unsubSecond = bus.subscribe("mod-second", "demo.*", () => {
      secondCalls += 1;
    });

    bus.publish({
      topic: "demo.tick",
      sourceModule: "core",
      timestamp: 1700000001,
      payload: { ok: true },
    });
    expect(secondCalls).toBe(0);

    let thirdCalls = 0;
    bus.subscribe("mod-revoker", "demo.*", () => {
      bus.unsubscribeModule("mod-third");
    });
    bus.subscribe("mod-third", "demo.*", () => {
      thirdCalls += 1;
    });

    bus.publish({
      topic: "demo.tick",
      sourceModule: "core",
      timestamp: 1700000002,
      payload: { ok: true },
    });
    expect(thirdCalls).toBe(0);
  });

  it("isolates throwing subscriber mutations and errors from later subscribers", () => {
    const errors: Array<{ modId: string; topic: string }> = [];
    const bus = new ModuleEventBus((modId, topic) => {
      errors.push({ modId, topic });
    });

    let healthyPayload: Record<string, unknown> | null = null;
    bus.subscribe("mod-throws", "alert.*", (ev) => {
      ev.payload.status = "poisoned";
      throw new Error("boom");
    });
    bus.subscribe("mod-healthy", "alert.*", (ev) => {
      healthyPayload = ev.payload;
    });

    bus.publish({
      topic: "alert.fired",
      sourceModule: "core",
      timestamp: 1700000003,
      payload: { status: "clean" },
    });

    expect(errors).toEqual([{ modId: "mod-throws", topic: "alert.fired" }]);
    expect(healthyPayload).toEqual({ status: "clean" });
  });
});
