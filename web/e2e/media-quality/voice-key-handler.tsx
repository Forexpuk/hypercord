import React from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { useCallManager, type UseCallManagerParams } from "@/hooks/useCallManager";
import { DEFAULT_CLIENT_SETTINGS } from "@/lib/app-types";
import { authPublicKey, b64uDecode, b64uEncode, deriveSubkey, generateBundle, identityPublicKey, signAccountKeyRecord, signVoiceMediaKeyDistribution } from "@/lib/crypto";
import { sealRoomKeyV3ForRecipient, unsealRoomKeyV3 } from "@/lib/pqc-crypto";
import { MEDIA_E2EE_PROTOCOL_VERSION } from "@/lib/call-media-capabilities";
import { TRUSTED_ACCOUNT_KEYS_STORAGE_KEY } from "@/lib/account-key-records";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`Voice key handler: ${message}`);
}
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}
async function bounded<T>(promise: Promise<T>, label: string): Promise<T> {
  let timer = 0;
  try { return await Promise.race([promise, new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error(label)), 5000); })]); }
  finally { clearTimeout(timer); }
}
const taskBoundary = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

// Real hook, browser crypto and media worker. Only the server transport and
// timing/failure of the selected browser operation are controlled by the fixture.
export async function verifyVoiceKeyHandler() {
  const channel = "fixture-voice";
  const staticKey = new Uint8Array(32).fill(1);
  const localBundle = generateBundle(staticKey);
  const peerBundle = generateBundle();
  const user = "fixture-voice-local", peer = "fixture-voice-peer";
  const device = "z-fixture-device", peerDevice = "a-fixture-device";
  const peerIdentity = identityPublicKey(peerBundle);
  const member = {
    user_id: peer, username: peer, role: "member", online: true, status_text: "", status_color: "", online_device_ids: [peerDevice],
    identity_pubkey: b64uEncode(peerIdentity), auth_pubkey: b64uEncode(authPublicKey(peerBundle)),
    key_generation: 1, key_record_signer_user_id: peer, key_record_signature: signAccountKeyRecord(peerBundle, peer, 1, peerIdentity),
  };
  const sent: { t: string; payload: Record<string, unknown> }[] = [];
  const params: UseCallManagerParams = {
    sessionRef: { current: { token: "fixture", userId: user, username: user, role: "member", deviceId: device, kekB64: "", bundleVersion: 1,
    bundleRevision: 1, bundleRevisionGeneration: "0123456789abcdef0123456789abcdef", bundle: localBundle } },
    wsRef: { current: { readyState: WebSocket.OPEN, send: (text: string) => sent.push(JSON.parse(text)) } as unknown as WebSocket },
    currentRoomKey: { epoch: 1, key: staticKey }, clientSettingsRef: { current: { ...DEFAULT_CLIENT_SETTINGS, mediaE2EE: true, callSounds: false } },
    setClientSettings: () => {}, setCallError: () => {}, apiFetch: async () => ({}), fileDcRef: { current: null },
    setupFileDataChannel: () => {}, resetP2POnCallCleanup: () => {}, membersRef: { current: [member] },
  };
  let current: ReturnType<typeof useCallManager> | undefined;
  function Harness() { current = useCallManager(params); return null; }
  const hook = () => { assert(current, "hook not mounted"); return current; };
  const host = document.createElement("div"); document.body.appendChild(host);
  const root = createRoot(host);
  const OriginalPC = window.RTCPeerConnection;
  const originalPost = Worker.prototype.postMessage;
  const originalDecrypt = SubtleCrypto.prototype.decrypt;
  const originalPins = localStorage.getItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY);
  const installations: number[][] = [];
  const acknowledgments: Promise<void>[] = [];
  const removeAckListeners = new Set<() => void>();
  let dispatchAttempts = 0;
  const counts = () => ({ installations: installations.length, attempts: dispatchAttempts });
  async function awaitInstallation(index: number) {
    const acknowledgment = acknowledgments[index];
    assert(acknowledgment, "dynamic key was not dispatched");
    await bounded(acknowledgment, "worker did not acknowledge dynamic key installation");
  }
  let failNext = false;
  let pending: { reached: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> } | undefined;
  const gates = new Set<NonNullable<typeof pending>>();
  const expected = (value: number) => Array.from(deriveSubkey(new Uint8Array(32).fill(value), "hc_voice_media_e2ee", MEDIA_E2EE_PROTOCOL_VERSION));
  const equals = (a: number[], b: number[]) => a.length === b.length && a.every((v, i) => v === b[i]);
  const snapshot = (leader: boolean) => flushSync(() => hook().handleIncomingVoiceEvent("voice.snapshot", { rooms: [{ channel_id: channel, participants: leader ? [{ user_id: user, device_id: device, media_e2ee: true }] : [{ user_id: peer, device_id: peerDevice, media_e2ee: true }, { user_id: user, device_id: device, media_e2ee: true }] }] }));
  async function join() {
    await hook().joinVoiceChannel(channel);
    await taskBoundary();
    assert(hook().activeVoiceChannelId === channel && hook().callStatus === "connected", "fixture failed to join");
    snapshot(false);
  }
  async function distribution(epoch: number, value: number) {
    const sealed = await sealRoomKeyV3ForRecipient(new Uint8Array(32).fill(value), identityPublicKey(localBundle), { roomScope: `voice:${channel}`, epoch, recipientType: "user", recipientId: user });
    const signature = signVoiceMediaKeyDistribution(peerBundle, { channelId: channel, senderUserId: peer, senderDeviceId: peerDevice, recipientUserId: user, recipientDeviceId: device, epoch, sealedKey: sealed, revokeOldKeys: false });
    return { channel_id: channel, sealed_key: sealed, signature, epoch, from_user_id: peer, from_device_id: peerDevice, to_user_id: user, to_device_id: device, revoke_old_keys: false };
  }
  async function startDelivery(epoch: number, value: number) {
    const payload = await distribution(epoch, value);
    const gate = { reached: deferred(), release: deferred() };
    gates.add(gate);
    pending = gate;
    hook().handleIncomingVoiceEvent("voice.key_dist", payload);
    await bounded(gate.reached.promise, "handler did not reach real unseal operation");
    return gate;
  }
  async function finishDelivery(gate: NonNullable<typeof pending>) {
    gate.release.resolve(); await taskBoundary(); gates.delete(gate);
  }
  try {
    // Do not contact any external ICE service; this fixture has no live SFU.
    window.RTCPeerConnection = class extends OriginalPC { constructor(config?: RTCConfiguration) { super({ ...config, iceServers: [], iceCandidatePoolSize: 0 }); } };
    Worker.prototype.postMessage = function (message: unknown, options?: Transferable[] | StructuredSerializeOptions) {
      const m = message as { kind?: string; graceMs?: number; keyBytes?: number[]; requestId?: string };
      const args = options === undefined ? [message] : [message, options];
      if (m.kind !== "setKey" || m.graceMs === undefined) {
        Reflect.apply(originalPost, this, args);
        return;
      }
      dispatchAttempts++;
      if (failNext) { failNext = false; throw new Error("fixture dispatch failure"); }
      assert(m.requestId, "dynamic key dispatch lacks request ID");
      const worker = this;
      const requestId = m.requestId;
      const keyBytes = Array.from(m.keyBytes ?? []);
      const acknowledgment = deferred();
      const remove = () => {
        worker.removeEventListener("message", onMessage);
        removeAckListeners.delete(remove);
      };
      const onMessage = (event: MessageEvent) => {
        if (event.data?.kind !== "keyReady" || event.data?.requestId !== requestId) return;
        remove();
        installations.push(keyBytes);
        acknowledgment.resolve();
      };
      worker.addEventListener("message", onMessage);
      removeAckListeners.add(remove);
      try {
        Reflect.apply(originalPost, worker, args);
        acknowledgments.push(acknowledgment.promise);
      } catch (error) {
        remove();
        throw error;
      }
    };
    SubtleCrypto.prototype.decrypt = async function (...args: Parameters<SubtleCrypto["decrypt"]>) {
      const gate = pending; pending = undefined;
      const result = await originalDecrypt.apply(this, args);
      if (gate) { gate.reached.resolve(); await gate.release.promise; }
      return result;
    };
    flushSync(() => root.render(<Harness />));
    await join();
    const delayed = await startDelivery(9, 9);
    flushSync(() => hook().leaveVoiceChannel());
    await join();
    await finishDelivery(delayed);
    assert(counts().installations === 0 && counts().attempts === 0, "old call completion dispatched a key");
    await finishDelivery(await startDelivery(2, 2));
    await awaitInstallation(0);
    assert(counts().installations === 1 && equals(installations[0], expected(2)), "fresh generation/lower epoch was not accepted");
    failNext = true;
    await finishDelivery(await startDelivery(3, 3));
    assert(counts().attempts === 2 && counts().installations === 1, "dispatch failure was not isolated");
    // Read back the retained key through the real outgoing handler for a
    // synthetic recipient after the local fixture becomes leader.
    snapshot(true);
    hook().handleIncomingVoiceEvent("voice.key_request", { channel_id: channel, from_user_id: peer, from_device_id: peerDevice });
    const deadline = performance.now() + 5000;
    while (!sent.some((event) => event.t === "voice.key_dist")) {
      assert(performance.now() < deadline, "retained key readback did not complete"); await taskBoundary();
    }
    const retained = sent.find((event) => event.t === "voice.key_dist")!.payload;
    assert(retained.epoch === 2, "dispatch failure advanced retained epoch");
    const raw = await unsealRoomKeyV3(String(retained.sealed_key), b64uDecode(peerBundle.identity_seed), undefined, { roomScope: `voice:${channel}`, epoch: 2, recipientType: "user", recipientId: peer });
    assert(raw.every((byte) => byte === 2), "dispatch failure replaced retained key"); raw.fill(0);
    snapshot(false);
    await finishDelivery(await startDelivery(3, 3));
    await awaitInstallation(1);
    assert(counts().installations === 2 && equals(installations[1], expected(3)), "retry did not install the new key");
    return { staleGenerationRejected: true, dispatchFailurePreservedKeyAndEpoch: true, retryInstalled: true };
  } finally {
    for (const gate of gates) gate.release.resolve();
    for (const remove of removeAckListeners) remove();
    if (current) flushSync(() => hook().cleanupCall(false));
    root.unmount(); host.remove();
    window.RTCPeerConnection = OriginalPC; Worker.prototype.postMessage = originalPost; SubtleCrypto.prototype.decrypt = originalDecrypt;
    if (originalPins === null) localStorage.removeItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY); else localStorage.setItem(TRUSTED_ACCOUNT_KEYS_STORAGE_KEY, originalPins);
  }
}
