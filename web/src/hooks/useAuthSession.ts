"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  authPublicKey,
  b64uDecode,
  b64uEncode,
  decryptLegacyLoginBundle,
  encryptBundle,
  generateBundle,
  identityPublicKey,
  randomBytes,
  safeUUID,
  sha256Hex,
  sealRoomKey,
  roomKeyEnvelopeHashMatches,
  collectRoomKeyEpochGrantProofs,
  getSignedRoomKeyEpochs,
  hasVerifiedRoomKeyEpochGrantProof,
  type RoomKeyEpochCommitProof,
  type UserKeyBundle,
} from "@/lib/crypto";
import { generateMLKEM1024Keypair, unsealRoomKeyAny } from "@/lib/pqc-crypto";
import { clearPersistedWebSession, persistTabDeviceId, retirePersistedWebSession, sanitizeLegacyChatStorage } from "@/lib/session-storage";
import { shouldAcceptSyncedRoomKey } from "@/lib/p2p-signal-guard";
import { getAndroidBridge } from "@/lib/sound";
import { clearDecryptedImageCache } from "@/lib/decrypted-image-cache";
import { clearSessionClientStorage } from "@/lib/session-cleanup";
import type { SessionData } from "@/lib/app-types";

export interface PendingTotpState {
  username: string;
  secret: string;
  uri: string;
  deviceId: string;
  kekB64: string;
  bundle: UserKeyBundle;
}

