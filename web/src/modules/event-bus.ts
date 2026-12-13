import type { ModuleEvent } from "./contracts";

interface Subscription {
  id: number;
  moduleId: string;
  pattern: string;
  handler: (event: ModuleEvent) => void;
}

function matchTopicPattern(pattern: string, topic: string): boolean {
  if (pattern === "*" || pattern === topic) return true;
  if (pattern.endsWith(".*")) {
    return topic.startsWith(pattern.slice(0, -1));
  }
  return false;
}

const MAX_EVENT_CLONE_DEPTH = 32;

const EVENT_TYPED_ARRAY_TYPES = [
  Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
  Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array,
] as const;

function cloneEventValue(
  value: unknown,
  seen = new WeakMap<object, unknown>(),
  depth = 0,
): unknown {
  if (typeof value === "function" || typeof value === "symbol") {
    throw new TypeError("Unsupported module event value");
  }
  if (value === null || typeof value !== "object") return value;
  if (seen.has(value)) return seen.get(value);
  if (depth >= MAX_EVENT_CLONE_DEPTH) {
    throw new RangeError("Module event payload exceeds supported nesting depth");
  }
  const prototype = Object.getPrototypeOf(value);
  if (value instanceof Date && prototype === Date.prototype) {
    const out = new Date(value.getTime());
    seen.set(value, out);
    return out;
  }
  if (value instanceof ArrayBuffer && prototype === ArrayBuffer.prototype) {
    const out = value.slice(0);
    seen.set(value, out);
    return out;
  }
  if (ArrayBuffer.isView(value)) {
    const type = EVENT_TYPED_ARRAY_TYPES.find((candidate) => prototype === candidate.prototype);
    const isDataView = prototype === DataView.prototype;
    if ((!type && !isDataView) || !(value.buffer instanceof ArrayBuffer)) {
      throw new TypeError("Unsupported module event buffer view");
    }
    const buffer = cloneEventValue(value.buffer, seen, depth) as ArrayBuffer;
    const out = type
      ? new type(buffer, value.byteOffset, value.byteLength / type.BYTES_PER_ELEMENT)
      : new DataView(buffer, value.byteOffset, value.byteLength);
    seen.set(value, out);
    return out;
  }
  if (value instanceof RegExp && prototype === RegExp.prototype) {
    if (typeof value.lastIndex !== "number") {
      throw new TypeError("Unsupported module event regular expression state");
    }
    const out = new RegExp(value.source, value.flags);
    out.lastIndex = value.lastIndex;
    seen.set(value, out);
    return out;
  }
  if (value instanceof Map && prototype === Map.prototype) {
    const out = new Map<unknown, unknown>();
    seen.set(value, out);
    for (const [key, entry] of value) {
      out.set(cloneEventValue(key, seen, depth + 1), cloneEventValue(entry, seen, depth + 1));
    }
    return out;
  }
  if (value instanceof Set && prototype === Set.prototype) {
    const out = new Set<unknown>();
    seen.set(value, out);
    for (const entry of value) {
      out.add(cloneEventValue(entry, seen, depth + 1));
    }
    return out;
  }
  if (Array.isArray(value) && prototype === Array.prototype) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out.push(cloneEventValue(value[i], seen, depth + 1));
    }
    return out;
  }
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("Unsupported module event object");
  }
  const out: Record<string, unknown> = Object.create(prototype);
  seen.set(value, out);
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    Object.defineProperty(out, k, {
      value: cloneEventValue(v, seen, depth + 1),
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return out;
}

/** Snapshot plain event data; unsupported values are rejected before delivery. */
export function snapshotEventPayload(payload: Record<string, unknown>): Record<string, unknown> {
  if (payload === null || typeof payload !== "object") {
    throw new TypeError("Module event payload must be a plain record");
  }
  const prototype = Object.getPrototypeOf(payload);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new TypeError("Module event payload must be a plain record");
  }
  return cloneEventValue(payload) as Record<string, unknown>;
}

function cloneModuleEvent(event: ModuleEvent): ModuleEvent {
  return { ...event, payload: snapshotEventPayload(event.payload ?? {}) };
}

/**
 * Centralized error-isolated EventBus connecting HyperCord Core and client/hybrid modules.
 * Throwing handlers are caught and reported without interrupting Core or other modules.
 */
export class ModuleEventBus {
  private nextId = 1;
  private subs: Subscription[] = [];
  private onError?: (moduleId: string, topic: string, error: unknown) => void;

  constructor(onError?: (moduleId: string, topic: string, error: unknown) => void) {
    this.onError = onError;
  }

  subscribe(moduleId: string, pattern: string, handler: (event: ModuleEvent) => void): () => void {
    const id = this.nextId++;
    this.subs.push({ id, moduleId, pattern, handler });
    return () => {
      this.subs = this.subs.filter((s) => s.id !== id);
    };
  }

  unsubscribeModule(moduleId: string): void {
    this.subs = this.subs.filter((s) => s.moduleId !== moduleId);
  }

  publish(event: ModuleEvent): void {
    const baseEvent = cloneModuleEvent(event);
    const snapshot = this.subs.slice();
    for (const sub of snapshot) {
      if (!matchTopicPattern(sub.pattern, baseEvent.topic)) continue;
      if (!this.subs.some((active) => active.id === sub.id)) continue;
      try {
        sub.handler(cloneModuleEvent(baseEvent));
      } catch (err) {
        this.onError?.(sub.moduleId, baseEvent.topic, err);
      }
    }
  }

  subscriberCount(): number {
    return this.subs.length;
  }
}
