import { expect, it } from "vitest";
import { ModuleEventBus } from "./event-bus";

it("preserves collection and typed array values in EventBus delivery", () => {
  const errors: unknown[] = [];
  const bus = new ModuleEventBus((_moduleId, _topic, error) => errors.push(error));
  const published = {
    values: new Int16Array([1, 2]),
    map: new Map([["score", { value: 7 }]]),
    set: new Set(["a"]),
    date: new Date(0),
    bytes: new Uint8Array([3, 4]),
  };
  const received: Record<string, unknown>[] = [];
  bus.subscribe("first", "demo.*", ({ payload }) => {
    received.push(payload);
    (payload.values as Int16Array)[0] = 9;
    (payload.map as Map<string, { value: number }>).get("score")!.value = 99;
    (payload.set as Set<string>).add("b");
    (payload.date as Date).setTime(1000);
    (payload.bytes as Uint8Array)[0] = 9;
  });
  bus.subscribe("second", "demo.*", ({ payload }) => received.push(payload));
  bus.publish({ topic: "demo.tick", sourceModule: "core", timestamp: 1, payload: published });

  expect(received).toHaveLength(2);
  expect(received[1].values).toBeInstanceOf(Int16Array);
  expect(received[1].map).toBeInstanceOf(Map);
  expect(received[1].set).toBeInstanceOf(Set);
  expect(errors).toEqual([]);
  expect(received[0]).toEqual({
    values: new Int16Array([9, 2]), map: new Map([["score", { value: 99 }]]),
    set: new Set(["a", "b"]), date: new Date(1000), bytes: new Uint8Array([9, 4]),
  });
  const original = {
    values: new Int16Array([1, 2]), map: new Map([["score", { value: 7 }]]),
    set: new Set(["a"]), date: new Date(0), bytes: new Uint8Array([3, 4]),
  };
  expect(received[1]).toEqual(original);
  expect(published).toEqual(original);
});

const typedArrays = [
  new Int8Array([-1, 2]), new Uint8ClampedArray([1, 255]),
  new Int16Array([-123, 456]), new Uint16Array([123, 456]),
  new Int32Array([-123, 456]), new Uint32Array([123, 456]),
  new Float32Array([1.5, 2.5]), new Float64Array([1.25, 2.75]),
  new BigInt64Array([-1n, 2n]), new BigUint64Array([1n, 2n]),
];

it.each(typedArrays.map((value) => [value.constructor.name, value] as const))(
  "preserves %s values",
  (_name, value) => {
    const bus = new ModuleEventBus();
    const received: unknown[] = [];
    bus.subscribe("one", "demo.*", ({ payload }) => received.push(payload.values));
    bus.subscribe("two", "demo.*", ({ payload }) => received.push(payload.values));
    bus.publish({ topic: "demo.values", sourceModule: "core", timestamp: 1, payload: { values: value } });
    expect(received).toHaveLength(2);
    for (const entry of received) {
      expect(entry).toBeInstanceOf(value.constructor);
      expect(entry).toEqual(value);
      expect(entry).not.toBe(value);
      expect((entry as typeof value).buffer).not.toBe(value.buffer);
    }
    expect((received[0] as typeof value).buffer).not.toBe((received[1] as typeof value).buffer);
  },
);