export interface TotpResetPromptState {
  secret: string;
  uri: string;
  code: string;
  error?: string;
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
    sessionRef.current = session;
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
        setSession(null);
      } else if (ev.data?.type === "channel") {
        onChannelFromBroadcastRef.current(String(ev.data.channelId || "general"));
      }
    };
    return () => bc.close();
  }, []);

  const persistSession = useCallback((s: SessionData | null) => {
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
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(opts.headers as Record<string, string>),
      };
      if (token) headers["Authorization"] = `Bearer ${token}`;
      const res = await fetch(path, { ...opts, headers });
      const data = await res.json().catch(() => ({}));
      if (res.status === 401 && sessionRef.current) {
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

  const syncRoomKeys = useCallback(
    async (sess: SessionData) => {
      const [res, membersRes] = await Promise.all([
        apiFetch("/api/room/keys", {}, sess.token),
        apiFetch("/api/room/members", {}, sess.token).catch(() => ({ members: [] })),
      ]);
      const keys = (res.keys || []) as { epoch: number; encrypted_room_key: string; granted_by?: string }[];
      const epochCommitProofs = Array.isArray(res.epoch_commits) ? (res.epoch_commits as RoomKeyEpochCommitProof[]) : [];
      // Old commit rows are returned with empty signatures for compatibility;
      // only non-legacy signed commits establish the proof-required path.
      const committedEpochs = getSignedRoomKeyEpochs(epochCommitProofs);
      const adminUserIds = new Set<string>();
      if (sess.role === "admin") adminUserIds.add(sess.userId);
      const rawMembers = Array.isArray(membersRes?.members) ? membersRes.members : [];
      const memberAuthPubkeys = new Map<string, Uint8Array>();
      for (const m of rawMembers as Array<{ user_id?: string; role?: string; auth_pubkey?: string }>) {
        if (m?.role === "admin" && typeof m.user_id === "string" && m.user_id) {
          adminUserIds.add(m.user_id);
        }
        if (typeof m?.user_id === "string" && typeof m.auth_pubkey === "string" && m.auth_pubkey) {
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
        // If the server identifies this as a committed epoch, omission of the
        // recipient's proof is not a legacy fallback: reject the grant.
        if (committedEpochs.has(epNum) && !hasVerifiedRoomKeyEpochGrantProof(
          epNum, k.encrypted_room_key, committedEpochs, signedGrantProofs,
        )) continue;
        if (
          !shouldAcceptSyncedRoomKey({
            epoch: epNum,
            // Signed transitions are authoritative for grant provenance. This
            // also permits a later admin to re-attest an immutable historical
            // envelope whose original granted_by field names an older admin.
            grantedBy: signedGrant?.actorUserIds[0] || String(k.granted_by || ""),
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
        const updated = { ...current, bundle };
        sessionRef.current = updated;
        persistSession(updated);
        const encB = encryptBundle(bundle, b64uDecode(current.kekB64));
        await apiFetch(
          "/api/users/me/bundle",
          {
            method: "PUT",
            body: JSON.stringify({ enc_key_bundle: encB, bundle_version: current.bundleVersion || 1 }),
          },
          current.token,
        );
      }
    },
    [apiFetch, persistSession],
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
      throw new Error("Время проверки истекло. Повторите вход.");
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
    async (setupToken: string, username: string, captchaGrant?: string) => {
      setAuthError(null);
      try {
        const deviceId = getTabDeviceId();
        const roomKey = randomBytes(32);
        const kek = randomBytes(32);
        const kekB64 = b64uEncode(kek);
        const bundle = generateBundle(roomKey);
        const encB = encryptBundle(bundle, kek);
        const idPub = identityPublicKey(bundle);
        const sealedRoomKey = sealRoomKey(roomKey, idPub);
        const res = await apiFetch("/api/setup", {
          method: "POST",
          body: JSON.stringify({
            setup_token: setupToken,
            username,
            device_id: deviceId,
            device_name: "Web Browser",
            bundle_version: 1,
            sync_key: kekB64,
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
    async (inviteCode: string, username: string, captchaGrant?: string) => {
      setAuthError(null);
      try {
        const deviceId = getTabDeviceId();
        const kek = randomBytes(32);
        const kekB64 = b64uEncode(kek);
        const bundle = generateBundle();
        const encB = encryptBundle(bundle, kek);
        const res = await apiFetch("/api/register", {
          method: "POST",
          body: JSON.stringify({
            invite_code: inviteCode,
            username,
            device_id: deviceId,
            device_name: "Web Browser",
            bundle_version: 1,
            sync_key: kekB64,
            auth_pubkey: b64uEncode(authPublicKey(bundle)),
            identity_pubkey: b64uEncode(identityPublicKey(bundle)),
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
          bundleVersion: Number(res.bundle_version || 1),
          bundle: pendingTotp.bundle,
        };
        setPendingTotp(null);
        persistSession(sess);
      } catch (e) {
        rethrowCaptchaRequired(e);
        setAuthError((e as Error).message);
      }
    },
    [apiFetch, pendingTotp, persistSession],
  );

  const handleLogin = useCallback(
    async (username: string, code: string, captchaGrant?: string) => {
      setAuthError(null);
      try {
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
        const bundle = decryptLegacyLoginBundle(res.enc_key_bundle, res.sync_key as string | undefined);
        persistSession({
          token: res.session_token,
          userId: res.user_id,
          username: res.username,
          role: res.role,
          deviceId: res.device_id,
          kekB64: String(res.sync_key || ""),
          bundleVersion: Number(res.bundle_version || 1),
          bundle,
        });
        if (res.totp_reset_required) {
          try {
            const setupRes = await apiFetch("/api/users/me/totp/setup", { method: "POST" }, res.session_token);
            setTotpResetPrompt({ secret: setupRes.totp_secret, uri: setupRes.otpauth_uri, code: "" });
          } catch {}
        }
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
      if (!sess) throw new Error("Нет активной сессии для регистрации PQC-ключа.");
      if (seed64.length !== 64 || publicKey.length !== 1568) throw new Error("Invalid ML-KEM-1024 keypair size.");
      if (!sess.kekB64) throw new Error("Encrypted bundle key is unavailable; refusing to register an undecryptable PQC key.");
      if (sess.bundle.mlkem_seed) {
        const existingSeed = b64uDecode(sess.bundle.mlkem_seed);
        if (existingSeed.length !== seed64.length || !existingSeed.every((byte, index) => byte === seed64[index])) {
          throw new Error("ML-KEM private seed is immutable; replacing it requires an explicit key-rotation protocol.");
        }
      }
      const derived = generateMLKEM1024Keypair(seed64);
      if (!derived.publicKey.every((byte, index) => byte === publicKey[index])) {
        throw new Error("ML-KEM public key does not match the private seed.");
      }
      const nextBundle: UserKeyBundle = { ...sess.bundle, mlkem_seed: b64uEncode(seed64) };
      const updated: SessionData = { ...sess, bundle: nextBundle };
      const encB = encryptBundle(nextBundle, b64uDecode(sess.kekB64));
      const body = {
        pqc_kem_pubkey: b64uEncode(publicKey),
        enc_key_bundle: encB,
        bundle_version: sess.bundleVersion || 1,
      };
      try {
        await apiFetch("/api/users/me/pqc-key", { method: "PUT", body: JSON.stringify(body) }, sess.token);
      } catch (error) {
        // A proxy/transport failure can occur after the atomic DB commit. Verify
        // both immutable public key and encrypted-bundle digest before treating
        // any failed response as an idempotent success.
        try {
          const status = await apiFetch("/api/users/me/pqc-key", {}, sess.token);
          if (
            status?.pqc_kem_pubkey !== body.pqc_kem_pubkey ||
            status?.enc_key_bundle_sha256 !== sha256Hex(encB)
          ) throw error;
        } catch {
          throw error;
        }
      }
      persistSession(updated);
    },
    [apiFetch, persistSession],
  );

  const handlePasskeyLogin = useCallback(
    async (username: string) => {
      setAuthError(null);
      if (typeof window === "undefined" || !window.PublicKeyCredential || !navigator.credentials) {
        const msg = "WebAuthn / Passkeys не поддерживаются этим браузером.";
        setAuthError(msg);
        throw new Error(msg);
      }
      try {
        const cleanUser = username.trim();
        if (!cleanUser) throw new Error("Введите имя пользователя для входа по Passkey.");
        const begin = await apiFetch(
          "/api/auth/passkeys/login/begin",
          { method: "POST", body: JSON.stringify({ username: cleanUser }) },
          "",
        );
        const allowCredentials = Array.isArray(begin.allowCredentials)
          ? (begin.allowCredentials as Array<{ id: string; type?: string }>).map((c) => ({
              type: "public-key" as const,
              id: b64uDecode(c.id) as unknown as BufferSource,
            }))
          : undefined;
        const assertion = (await navigator.credentials.get({
          publicKey: {
            challenge: b64uDecode(String(begin.challenge || "")) as unknown as BufferSource,
            rpId: typeof begin.rpId === "string" ? begin.rpId : undefined,
            allowCredentials,
            userVerification: "required",
            timeout: Number(begin.timeout || 120000),
          },
        })) as PublicKeyCredential | null;
        if (!assertion) throw new Error("Вход через Passkey отменён.");
        const resp = assertion.response as AuthenticatorAssertionResponse;
        const deviceId = getTabDeviceId();
        const res = await apiFetch(
          "/api/auth/passkeys/login/finish",
          {
            method: "POST",
            body: JSON.stringify({
              challenge: begin.challenge,
              cred_id: assertion.id,
              device_id: deviceId,
              device_name: "Web Browser (Passkey)",
              client_data_json: b64uEncode(new Uint8Array(resp.clientDataJSON)),
              authenticator_data: b64uEncode(new Uint8Array(resp.authenticatorData)),
              signature: b64uEncode(new Uint8Array(resp.signature)),
            }),
          },
          "",
        );
        const bundle = decryptLegacyLoginBundle(res.enc_key_bundle, res.sync_key as string | undefined);
        persistSession({
          token: res.session_token,
          userId: res.user_id,
          username: res.username,
          role: res.role,
          deviceId: res.device_id,
          kekB64: String(res.sync_key || ""),
          bundleVersion: Number(res.bundle_version || 1),
          bundle,
        });
      } catch (e) {
        const msg = (e as Error).message || "Не удалось войти по Passkey.";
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
