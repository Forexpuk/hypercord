/** Server expiry is Unix seconds, nullable for non-expiring messages. */
export function parseMessageExpiry(value: unknown): number | undefined {
  if (value === undefined || value === null) return undefined;
  // Do not turn malformed explicit expiry into unlimited retention.
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

export function isMessageExpired(message: { expires_at?: number }, now = Date.now()): boolean {
  const expiry = parseMessageExpiry(message.expires_at);
  return expiry !== undefined && expiry <= Math.floor(now / 1000);
}

/** Browser timers use a signed 32-bit delay. Long-lived messages rearm. */
export function nextMessageExpiryDelay(messages: Iterable<{ expires_at?: number }>, now = Date.now()): number | undefined {
  let nearest = Infinity;
  for (const message of messages) {
    const expiry = parseMessageExpiry(message.expires_at);
    if (expiry !== undefined) nearest = Math.min(nearest, Math.max(0, expiry * 1000 - now));
  }
  return nearest === Infinity ? undefined : Math.min(nearest, 2_147_483_647);
}
