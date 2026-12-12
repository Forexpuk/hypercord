import type { ChatMessage } from "./chat-types";
import type { Channel } from "./app-types";
import { findDirectChannel } from "./workspace-peer-controls";
import { isMessageExpired, nextMessageExpiryDelay, parseMessageExpiry } from "./message-expiry";

/** Only presentation data, never attachment keys or the full history window. */
export type DirectPreviewMessage = Pick<ChatMessage,
  "message_id" | "channel_id" | "sender_user_id" | "seq" | "created_at" | "text" |
  "file_name" | "poll" | "poll_votes" | "todo_checks" | "expires_at">;
export type DirectPreview =
  | { status: "ready"; message: DirectPreviewMessage }
  | { status: "empty" | "unavailable" | "denied" };
export type PreviewInvalidation = { channelId: string; messageId?: never } | { messageId: string; channelId?: string; deleted?: true } | { message: ChatMessage } | { revalidateChannelId: string };

export function directPreviewChannelIds(channels: readonly Channel[], self: string): string[] {
  return [...new Set(channels.filter(c => {
    const pair = c.allowed_users?.length ? c.allowed_users : c.dm_peer_key?.split(":") ?? [];
    const peer = pair.find(id => id !== self);
    return Boolean(peer && findDirectChannel([c], self, peer));
  }).map(c => c.channel_id))].sort();
}

export function previewMessage(message: ChatMessage): DirectPreviewMessage {
  const { message_id, channel_id, sender_user_id, seq, created_at, text, file_name, poll, poll_votes, todo_checks, expires_at } = message;
  return { message_id, channel_id, sender_user_id, seq, created_at, text, file_name, poll, poll_votes, todo_checks, expires_at };
}

/** A confirmed server snapshot takes precedence over stale cached history.
 * A local pending send still appears immediately, until it is reconciled. */
export function chooseDirectPreview(
  cached: ChatMessage | undefined, snapshot: DirectPreview | undefined, self: string,
): DirectPreview {
  if (snapshot?.status === "denied") return snapshot;
  const now = Date.now();
  if (cached && isMessageExpired(cached, now)) cached = undefined;
  if (snapshot?.status === "ready" && isMessageExpired(snapshot.message, now)) snapshot = undefined;
  if (cached && cached.seq <= 0 && cached.sender_user_id === self &&
      (snapshot?.status !== "ready" || cached.created_at >= snapshot.message.created_at)) {
    return { status: "ready", message: previewMessage(cached) };
  }
  if (snapshot?.status === "ready" || snapshot?.status === "empty") return snapshot;
  return cached ? { status: "ready", message: previewMessage(cached) } : { status: "unavailable" };
}

export function decodeDirectPreviewResponse(
  response: Record<string, unknown>, channelId: string,
  decode: (raw: Record<string, unknown>) => ChatMessage | null,
): DirectPreview {
  if (!Array.isArray(response.messages) || response.messages.length > 1) return { status: "unavailable" };
  if (!response.messages.length) return { status: "empty" };
  const raw = response.messages[0];
  if (!raw || typeof raw !== "object" || raw.channel_id !== channelId ||
      !Number.isSafeInteger(raw.seq) || raw.seq <= 0 || typeof raw.message_id !== "string" || !raw.message_id) {
    return { status: "unavailable" };
  }
  const expiresAt = parseMessageExpiry(raw.expires_at);
  if (isMessageExpired({expires_at: expiresAt})) return { status: "unavailable" };
  const decoded = decode(raw);
  if (!decoded || decoded.deleted || decoded.channel_id !== channelId || decoded.message_id !== raw.message_id) {
    return { status: "unavailable" };
  }
  const message = previewMessage({...decoded, expires_at: expiresAt ?? decoded.expires_at});
  return isMessageExpired(message) ? { status: "unavailable" } : { status: "ready", message };
}

