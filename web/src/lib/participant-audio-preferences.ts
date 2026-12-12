import type { StreamAudioPreference } from "./workspace-peer-controls";

export type AudioPrefs = Record<string, StreamAudioPreference>;
export type AudioChange = { volume: number } | { muted: boolean };
export type StreamOwners = ReadonlyMap<string, string>;
export type StreamOverride = { owner: string; pref: StreamAudioPreference };
export const DEFAULT_AUDIO_PREF: StreamAudioPreference = { volume: 1, muted: false };
const UNATTRIBUTED_AUDIO_PREF: StreamAudioPreference = { volume: 1, muted: true };
const MAX_PEERS = 200;

export function parseAudioPreference(value: unknown): StreamAudioPreference | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { volume, muted } = value as Partial<StreamAudioPreference>;
  if (typeof volume !== "number" || !Number.isFinite(volume) || volume < 0 || volume > 1 || typeof muted !== "boolean") return undefined;
  return { volume, muted };
}

export function participantAudioStorageKey(accountId: string) {
  return "hc_participant_audio_v1:" + encodeURIComponent(accountId);
}

export function readParticipantAudioPrefs(raw: string | null, accountId: string): Map<string, StreamAudioPreference> {
  const result = new Map<string, StreamAudioPreference>();
  try {
    const entries: unknown = JSON.parse(raw ?? "[]");
    if (!Array.isArray(entries)) return result;
    for (const entry of entries.slice(-MAX_PEERS)) {
      if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[0] || entry[0] === accountId) continue;
      const pref = parseAudioPreference(entry[1]);
      if (pref) result.set(entry[0], pref);
    }
  } catch {}
  return result;
}

export function changeParticipantAudioPrefs(
  current: ReadonlyMap<string, StreamAudioPreference>, accountId: string, peerId: string, change: AudioChange,
): Map<string, StreamAudioPreference> | undefined {
  if (!accountId || !peerId || peerId === accountId) return undefined;
  if ("volume" in change && !Number.isFinite(change.volume)) return undefined;
  if ("muted" in change && typeof change.muted !== "boolean") return undefined;
  const next = new Map(current);
  const old = next.get(peerId) ?? DEFAULT_AUDIO_PREF;
  next.delete(peerId);
  next.set(peerId, "volume" in change ? { ...old, volume: Math.max(0, Math.min(1, change.volume)) } : { ...old, muted: change.muted });
  while (next.size > MAX_PEERS) next.delete(next.keys().next().value!);
  return next;
}

/** Never use a stream ID or username as an identity. SFU metadata is required;
 * direct P2P uses the actual active peer, not the viewed DM. */
export function resolveStreamOwners(
  ids: readonly string[], selfId: string | null, active: boolean, directPeer: string | null,
  metadata: Readonly<Record<string, { userId: string }>>,
): Map<string, string> {
  const owners = new Map<string, string>();
  if (!selfId || !active) return owners;
  for (const id of ids) {
    const meta = Object.hasOwn(metadata, id) ? metadata[id] : undefined;
    const owner = meta?.userId ?? directPeer;
    if (owner && owner !== selfId && (!directPeer || owner === directPeer)) owners.set(id, owner);
  }
  return owners;
}

export function effectiveStreamAudioPrefs(
  ids: readonly string[], owners: StreamOwners, peers: ReadonlyMap<string, StreamAudioPreference>,
  overrides: ReadonlyMap<string, StreamOverride>,
): AudioPrefs {
  return Object.fromEntries(ids.map(id => {
    const owner = owners.get(id);
    const override = overrides.get(id);
    if (!owner) return [id, UNATTRIBUTED_AUDIO_PREF];
    const base = peers.get(owner) ?? DEFAULT_AUDIO_PREF;
    const pref = override?.owner === owner ? override.pref : base;
    // A stream-volume change must not bypass an explicit participant mute.
    return [id, { ...pref, muted: base.muted || pref.muted }];
  }));
}

export function applyParticipantAudioChange(
  overrides: ReadonlyMap<string, StreamOverride>, owners: StreamOwners, peerId: string, change: AudioChange,
): Map<string, StreamOverride> {
  const next = new Map(overrides);
  for (const [id, override] of next) {
    if (owners.get(id) !== peerId || override.owner !== peerId) continue;
    next.set(id, { owner: peerId, pref: "volume" in change
      ? { ...override.pref, volume: Math.max(0, Math.min(1, change.volume)) }
      : { ...override.pref, muted: change.muted } });
  }
  return next;
}
