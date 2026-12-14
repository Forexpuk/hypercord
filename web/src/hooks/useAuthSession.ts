"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  authPublicKey,
  b64uDecode,
  b64uEncode,
  decryptBundle,
  decryptLegacyLoginBundle,
  deriveKekFromPassword,
  encryptBundle,
  generateBundle,
  identityPublicKey,
  randomBytes,
  safeUUID,
  signAccountKeyRecord,
  roomKeyEnvelopeHashMatches,
  collectRoomKeyEpochGrantProofs,
  collectRoomKeyGrantBatchProofs,
  getSignedRoomKeyEpochs,
  hasVerifiedRoomKeyEpochGrantProof,
  hasVerifiedRoomKeyGrantBatch,
  parseRoomKeyEpochCommitProofs,
  parseRoomKeyGrantBatchProofs,
  type UserKeyBundle,
} from "@/lib/crypto";
import { generateMLKEM1024Keypair, sealRoomKeyV3ForRecipient, unsealRoomKeyAny } from "@/lib/pqc-crypto";
import { unlockLoginBundle } from "@/lib/auth-bundle";
import { persistBundleWithCAS, preservesRoomKeys, shouldInstallBundleRevision } from "@/lib/bundle-cas";
import {
  pinVerifiedAccountKeyRecord,
  verifyAndPinMemberKeyRecords,
} from "@/lib/account-key-records";
import { clearPersistedWebSession, persistTabDeviceId, retirePersistedWebSession, sanitizeLegacyChatStorage } from "@/lib/session-storage";
import { shouldAcceptSyncedRoomKey } from "@/lib/p2p-signal-guard";
import { getAndroidBridge } from "@/lib/sound";
import { isWebAuthnAvailable, parsePasskeyRequestOptions } from "@/lib/webauthn";
import { clearDecryptedImageCache } from "@/lib/decrypted-image-cache";
import { clearSessionClientStorage } from "@/lib/session-cleanup";
import type { SessionData } from "@/lib/app-types";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { createTotpResetPrompt, type TotpResetPromptData } from "@/lib/totp-reset";

export interface PendingTotpState {
  username: string;
  secret: string;
  uri: string;
  deviceId: string;
  kekB64: string;
  bundleVersion: number;
  bundleRevision: number;
  bundle: UserKeyBundle;
}

export type TotpResetPromptState = TotpResetPromptData;

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

function requireBundleRevision(value: unknown): number {
  const revision = Number(value);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Server returned an invalid encrypted bundle revision.");
  }
  return revision;
}

function requireBundleRevisionGeneration(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value)) {
    throw new Error("Server returned an invalid encrypted bundle restore generation.");
  }
  return value;
}

export interface UseAuthSessionParams {
  onChannelFromBroadcast: (channelId: string) => void;
  onInitialChannelRestored: (channelId: string) => void;
  onLogoutCleanup: () => void;
}

/**
 * Manages authentication state, E2EE room-key bundles, API requests, and cross-tab session sync.
 */