// Include body parsing in the deadline. Abort also releases the slot if a
// transport implementation ignores AbortSignal, without accepting its result.
export const DIRECT_PREVIEW_REQUEST_TIMEOUT_MS = 15_000;

/** One memory-only snapshot per authorized conversation, bounded request concurrency.
 * Invalidation revisions prevent an in-flight stale response from resurfacing a deleted/edited preview. */
export function createDirectPreviewLoader({
  channelIds, initialSnapshots = new Map(), load, onChange,
}: {
  channelIds: readonly string[];
  initialSnapshots?: ReadonlyMap<string, DirectPreview>;
  load: (channelId: string, signal: AbortSignal) => Promise<DirectPreview>;
  onChange: (previews: ReadonlyMap<string, DirectPreview>) => void;
}) {
  const authorized = new Set(channelIds);
  const queued = new Set(authorized);
  const snapshots = new Map<string, DirectPreview>(
    [...initialSnapshots].filter(([id, value]) => authorized.has(id) && value.status !== "unavailable"),
  );
  const revisions = new Map<string, number>();
  const inFlight = new Map<string, AbortController>();
  let closed = false;
  // An ID-only mutation may refer to a message selected by a pending full
  // history request but not yet seen by this loader. A scalar generation
  // covers such reads without retaining a potentially unbounded ID set.
  let unknownMutationRevision = 0;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  const scheduleExpiry = () => {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    if (closed) return;
    const delay = nextMessageExpiryDelay([...snapshots.values()].flatMap(value =>
      value.status === "ready" ? [value.message] : []));
    if (delay !== undefined) expiryTimer = setTimeout(expire, delay);
  };
  const publish = () => {
    if (!closed) {
      scheduleExpiry();
      onChange(new Map(snapshots));
    }
  };
  const drain = () => {
    if (closed) return;
    while (inFlight.size < 3) {
      const id = [...queued].find(channelId => !inFlight.has(channelId));
      if (id === undefined) break;
      queued.delete(id);
      const controller = new AbortController();
      inFlight.set(id, controller);
      const revision = revisions.get(id) ?? 0;
      let onAbort!: () => void;
      const aborted = new Promise<DirectPreview>(resolve => {
        onAbort = () => resolve({ status: "unavailable" });
        controller.signal.addEventListener("abort", onAbort, { once: true });
      });
      const timer = setTimeout(() => controller.abort(), DIRECT_PREVIEW_REQUEST_TIMEOUT_MS);
      const request = Promise.resolve().then(() => {
        if (closed || controller.signal.aborted) return { status: "unavailable" } as const;
        return load(id, controller.signal);
      }).catch((): DirectPreview => ({ status: "unavailable" }));
      void Promise.race([request, aborted]).then(result => {
        if (result.status === "ready" && isMessageExpired(result.message)) result = { status: "unavailable" };
        if (!closed && (revisions.get(id) ?? 0) === revision) {
          // A failed refresh cannot erase a previously accepted snapshot or
          // turn an explicit denial into a cache fallback. Successful empty,
          // ready and denied responses still replace it authoritatively.
          if (result.status !== "unavailable" || !snapshots.has(id)) snapshots.set(id, result);
          publish();
        }
      }).finally(() => {
        clearTimeout(timer);
        controller.signal.removeEventListener("abort", onAbort);
        inFlight.delete(id);
        drain();
      });
    }
  };
  function expire() {
    if (closed) return;
    const now = Date.now();
    let changed = false;
    for (const [id, value] of snapshots) {
      if (value.status !== "ready" || !isMessageExpired(value.message, now)) continue;
      snapshots.set(id, { status: "unavailable" });
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
      queued.add(id);
      changed = true;
    }
    if (changed) {
      publish();
      drain();
    } else scheduleExpiry();
  }
  const invalidate = (event: PreviewInvalidation) => {
    if (closed) return;
    if ("messageId" in event && event.messageId) {
      const knownChannel = event.channelId;
      if (knownChannel) {
        if (!authorized.has(knownChannel)) return;
        // A mutation can race a full-history projection even when there is
        // no queued preview read. Advance its channel revision regardless.
        revisions.set(knownChannel, (revisions.get(knownChannel) ?? 0) + 1);
        const previous = snapshots.get(knownChannel);
        const matches = previous?.status === "ready" && previous.message.message_id === event.messageId;
        if (matches) snapshots.delete(knownChannel);
        // Keep a different settled latest message (and any denial). An
        // outstanding read could have selected the changed message, so
        // supersede that read without discarding unrelated settled data.
        if (matches || inFlight.has(knownChannel) || queued.has(knownChannel) ||
            !previous || previous.status === "unavailable") {
          queued.add(knownChannel);
          if (matches) publish();
          drain();
        }
        return;
      }
      unknownMutationRevision++;
    }
    if ("message" in event) {
      const m = event.message;
      if (!authorized.has(m.channel_id) || isMessageExpired(m)) return;
      const previous = snapshots.get(m.channel_id);
      // Advance only a settled, previously authorized snapshot from a
      // confirmed live event. Never bypass an initial/denied/ongoing HTTP
      // authorization check, or resurrect an explicitly invalidated preview.
      if (!queued.has(m.channel_id) && !inFlight.has(m.channel_id) &&
          (previous?.status === "ready" || previous?.status === "empty") &&
          Number.isSafeInteger(m.seq) && m.seq > 0 && !m.deleted && m.message_id) {
        if (previous.status === "ready" && m.seq <= previous.message.seq) return;
        snapshots.set(m.channel_id, { status: "ready", message: previewMessage(m) });
        publish();
        return;
      }
    }
    const revalidation = "revalidateChannelId" in event;
    const liveMessage = "message" in event && !event.message.deleted;
    const ids = revalidation ? [event.revalidateChannelId] : "message" in event ? [event.message.channel_id] : "channelId" in event && event.channelId ? [event.channelId] : [
      ...inFlight.keys(),
      ...[...snapshots].filter(([, value]) => value.status === "ready" && "messageId" in event && value.message.message_id === event.messageId).map(([id]) => id),
    ];
    let changed = false;
    for (const id of new Set(ids)) {
      if (!authorized.has(id)) continue;
      revisions.set(id, (revisions.get(id) ?? 0) + 1);
      // Do not re-expose an older cached message while rechecking a denial.
      // A new live message can supersede an in-flight read without
      // invalidating the previously accepted row. Keep its authority
      // until the replacement request succeeds. Mutation events differ.
      if (!revalidation && !liveMessage && snapshots.get(id)?.status !== "denied") snapshots.delete(id);
      queued.add(id);
      changed = true;
    }
    if (changed) { publish(); drain(); }
  };
  const beginHistory = (channelId: string): ((result: DirectPreview) => void) => {
    if (closed || !authorized.has(channelId)) return () => {};
    const revision = revisions.get(channelId) ?? 0;
    const previous = snapshots.get(channelId);
    const unknownRevision = unknownMutationRevision;
    let used = false;
    return result => {
      if (used || closed) return;
      used = true;
      // The authorized latest HTTP page is itself a preview source. An
      // intervening event or preview response makes its ordering ambiguous.
      if ((revisions.get(channelId) ?? 0) !== revision || unknownMutationRevision !== unknownRevision ||
          snapshots.get(channelId) !== previous ||
          result.status === "unavailable" || (result.status === "ready" && isMessageExpired(result.message))) {
        invalidate({ revalidateChannelId: channelId });
        return;
      }
      revisions.set(channelId, revision + 1);
      queued.delete(channelId);
      snapshots.set(channelId, result);
      publish();
    };
  };
  return {
    start() { expire(); drain(); },
    expire,
    invalidate,
    beginHistory,
    close() {
      closed = true;
      clearTimeout(expiryTimer);
      queued.clear();
      snapshots.clear();
      for (const controller of inFlight.values()) controller.abort();
    },
  };
}
