import type { Channel } from "./app-types";
import type { ChatMessage } from "./chat-types";
import { isMessageExpired } from "./message-expiry";

export function findDirectChannel(channels: readonly Channel[], self: string, peer: string): Channel | undefined {
  if (!self || !peer || self === peer) return undefined;
  return channels.find(channel => {
    if (channel.kind !== "dm") return false;
    const users = channel.allowed_users;
    const matchesPair = (pair: readonly string[]) => pair.length === 2 && pair.includes(self) && pair.includes(peer);
    if (users?.length && !matchesPair(users)) return false;
    if (channel.dm_peer_key && !matchesPair(channel.dm_peer_key.split(":"))) return false;
    return Boolean(users?.length || channel.dm_peer_key);
  });
}

/** Read-only projection of the existing bounded decrypted message cache. */
export function latestCachedDirectMessages(
  channels: readonly Channel[], messages: readonly ChatMessage[], self: string,
  hasNewer: Readonly<Record<string, boolean>>,
  now = Date.now(),
): Map<string, ChatMessage> {
  const directIds = new Set(channels.filter(c => {
    const pair = c.allowed_users?.length ? c.allowed_users : c.dm_peer_key?.split(":") ?? [];
    const peer = pair.find(id => id !== self);
    return peer && findDirectChannel([c], self, peer);
  }).map(c => c.channel_id));
  const result = new Map<string, ChatMessage>();
  for (const msg of messages) {
    if (!directIds.has(msg.channel_id) || msg.deleted || isMessageExpired(msg, now)) continue;
    // An older loaded window cannot establish the latest confirmed row.
    // Own pending sends, however, are still a current local candidate.
    if (hasNewer[msg.channel_id] && !(msg.seq <= 0 && msg.sender_user_id === self)) continue;
    const prev = result.get(msg.channel_id);
    // Pending local messages have no server sequence; use their actual timestamp.
    const newer = !prev || (msg.seq > 0 && prev.seq > 0
      ? msg.seq > prev.seq
      : msg.created_at > prev.created_at || (msg.created_at === prev.created_at && (msg.seq <= 0 || prev.seq > 0 && msg.seq >= prev.seq)));
    if (newer) result.set(msg.channel_id, msg);
  }
  return result;
}

export type StreamAudioPreference = { volume: number; muted: boolean };
type RemoteStream = { id: string; stream: Pick<MediaStream, "getAudioTracks"> };
type StreamMeta = Record<string, { userId: string; deviceId: string; kind?: string }>;

/** Never infer an SFU participant from an arbitrary media stream ID. */
export function peerAudioStreamIds(
  userId: string, selfId: string, active: boolean, directPeer: string | null,
  streams: readonly RemoteStream[], meta: StreamMeta,
): string[] {
  if (!active || !userId || userId === selfId || (directPeer !== null && directPeer !== userId)) return [];
  return streams.filter(({ id, stream }) =>
    stream.getAudioTracks().some(track => track.readyState === "live") &&
    (Object.hasOwn(meta, id) ? meta[id].userId === userId : directPeer === userId),
  ).map(({ id }) => id);
}

const defaultPref: StreamAudioPreference = { volume: 1, muted: false };
export function audioPreference(prefs: Readonly<Record<string, StreamAudioPreference>>, id: string): StreamAudioPreference {
  const p = Object.hasOwn(prefs, id) ? prefs[id] : undefined;
  return p && Number.isFinite(p.volume) ? { volume: Math.max(0, Math.min(1, p.volume)), muted: p.muted === true } : defaultPref;
}

export function updatePeerAudio(
  prefs: Record<string, StreamAudioPreference>, ids: readonly string[],
  change: { volume: number } | { muted: boolean },
): Record<string, StreamAudioPreference> {
  if (!ids.length || ("volume" in change && !Number.isFinite(change.volume))) return prefs;
  const next = { ...prefs };
  for (const id of ids) {
    const p = audioPreference(prefs, id);
    Object.defineProperty(next, id, { value: "volume" in change
      ? { volume: Math.max(0, Math.min(1, change.volume)), muted: p.muted }
      : { ...p, muted: change.muted }, enumerable: true, configurable: true, writable: true });
  }
  return next;
}