export function useAuthSession({
  onChannelFromBroadcast,
  onInitialChannelRestored,
  onLogoutCleanup,
}: UseAuthSessionParams) {
  const [session, setSession] = useState<SessionData | null>(null);
  const t = useCoreMessages();
  const tRef = useRef(t);
  tRef.current = t;
  const [authError, setAuthError] = useState<string | null>(null);
  const [pendingTotp, setPendingTotp] = useState<PendingTotpState | null>(null);
  const [totpResetPrompt, setTotpResetPrompt] = useState<TotpResetPromptState | null>(null);
  const [adminResetTempCode, setAdminResetTempCode] = useState<{ username: string; code: string } | null>(null);

  const sessionRef = useRef<SessionData | null>(null);
  const bcRef = useRef<BroadcastChannel | null>(null);
  const onLogoutCleanupRef = useRef(onLogoutCleanup);
  onLogoutCleanupRef.current = onLogoutCleanup;
  const onChannelFromBroadcastRef = useRef(onChannelFromBroadcast);
  onChannelFromBroadcastRef.current = onChannelFromBroadcast;
  const onInitialChannelRestoredRef = useRef(onInitialChannelRestored);
  onInitialChannelRestoredRef.current = onInitialChannelRestored;

  useEffect(() => {
    const android = getAndroidBridge();
    if (session?.token) {
      android?.setSession?.(session.token, session.userId, window.location.origin);
    } else {
      android?.clearSession?.();
    }
  }, [session]);

  const getTabDeviceId = useCallback(() => {
    let id = sessionStorage.getItem("hc_tab_device_id");
    if (!id) {
      id = safeUUID();
      sessionStorage.setItem("hc_tab_device_id", id);
    }
    return id;
  }, []);

  useEffect(() => {
    try {
      const savedCh = localStorage.getItem("hc_last_channel_id");
      if (savedCh) onInitialChannelRestoredRef.current(savedCh);
    } catch {}

    // Web E2EE bundles and bundle-unwrapping keys are memory-only. Retire
    // sessions persisted by older builds and require a fresh TOTP login after
    // a full page reload.
    const legacyToken = retirePersistedWebSession(localStorage);
    sanitizeLegacyChatStorage(localStorage);
    if (legacyToken) {
      void fetch("/api/auth/logout", {
        method: "POST",
        headers: { Authorization: `Bearer ${legacyToken}` },
      }).catch(() => {});
    }

    const bc = new BroadcastChannel("hypercord_sync");
    bcRef.current = bc;
    bc.onmessage = (ev) => {
      if (ev.data?.type === "logout") {
        const current = sessionRef.current;
        if (current?.token) {
          void fetch("/api/auth/logout", {
            method: "POST",
            headers: { Authorization: `Bearer ${current.token}` },
          }).catch(() => {});
        }
        clearDecryptedImageCache();
        clearSessionClientStorage(localStorage);
        onLogoutCleanupRef.current();
        sessionRef.current = null;
        setSession(null);
        setTotpResetPrompt(null);
      } else if (ev.data?.type === "channel") {
        onChannelFromBroadcastRef.current(String(ev.data.channelId || "general"));
      }
    };
    return () => bc.close();
  }, []);

  const persistSession = useCallback((s: SessionData | null) => {
    // A reset-enrollment prompt belongs to exactly one authenticated session.
    // Clear it before switching accounts or logging out; callers may create a
    // new prompt for the newly committed session immediately afterwards.
    const previous = sessionRef.current;
    if (!s || previous?.token !== s.token || previous?.userId !== s.userId) {
      setTotpResetPrompt(null);
    }
    // Keep asynchronous writers on the latest committed session snapshot even
    // before React has rendered the corresponding state update.
    sessionRef.current = s;
    setSession(s);
    if (s) {
      // Never persist bearer tokens, private key bundles, or KEKs in browser storage.
      clearPersistedWebSession(localStorage);
      persistTabDeviceId(sessionStorage, s.deviceId);
    } else {
      clearDecryptedImageCache();
      clearSessionClientStorage(localStorage);
      onLogoutCleanupRef.current();
      bcRef.current?.postMessage({ type: "logout" });
    }
  }, []);

  const currentRoomKey = useMemo(() => {
    if (!session) return null;
    const epochs = Object.keys(session.bundle.room_keys)
      .map(Number)
      .sort((a, b) => b - a);
    if (epochs.length === 0) return null;
    return { epoch: epochs[0], key: b64uDecode(session.bundle.room_keys[String(epochs[0])]) };
  }, [session]);

  const currentRoomKeyRef = useRef(currentRoomKey);
  useLayoutEffect(() => {
    currentRoomKeyRef.current = currentRoomKey;
  }, [currentRoomKey]);

  const apiFetch = useCallback(
    async (path: string, opts: RequestInit = {}, tok?: string) => {
      const token = tok ?? sessionRef.current?.token;
      const requestToken = token;
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(opts.headers as Record<string, string>),
      };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      const res = await fetch(path, { ...opts, headers });
      const data = await res.json().catch(() => ({}));
      // An old in-flight request must not log out a newer account after a
      // session switch. Only the currently committed bearer token can expire
      // the active browser session.
      if (res.status === 401 && requestToken && sessionRef.current?.token === requestToken) {
        persistSession(null);
      }
      if (!res.ok) {
        const error = new Error(data.error || `HTTP ${res.status}`) as Error & {
          status: number;
          data: Record<string, unknown>;
        };
        error.status = res.status;
        error.data = data;
        throw error;
      }
      return data;
    },
    [persistSession],
  );


  const persistBundleCAS = useCallback(
    async (base: SessionData, bundle: UserKeyBundle) => {
      if (base.bundleVersion !== 2 || !base.kekB64) {
        throw new Error("A server-blind v2 bundle is required for revision-checked updates.");
      }
      const baseGeneration = requireBundleRevisionGeneration(base.bundleRevisionGeneration);
      const readLatest = async () => {
        const latestState = await apiFetch("/api/users/me/bundle", {}, base.token);
        if (latestState.bundle_cas_version !== 2) {
          throw new Error("The server does not advertise generation-bound bundle CAS; refusing to write encrypted key material.");
        }
        if (Number(latestState.bundle_version) !== 2) {
          throw new Error("The server bundle format changed; re-authenticate before syncing room keys.");
        }
        const generation = requireBundleRevisionGeneration(latestState.bundle_revision_generation);
        if (generation !== baseGeneration) {
          throw new Error("The encrypted bundle restore generation changed; re-authenticate before syncing room keys.");
        }
        const latestBundle = decryptBundle(String(latestState.enc_key_bundle || ""), b64uDecode(base.kekB64!));
        if (
          !equalBytes(authPublicKey(latestBundle), authPublicKey(base.bundle)) ||
          !equalBytes(identityPublicKey(latestBundle), identityPublicKey(base.bundle)) ||
          (base.bundle.mlkem_seed !== undefined && latestBundle.mlkem_seed !== base.bundle.mlkem_seed)
        ) {
          throw new Error("Account key material changed in another session; re-authenticate before syncing room keys.");
        }
        return {
          bundle: latestBundle,
          revision: requireBundleRevision(latestState.bundle_revision),
          generation,
        };
      };
      const result = await persistBundleWithCAS({
        baseBundle: base.bundle,
        candidateBundle: bundle,
        baseRevision: base.bundleRevision || 1,
        baseGeneration,
        save: async (candidate, expectedRevision, expectedGeneration) => {
          const encryptedBundle = encryptBundle(candidate, b64uDecode(base.kekB64!));
          const response = await apiFetch(
            "/api/users/me/bundle",
            {
              method: "PUT",
              body: JSON.stringify({
                enc_key_bundle: encryptedBundle,
                bundle_version: base.bundleVersion,
                expected_bundle_revision: expectedRevision,
                expected_bundle_revision_generation: expectedGeneration,
              }),
            },
            base.token,
          );
          try {
            if (requireBundleRevisionGeneration(response?.bundle_revision_generation) !== expectedGeneration) {
              throw new Error("Server changed the encrypted bundle restore generation during write.");
            }
            return requireBundleRevision(response?.bundle_revision);
          } catch {
            throw Object.assign(new Error("Server omitted or changed the committed bundle CAS metadata."), { status: 502 });
          }
        },
        readLatest,
      });

      const current = sessionRef.current;
      if (!current || current.token !== base.token || current.userId !== base.userId || current.deviceId !== base.deviceId) return;
      if (!shouldInstallBundleRevision(current.bundleRevision, result.revision)) return;
      persistSession({
        ...current,
        bundle: result.bundle,
        bundleRevision: result.revision,
        bundleRevisionGeneration: result.generation,
      });
    },
    [apiFetch, persistSession],
  );

  const syncRoomKeys = useCallback(
    async (sess: SessionData) => {
      const [res, membersRes] = await Promise.all([
        apiFetch("/api/room/keys", {}, sess.token),
        apiFetch("/api/room/members", {}, sess.token),
      ]);
      if (!Array.isArray(res.keys)) {
        throw new Error("Server omitted the room-key list; refusing to sync unsigned grants.");
      }
      const keys = res.keys as { epoch: number; encrypted_room_key: string; granted_by?: string; grant_batch_id: string }[];
      if (keys.some((key) => !key || typeof key.grant_batch_id !== "string")) {
        throw new Error("Server omitted explicit room-key grant provenance; refusing to sync unsigned grants.");
      }
      const epochCommitProofs = parseRoomKeyEpochCommitProofs(res.epoch_commits);
      const grantBatchProofList = parseRoomKeyGrantBatchProofs(res.grant_batches);
      // Old commit rows are returned with empty signatures for compatibility;
      // only non-legacy signed commits establish the proof-required path.
      const committedEpochs = getSignedRoomKeyEpochs(epochCommitProofs);
      if (!Array.isArray(membersRes?.members)) {
        throw new Error("Server omitted the member identity directory; refusing to verify room-key epoch signers.");
      }
      const adminUserIds = new Set<string>();
      const rawMembers = membersRes.members as Array<{
        user_id?: string; role?: string; is_bot?: boolean; auth_pubkey?: string;
        identity_pubkey?: string; pqc_kem_pubkey?: string; key_generation?: number;
        key_record_signature?: string; key_record_signer_user_id?: string;
      }>;
      const trustedDirectoryMembers = rawMembers.filter(
        (member) => member.user_id === sess.userId || member.role === "admin",
      );
      await verifyAndPinMemberKeyRecords(trustedDirectoryMembers);
      const selfMember = rawMembers.find((member) => member.user_id === sess.userId);
      if (!selfMember || selfMember.auth_pubkey !== b64uEncode(authPublicKey(sess.bundle)) ||
          selfMember.identity_pubkey !== b64uEncode(identityPublicKey(sess.bundle))) {
        throw new Error("Server member directory does not match the locally unlocked account identity keys.");
      }
      if (selfMember.pqc_kem_pubkey) {
        const localSeed = sess.bundle.mlkem_seed ? b64uDecode(sess.bundle.mlkem_seed) : new Uint8Array();
        if (localSeed.length !== 64 || b64uEncode(generateMLKEM1024Keypair(localSeed).publicKey) !== selfMember.pqc_kem_pubkey) {
          throw new Error("Server member directory ML-KEM key does not match the locally unlocked private seed.");
        }
      }
      const memberAuthPubkeys = new Map<string, Uint8Array>();
      for (const m of rawMembers) {
        if (m?.role === "admin" && typeof m.user_id === "string" && m.user_id) {
          adminUserIds.add(m.user_id);
        }
        if (!m.is_bot && m.role === "admin" && typeof m?.user_id === "string" && typeof m.auth_pubkey === "string" && m.auth_pubkey) {
          try {
            const publicKey = b64uDecode(m.auth_pubkey);
            if (publicKey.length === 32) memberAuthPubkeys.set(m.user_id, publicKey);
          } catch {}
        }
      }
      const signedGrantProofs = collectRoomKeyEpochGrantProofs(
        epochCommitProofs,
        sess.userId,
        authPublicKey(sess.bundle),
        memberAuthPubkeys,
        adminUserIds,
      );
      const signedGrantBatchProofs = collectRoomKeyGrantBatchProofs(
        grantBatchProofList,
        sess.userId,
        "user",
        sess.userId,
        authPublicKey(sess.bundle),
        memberAuthPubkeys,
        adminUserIds,
      );
      let changed = false;
      const nextBundle: UserKeyBundle = {
        ...sess.bundle,
        room_keys: { ...sess.bundle.room_keys },
      };
      const sortedKeys = [...keys].sort((a, b) => Number(a.epoch || 0) - Number(b.epoch || 0));
      for (const k of sortedKeys) {
        const epNum = Number(k.epoch || 0);
        const ep = String(epNum);
        const existingEpochs = Object.keys(nextBundle.room_keys)
          .map(Number)
          .filter((n) => Number.isInteger(n) && n >= 1);
        const signedGrant = signedGrantProofs.get(epNum);
        if (signedGrant && (!signedGrant.valid || !signedGrant.actorUserIds.length || !roomKeyEnvelopeHashMatches(k.encrypted_room_key, signedGrant.envelopeHash))) {
          continue;
        }
        const hasBatchGrantProof = hasVerifiedRoomKeyGrantBatch(
          epNum, k.encrypted_room_key, k.grant_batch_id, signedGrantBatchProofs,
        );
        const batchGrant = signedGrantBatchProofs.get(epNum);
        // A non-empty grant_batch_id is a mandatory proof reference. If the
        // row is a legacy unsigned grant, an independently returned valid
        // batch proof may still re-attest it; otherwise only pre-signed-era
        // compatibility records are eligible for the unsigned path.
        if (k.grant_batch_id && !hasBatchGrantProof) continue;
        if (batchGrant && !hasBatchGrantProof) continue;
        // A signed epoch may be granted either by its original transition or
        // by a separately signed historical batch for a later recipient.
        if (committedEpochs.has(epNum) &&
            !hasVerifiedRoomKeyEpochGrantProof(epNum, k.encrypted_room_key, committedEpochs, signedGrantProofs) &&
            !hasBatchGrantProof) continue;
        if (
          !shouldAcceptSyncedRoomKey({
            epoch: epNum,
            // Signed transitions are authoritative for grant provenance. This
            // also permits a later admin to re-attest an immutable historical
            // envelope whose original granted_by field names an older admin.
            grantedBy: batchGrant?.actorUserIds[0] || signedGrant?.actorUserIds[0] || String(k.granted_by || ""),
            selfUserId: sess.userId,
            adminUserIds,
            existingEpochs,
          })
        ) {
          continue;
        }
        try {
          const rk = await unsealRoomKeyAny(k.encrypted_room_key, nextBundle, undefined, {
            roomScope: "global",
            epoch: epNum,
            recipientType: "user",
            recipientId: sess.userId,
          });
          if (rk.byteLength !== 32) continue;
          nextBundle.room_keys[ep] = b64uEncode(rk);
          changed = true;
        } catch {}
      }
      if (changed) {
        const current = sessionRef.current;
        if (!current || current.token !== sess.token || current.userId !== sess.userId || current.deviceId !== sess.deviceId) return;
        // A grant read must not replace a bundle advanced while it was awaiting
        // network/crypto operations. Only merge newly accepted, absent epochs.
        const roomKeys = { ...current.bundle.room_keys };
        let merged = false;
        for (const [epoch, key] of Object.entries(nextBundle.room_keys)) {
          if (Object.hasOwn(sess.bundle.room_keys, epoch) || Object.hasOwn(roomKeys, epoch)) continue;
          roomKeys[epoch] = key;
          merged = true;
        }
        if (!merged) return;
        const bundle = { ...current.bundle, room_keys: roomKeys };
        await persistBundleCAS(current, bundle);
      }
    },
    [apiFetch, persistBundleCAS],
  );

  const waitForCaptcha = useCallback(
    async (challengeId: string): Promise<string> => {
      const deadline = Date.now() + 4 * 60 * 1000;
      while (Date.now() < deadline) {
        const status = await apiFetch(
          "/api/auth/captcha/status",
          {
            method: "POST",
            body: JSON.stringify({ challenge_id: challengeId }),
          },
          "",
        );
        if (status.completed === true && typeof status.captcha_grant === "string") {
          return status.captcha_grant;
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      throw new Error(tRef.current("auth.session.captchaExpired"));
    },
    [apiFetch],
  );

  const rethrowCaptchaRequired = (error: unknown): boolean => {
    if (typeof error === "object" && error !== null && "data" in error) {
      const data = (error as { data?: Record<string, unknown> }).data;
      if (data?.captcha_required === true) throw error;
    }
    return false;
  };

  const handleStartSetup = useCallback(
    async (setupToken: string, username: string, encryptionPassword: string, captchaGrant?: string) => {
      setAuthError(null);
      try {
        const deviceId = getTabDeviceId();
        const roomKey = randomBytes(32);
        const kdfSalt = randomBytes(16);
        const kek = await deriveKekFromPassword(encryptionPassword, kdfSalt);
        const kekB64 = b64uEncode(kek);
        const bundle = generateBundle(roomKey);
        const encB = encryptBundle(bundle, kek);
        const userId = safeUUID();
        const idPub = identityPublicKey(bundle);
        const keyRecordSignature = signAccountKeyRecord(bundle, userId, 1, idPub);
        const sealedRoomKey = await sealRoomKeyV3ForRecipient(roomKey, idPub, {
          roomScope: "global", epoch: 1, recipientType: "user", recipientId: userId,
        });
        const res = await apiFetch("/api/setup", {
          method: "POST",
          body: JSON.stringify({
            user_id: userId,
            key_generation: 1,
            key_record_signature: keyRecordSignature,
            setup_token: setupToken,
            username,
            device_id: deviceId,
            device_name: "Web Browser",
            bundle_version: 2,
            kdf_salt: b64uEncode(kdfSalt),
            auth_pubkey: b64uEncode(authPublicKey(bundle)),
            identity_pubkey: b64uEncode(idPub),
            enc_key_bundle: encB,
            encrypted_room_key: sealedRoomKey,
            captcha_grant: captchaGrant,
          }),
        });
        setPendingTotp({
          username,
          secret: res.totp_secret,
          uri: res.otpauth_uri,
          deviceId,
          kekB64,
          bundleVersion: 2,
          bundleRevision: requireBundleRevision(res.bundle_revision ?? 1),
          bundle,
        });
      } catch (e) {
        rethrowCaptchaRequired(e);
        setAuthError((e as Error).message);
      }
    },
    [apiFetch, getTabDeviceId],
  );

  const handleStartRegister = useCallback(
    async (inviteCode: string, username: string, encryptionPassword: string, captchaGrant?: string) => {
      setAuthError(null);
      try {
        const deviceId = getTabDeviceId();
        const kdfSalt = randomBytes(16);
        const kek = await deriveKekFromPassword(encryptionPassword, kdfSalt);
        const kekB64 = b64uEncode(kek);
        const bundle = generateBundle();
        const encB = encryptBundle(bundle, kek);
        const userId = safeUUID();
        const idPub = identityPublicKey(bundle);
        const keyRecordSignature = signAccountKeyRecord(bundle, userId, 1, idPub);
        const res = await apiFetch("/api/register", {
          method: "POST",
          body: JSON.stringify({
            user_id: userId,
            key_generation: 1,
            key_record_signature: keyRecordSignature,
            invite_code: inviteCode,
            username,
            device_id: deviceId,
            device_name: "Web Browser",
            bundle_version: 2,
            kdf_salt: b64uEncode(kdfSalt),
            auth_pubkey: b64uEncode(authPublicKey(bundle)),
            identity_pubkey: b64uEncode(idPub),
            enc_key_bundle: encB,
            captcha_grant: captchaGrant,
          }),
        });
        setPendingTotp({
          username,
          secret: res.totp_secret,
          uri: res.otpauth_uri,
          deviceId,
          kekB64,
          bundleVersion: 2,
          bundleRevision: requireBundleRevision(res.bundle_revision ?? 1),
          bundle,
        });
      } catch (e) {
        rethrowCaptchaRequired(e);
        setAuthError((e as Error).message);
      }
    },
    [apiFetch, getTabDeviceId],
  );

  const handleVerifyTotp = useCallback(
    async (code: string, captchaGrant?: string) => {
      if (!pendingTotp) return;
      setAuthError(null);
      try {
        const res = await apiFetch("/api/auth/verify-totp", {
          method: "POST",
          body: JSON.stringify({
            username: pendingTotp.username,
            device_id: pendingTotp.deviceId,
            device_name: "Web Browser",
            code,
            captcha_grant: captchaGrant,
          }),
        });
        const sess: SessionData = {
          token: res.session_token,
          userId: res.user_id,
          username: res.username,
          role: res.role,
          deviceId: res.device_id,
          kekB64: pendingTotp.kekB64,
          bundleVersion: pendingTotp.bundleVersion,
          bundleRevision: requireBundleRevision(res.bundle_revision ?? pendingTotp.bundleRevision),
          bundleRevisionGeneration: requireBundleRevisionGeneration(res.bundle_revision_generation),
          bundle: pendingTotp.bundle,
        };
        const resetPrompt = createTotpResetPrompt(sess, res);
        setPendingTotp(null);
        persistSession(sess);
        if (resetPrompt) setTotpResetPrompt(resetPrompt);
      } catch (e) {
        rethrowCaptchaRequired(e);
        setAuthError((e as Error).message);
      }
    },
    [apiFetch, pendingTotp, persistSession],
  );

  const handleLogin = useCallback(
    async (username: string, code: string, encryptionPassword: string, confirmEncryptionPassword: string, captchaGrant?: string) => {
      setAuthError(null);
      try {
        const prelogin = await apiFetch(`/api/auth/prelogin?username=${encodeURIComponent(username)}`, {}, "");
        if (Number(prelogin.bundle_version || 1) === 1 && encryptionPassword !== confirmEncryptionPassword) {
          throw new Error(tRef.current("auth.session.legacyMigrationConfirmRequired"));
        }
        let deviceId = getTabDeviceId();
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        let res: Record<string, any>;
        try {
          res = await apiFetch("/api/auth/login-totp", {
            method: "POST",
            body: JSON.stringify({
              username,
              device_id: deviceId,
              device_name: "Web Browser",
              code,
              captcha_grant: captchaGrant,
            }),
          });
        } catch (err) {
          if (
            (err as { status?: number })?.status === 403 &&
            /device is not available/i.test((err as Error).message || "")
          ) {
            deviceId = safeUUID();
            try {
              sessionStorage.setItem("hc_tab_device_id", deviceId);
            } catch {}
            res = await apiFetch("/api/auth/login-totp", {
              method: "POST",
              body: JSON.stringify({
                username,
                device_id: deviceId,
                device_name: "Web Browser",
                code,
                captcha_grant: captchaGrant,
              }),
            });
          } else {
            throw err;
          }
        }
        const unlocked = await unlockLoginBundle(res, username, encryptionPassword, confirmEncryptionPassword, apiFetch);
        const sess: SessionData = {
          token: res.session_token,
          userId: res.user_id,
          username: res.username,
          role: res.role,
          deviceId: res.device_id,
          kekB64: unlocked.kekB64,
          bundleVersion: unlocked.bundleVersion,
          bundleRevision: unlocked.bundleRevision,
          bundleRevisionGeneration: unlocked.bundleRevisionGeneration,
          bundle: unlocked.bundle,
        };
        const resetPrompt = createTotpResetPrompt(sess, res);
        persistSession(sess);
        if (resetPrompt) setTotpResetPrompt(resetPrompt);
      } catch (e) {
        rethrowCaptchaRequired(e);
        setAuthError((e as Error).message);
      }
    },
    [apiFetch, getTabDeviceId, persistSession],
  );

  const handleRegisterPqcKey = useCallback(
    async (seed64: Uint8Array, publicKey: Uint8Array) => {
      const sess = sessionRef.current;
      if (!sess) throw new Error(tRef.current("auth.session.noActiveSessionPqc"));
      if (seed64.length !== 64 || publicKey.length !== 1568) throw new Error("Invalid ML-KEM-1024 keypair size.");
      if (!sess.kekB64 || sess.bundleVersion !== 2) throw new Error("A server-blind v2 encrypted bundle is required before registering a PQC key.");
      const seedB64 = b64uEncode(seed64);
      if (sess.bundle.mlkem_seed && sess.bundle.mlkem_seed !== seedB64) {
        throw new Error("ML-KEM private seed is immutable; replacing it requires an explicit key-rotation protocol.");
      }
      const derived = generateMLKEM1024Keypair(seed64);
      if (!equalBytes(derived.publicKey, publicKey)) {
        throw new Error("ML-KEM public key does not match the private seed.");
      }

      const sessionGeneration = requireBundleRevisionGeneration(sess.bundleRevisionGeneration);
      const preservesSessionRoomKeys = (sourceBundle: UserKeyBundle) => preservesRoomKeys(sess.bundle, sourceBundle);
      const buildRegistration = (sourceBundle: UserKeyBundle, expectedRevision: number, expectedGeneration: string) => {
        if (!preservesSessionRoomKeys(sourceBundle)) {
          throw new Error("The latest encrypted bundle no longer contains every accepted session room key; re-authenticate before PQC enrollment.");
        }
        if (sourceBundle.mlkem_seed && sourceBundle.mlkem_seed !== seedB64) {
          throw new Error("Another session registered a different immutable ML-KEM private seed.");
        }
        const nextBundle: UserKeyBundle = { ...sourceBundle, mlkem_seed: seedB64 };
        const encB = encryptBundle(nextBundle, b64uDecode(sess.kekB64));
        const identityPub = identityPublicKey(nextBundle);
        const keyRecordSignature = signAccountKeyRecord(nextBundle, sess.userId, 2, identityPub, publicKey);
        const body = {
          pqc_kem_pubkey: b64uEncode(publicKey),
          enc_key_bundle: encB,
          bundle_version: 2,
          expected_bundle_revision: expectedRevision,
          expected_bundle_revision_generation: expectedGeneration,
          key_generation: 2,
          key_record_signature: keyRecordSignature,
        };
        return { nextBundle, encB, identityPub, keyRecordSignature, body };
      };
      const isCommitted = (status: Record<string, unknown>, registration: ReturnType<typeof buildRegistration>) =>
        status?.pqc_kem_pubkey === registration.body.pqc_kem_pubkey &&
        status?.bundle_version === registration.body.bundle_version &&
        status?.key_generation === registration.body.key_generation &&
        status?.key_record_signature === registration.keyRecordSignature &&
        status?.bundle_revision_generation === registration.body.expected_bundle_revision_generation &&
        Number.isSafeInteger(Number(status?.bundle_revision)) && Number(status.bundle_revision) > registration.body.expected_bundle_revision;
      const sendRegistration = async (registration: ReturnType<typeof buildRegistration>) =>
        apiFetch("/api/users/me/pqc-key", { method: "PUT", body: JSON.stringify(registration.body) }, sess.token);
      const readCommittedStatus = async (registration: ReturnType<typeof buildRegistration>) => {
        const status = await apiFetch("/api/users/me/pqc-key", {}, sess.token);
        if (!isCommitted(status, registration)) return null;
        const latestState = await apiFetch("/api/users/me/bundle", {}, sess.token);
        if (latestState.bundle_cas_version !== 2 || Number(latestState.bundle_version) !== 2) return null;
        if (requireBundleRevisionGeneration(latestState.bundle_revision_generation) !== registration.body.expected_bundle_revision_generation) return null;
        const revision = requireBundleRevision(latestState.bundle_revision);
        const statusRevision = requireBundleRevision(status.bundle_revision);
        if (revision < statusRevision) return null;
        const latestBundle = decryptBundle(String(latestState.enc_key_bundle || ""), b64uDecode(sess.kekB64));
        if (latestBundle.mlkem_seed !== seedB64) return null;
        if (!preservesRoomKeys(registration.nextBundle, latestBundle) || !preservesSessionRoomKeys(latestBundle)) return null;
        if (
          !equalBytes(authPublicKey(latestBundle), authPublicKey(sess.bundle)) ||
          !equalBytes(identityPublicKey(latestBundle), identityPublicKey(sess.bundle))
        ) {
          throw new Error("Account key material changed in another session; re-authenticate before reconciling PQC enrollment.");
        }
        return { bundle: latestBundle, revision, generation: registration.body.expected_bundle_revision_generation };
      };

      const initialState = await apiFetch("/api/users/me/bundle", {}, sess.token);
      if (initialState.bundle_cas_version !== 2 || Number(initialState.bundle_version) !== 2) {
        throw new Error("The server does not support the authenticated bundle CAS contract; refusing PQC enrollment.");
      }
      const initialGeneration = requireBundleRevisionGeneration(initialState.bundle_revision_generation);
      if (initialGeneration !== sessionGeneration) {
        throw new Error("The encrypted bundle restore generation changed; re-authenticate before PQC enrollment.");
      }
      const initialRevision = requireBundleRevision(initialState.bundle_revision);
      if (initialRevision < (sess.bundleRevision || 1)) {
        throw new Error("The server bundle revision moved backwards; re-authenticate before PQC enrollment.");
      }
      const initialBundle = decryptBundle(String(initialState.enc_key_bundle || ""), b64uDecode(sess.kekB64));
      if (
        !equalBytes(authPublicKey(initialBundle), authPublicKey(sess.bundle)) ||
        !equalBytes(identityPublicKey(initialBundle), identityPublicKey(sess.bundle)) ||
        !preservesSessionRoomKeys(initialBundle) ||
        (initialBundle.mlkem_seed !== undefined && initialBundle.mlkem_seed !== seedB64)
      ) {
        throw new Error("Account key material changed in another session; re-authenticate before PQC enrollment.");
      }
      let registration = buildRegistration(initialBundle, initialRevision, initialGeneration);
      let committedRevision: number;
      try {
        const response = await sendRegistration(registration);
        if (requireBundleRevisionGeneration(response?.bundle_revision_generation) !== initialGeneration) {
          throw new Error("Server changed the encrypted bundle restore generation during PQC enrollment.");
        }
        committedRevision = requireBundleRevision(response?.bundle_revision);
      } catch (error) {
        let alreadyCommitted: { bundle: UserKeyBundle; revision: number } | null = null;
        try {
          alreadyCommitted = await readCommittedStatus(registration);
        } catch {
          throw error;
        }
        if (alreadyCommitted !== null) {
          committedRevision = alreadyCommitted.revision;
          registration = { ...registration, nextBundle: alreadyCommitted.bundle };
        } else if ((error as { status?: number })?.status === 409) {
          const latestState = await apiFetch(
            "/api/users/me/bundle",
            {},
            sess.token,
          );
          if (latestState.bundle_cas_version !== 2 || Number(latestState.bundle_version) !== 2) throw error;
          if (requireBundleRevisionGeneration(latestState.bundle_revision_generation) !== sessionGeneration) {
            throw new Error("The encrypted bundle restore generation changed; re-authenticate before PQC enrollment.");
          }
          const latestRevision = requireBundleRevision(latestState.bundle_revision);
          const latestBundle = decryptBundle(String(latestState.enc_key_bundle || ""), b64uDecode(sess.kekB64));
          const preservesCurrentSessionRoomKeys = preservesSessionRoomKeys(latestBundle);
          if (
            !equalBytes(authPublicKey(latestBundle), authPublicKey(sess.bundle)) ||
            !equalBytes(identityPublicKey(latestBundle), identityPublicKey(sess.bundle)) ||
            !preservesCurrentSessionRoomKeys ||
            (sess.bundle.mlkem_seed !== undefined && latestBundle.mlkem_seed !== sess.bundle.mlkem_seed)
          ) {
            throw new Error("Account key material changed in another session; re-authenticate before PQC enrollment.");
          }
          registration = buildRegistration(latestBundle, latestRevision, sessionGeneration);
          try {
            const response = await sendRegistration(registration);
            if (requireBundleRevisionGeneration(response?.bundle_revision_generation) !== sessionGeneration) {
              throw new Error("Server changed the encrypted bundle restore generation during PQC enrollment.");
            }
            committedRevision = requireBundleRevision(response?.bundle_revision);
          } catch (retryError) {
            try {
              const retryCommitted = await readCommittedStatus(registration);
              if (retryCommitted === null) throw retryError;
              committedRevision = retryCommitted.revision;
              registration = { ...registration, nextBundle: retryCommitted.bundle };
            } catch {
              throw retryError;
            }
          }
        } else {
          throw error;
        }
      }

      await pinVerifiedAccountKeyRecord(
        sess.userId,
        authPublicKey(registration.nextBundle),
        registration.identityPub,
        publicKey,
        2,
      );
      const current = sessionRef.current;
      if (
        current && current.token === sess.token && current.userId === sess.userId && current.deviceId === sess.deviceId &&
        shouldInstallBundleRevision(current.bundleRevision, committedRevision)
      ) {
        persistSession({
          ...current,
          bundle: registration.nextBundle,
          bundleRevision: committedRevision,
          bundleRevisionGeneration: sessionGeneration,
        });
      }
    },
    [apiFetch, persistSession],
  );

  const handlePasskeyLogin = useCallback(
    async (username: string, encryptionPassword: string, confirmEncryptionPassword: string) => {
      setAuthError(null);
      if (!isWebAuthnAvailable()) {
        const msg = tRef.current("auth.session.passkeyUnsupported");
        setAuthError(msg);
        throw new Error(msg);
      }
      try {
        const cleanUser = username.trim();
        if (!cleanUser) throw new Error(tRef.current("auth.session.passkeyEnterUsername"));
        const prelogin = await apiFetch(`/api/auth/prelogin?username=${encodeURIComponent(cleanUser)}`, {}, "");
        if (Number(prelogin.bundle_version || 1) === 1 && encryptionPassword !== confirmEncryptionPassword) {
          throw new Error(tRef.current("auth.session.legacyMigrationConfirmRequired"));
        }
        const begin = await apiFetch(
          "/api/auth/passkeys/login/begin",
          { method: "POST", body: JSON.stringify({ username: cleanUser }) },
          "",
        );
        const publicKey = parsePasskeyRequestOptions(begin);
        const assertion = (await navigator.credentials.get({ publicKey })) as PublicKeyCredential | null;
        if (!assertion) throw new Error(tRef.current("auth.session.passkeyCancelled"));
        const resp = assertion.response as AuthenticatorAssertionResponse;
        const deviceId = getTabDeviceId();
        const res = await apiFetch(
          "/api/auth/passkeys/login/finish",
          {
            method: "POST",
            body: JSON.stringify({
              challenge: begin.challenge,
              cred_id: b64uEncode(new Uint8Array(assertion.rawId)),
              device_id: deviceId,
              device_name: "Web Browser (Passkey)",
              client_data_json: b64uEncode(new Uint8Array(resp.clientDataJSON)),
              authenticator_data: b64uEncode(new Uint8Array(resp.authenticatorData)),
              signature: b64uEncode(new Uint8Array(resp.signature)),
            }),
          },
          "",
        );
        const unlocked = await unlockLoginBundle(res, cleanUser, encryptionPassword, confirmEncryptionPassword, apiFetch);
        persistSession({
          token: res.session_token,
          userId: res.user_id,
          username: res.username,
          role: res.role,
          deviceId: res.device_id,
          kekB64: unlocked.kekB64,
          bundleVersion: unlocked.bundleVersion,
          bundleRevision: unlocked.bundleRevision,
          bundleRevisionGeneration: unlocked.bundleRevisionGeneration,
          bundle: unlocked.bundle,
        });
      } catch (e) {
        const msg = (e as Error).message || tRef.current("auth.session.passkeyFailed");
        setAuthError(msg);
        throw e;
      }
    },
    [apiFetch, getTabDeviceId, persistSession],
  );

  return {
    session,
    sessionRef,
    authError,
    setAuthError,
    pendingTotp,
    setPendingTotp,
    totpResetPrompt,
    setTotpResetPrompt,
    adminResetTempCode,
    setAdminResetTempCode,
    bcRef,
    persistSession,
    currentRoomKey,
    currentRoomKeyRef,
    apiFetch,
    syncRoomKeys,
    waitForCaptcha,
    handleStartSetup,
    handleStartRegister,
    handleVerifyTotp,
    handleLogin,
    handlePasskeyLogin,
    handleRegisterPqcKey,
  };
}
