"use client";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  applyParticipantAudioChange, changeParticipantAudioPrefs, effectiveStreamAudioPrefs,
  participantAudioStorageKey, parseAudioPreference, readParticipantAudioPrefs, resolveStreamOwners,
  type AudioChange, type AudioPrefs, type StreamOverride,
} from "@/lib/participant-audio-preferences";
import type { StreamAudioPreference } from "@/lib/workspace-peer-controls";

export function useParticipantAudioPreferences({
  accountId, callScope, active, directPeer, streams, metadata,
}: {
  accountId: string | null;
  callScope: string | null;
  active: boolean;
  directPeer: string | null;
  streams: readonly { id: string }[];
  metadata: Readonly<Record<string, { userId: string }>>;
}) {
  // Durable preferences belong only to the local account and this origin. The
  // legacy stream-ID-only storage has no trustworthy ownership mapping.
  const baseline = useMemo(() => {
    let raw: string | null = null;
    if (accountId && typeof window !== "undefined") {
      try { raw = localStorage.getItem(participantAudioStorageKey(accountId)); } catch {}
    }
    return readParticipantAudioPrefs(raw, accountId ?? "");
  }, [accountId]);
  const [stored, setStored] = useState<{ baseline: typeof baseline; values: Map<string, StreamAudioPreference> } | null>(null);
  const peerAudioPrefs = stored?.baseline === baseline ? stored.values : baseline;
  const overrideScope = useMemo(() => ({}), [accountId, callScope, active]);
  const [temporary, setTemporary] = useState<{ scope: typeof overrideScope; values: Map<string, StreamOverride> } | null>(null);
  const overrides = useMemo(() => temporary?.scope === overrideScope ? temporary.values : new Map<string, StreamOverride>(), [temporary, overrideScope]);
  const ids = useMemo(() => streams.map(stream => stream.id), [streams]);
  const owners = useMemo(() => resolveStreamOwners(ids, accountId, active, directPeer, metadata), [ids, accountId, active, directPeer, metadata]);
  const streamAudioPrefs = useMemo(() => effectiveStreamAudioPrefs(ids, owners, peerAudioPrefs, overrides), [ids, owners, peerAudioPrefs, overrides]);
  const current = useRef({ baseline, overrideScope, owners, ids, peers: peerAudioPrefs, overrides });
  useLayoutEffect(() => {
    current.current = { baseline, overrideScope, owners, ids, peers: peerAudioPrefs, overrides };
  }, [baseline, overrideScope, owners, ids, peerAudioPrefs, overrides]);
  // Discard disappeared or reassigned stream overrides; a replacement inherits
  // its owner's durable settings, never another participant's old stream value.
  useLayoutEffect(() => {
    const valid = new Map([...current.current.overrides].filter(([id, value]) => owners.get(id) === value.owner));
    if (valid.size !== current.current.overrides.size) {
      current.current.overrides = valid;
      setTemporary({ scope: overrideScope, values: valid });
    }
  }, [owners, overrideScope]);

  const setPeerAudioPreference = useCallback((peerId: string, change: AudioChange) => {
    const state = current.current;
    if (!accountId || state.baseline !== baseline || state.overrideScope !== overrideScope) return;
    const values = changeParticipantAudioPrefs(state.peers, accountId, peerId, change);
    if (!values) return;
    const nextOverrides = applyParticipantAudioChange(state.overrides, state.owners, peerId, change);
    state.peers = values;
    state.overrides = nextOverrides;
    setStored({ baseline, values });
    setTemporary({ scope: overrideScope, values: nextOverrides });
    try { localStorage.setItem(participantAudioStorageKey(accountId), JSON.stringify([...values])); } catch {}
  }, [accountId, baseline, overrideScope]);

  const setStreamAudioPrefs: Dispatch<SetStateAction<AudioPrefs>> = useCallback(update => {
    const state = current.current;
    if (state.baseline !== baseline || state.overrideScope !== overrideScope) return;
    const before = effectiveStreamAudioPrefs(state.ids, state.owners, state.peers, state.overrides);
    const next = typeof update === "function" ? update(before) : update;
    const values = new Map(state.overrides);
    for (const [id, owner] of state.owners) {
      const proposed = Object.hasOwn(next, id) ? parseAudioPreference(next[id]) : undefined;
      if (!proposed) continue;
      if (proposed.volume !== before[id].volume || proposed.muted !== before[id].muted) values.set(id, { owner, pref: proposed });
    }
    state.overrides = values;
    setTemporary({ scope: overrideScope, values });
  }, [baseline, overrideScope]);

  return { peerAudioPrefs, streamAudioPrefs, setPeerAudioPreference, setStreamAudioPrefs, audioStreamOwners: owners };
}
