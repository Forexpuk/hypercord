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

function cloneEventValue(
  value: unknown,
  seen = new WeakMap<object, unknown>(),
  depth = 0,
): unknown {
  if (value === null || typeof value !== "object" || depth >= MAX_EVENT_CLONE_DEPTH) {
    return value;
  }
  if (seen.has(value)) {
    return seen.get(value);
  }
  if (value instanceof Date) {
    return new Date(value.getTime());
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (let i = 0; i < value.length; i++) {
      out.push(cloneEventValue(value[i], seen, depth + 1));
    }
    return out;
  }
  const out: Record<string, unknown> = {};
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

function cloneModuleEvent(event: ModuleEvent): ModuleEvent {
  return {
    ...event,
    payload: (cloneEventValue(event.payload ?? {}) as Record<string, unknown>) || {},
  };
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
