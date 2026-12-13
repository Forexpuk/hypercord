"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, ShieldCheck, Fingerprint, History, Trash2 } from "lucide-react";
import { copyToClipboard } from "@/lib/sound";
import { b64uDecode, b64uEncode } from "@/lib/crypto";
import { generateMLKEM1024Keypair } from "@/lib/pqc-crypto";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import { formatCoreDateTime, formatCoreMessage, type CoreMessageLookup } from "@/lib/localization/core-messages";
import { isWebAuthnAvailable, parsePasskeyCreationOptions } from "@/lib/webauthn";

type HttpMessageKey = "settings.securityV2.recovery.http" | "settings.securityV2.passkey.http" | "settings.securityV2.passkey.deleteHttp" | "settings.securityV2.pqc.http";
type PlainMessageKey = "settings.securityV2.recovery.error" | "settings.securityV2.passkey.unsupported" | "settings.securityV2.passkey.cancelled" | "settings.securityV2.passkey.noAttestationObject" | "settings.securityV2.passkey.serverUpdateRequired" | "settings.securityV2.passkey.clientUpdateRequired" | "settings.securityV2.passkey.proofUnavailable" | "settings.securityV2.passkey.added" | "settings.securityV2.passkey.error" | "settings.securityV2.pqc.saved" | "settings.securityV2.pqc.registered" | "settings.securityV2.pqc.error";
type OperationMessage = {key: PlainMessageKey} | {key: HttpMessageKey; status: number};
function renderOperationMessage(t: CoreMessageLookup, message: OperationMessage): string {
  return "status" in message ? formatCoreMessage(t, message.key, {status: message.status}) : t(message.key);
}

interface PasskeyItem {
  cred_id: string;
  name: string;
  alg: number;
  sign_count: number;
  created_at: number;
  last_used?: number;
}

interface AuditEntry {
  audit_id: number;
  created_at: number;
  actor_user_id: string;
  actor_role: string;
  ip: string;
  action: string;
  target: string;
  outcome: string;
  detail: string;
}

export function SecurityV2Panel({
  token,
  role,
  pqcSeed,
  onRegisterPqcKey,
  onSignPasskeyRegistrationChallenge,
}: {
  token?: string;
  role: string;
  pqcSeed?: string;
  onRegisterPqcKey?: (seed64: Uint8Array, publicKey: Uint8Array) => Promise<void>;
  onSignPasskeyRegistrationChallenge?: (
    challenge: string,
    credentialId: Uint8Array,
    clientDataJSON: Uint8Array,
    registrationPayload: Uint8Array,
  ) => string;
}) {
  const t = useCoreMessages();
  // TOTP recovery codes
  const [recoveryCount, setRecoveryCount] = useState<{ remaining: number; total: number } | null>(null);
  const [generatedCodes, setGeneratedCodes] = useState<string[] | null>(null);
  const [recoveryErr, setRecoveryErr] = useState<OperationMessage | null>(null);
  const [copiedCodes, setCopiedCodes] = useState(false);

  // Passkeys (WebAuthn)
  const [passkeys, setPasskeys] = useState<PasskeyItem[]>([]);
  const [passkeyName, setPasskeyName] = useState("");
  const [passkeyMsg, setPasskeyMsg] = useState<OperationMessage | null>(null);
  const [passkeySupported, setPasskeySupported] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);

  // PQC ML-KEM-1024
  const [pqcStatus, setPqcStatus] = useState<OperationMessage | null>(null);

  // Admin audit log
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [showAudit, setShowAudit] = useState(false);

  const loadStatus = useCallback(async () => {
    if (!token) return;
    try {
      const [recRes, pkRes, pqcRes] = await Promise.all([
        fetch("/api/users/me/totp/recovery-codes", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/auth/passkeys", { headers: { Authorization: `Bearer ${token}` } }),
        fetch("/api/users/me/pqc-key", { headers: { Authorization: `Bearer ${token}` } }),
      ]);
      if (recRes.ok) {
        const d = await recRes.json();
        setRecoveryCount({ remaining: d.remaining ?? 0, total: d.total ?? 0 });
      }
      if (pkRes.ok) {
        const d = await pkRes.json();
        setPasskeys(Array.isArray(d.credentials) ? d.credentials : []);
      }
      if (pqcRes.ok) {
        const d = await pqcRes.json();
        setPqcStatus(d.registered ? {key: "settings.securityV2.pqc.registered"} : null);
      }
    } catch {}
  }, [token]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    let generation = 0;
    const refreshSupport = () => {
      const current = ++generation;
      void isWebAuthnAvailable().then(supported => {
        if (generation === current) setPasskeySupported(supported);
      });
    };
    refreshSupport();
    window.addEventListener("hc-webauthn-support-changed", refreshSupport);
    return () => { ++generation; window.removeEventListener("hc-webauthn-support-changed", refreshSupport); };
  }, []);

  const handleGenerateRecoveryCodes = async () => {
    if (!token || busy) return;
    setBusy(true);
    setRecoveryErr(null);
    try {
      const res = await fetch("/api/users/me/totp/recovery-codes", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        setRecoveryErr({key: "settings.securityV2.recovery.http", status: res.status});
        return;
      }
      if (Array.isArray(data?.codes)) {
        setGeneratedCodes(data.codes);
        setRecoveryCount({ remaining: data.remaining ?? data.codes.length, total: data.total ?? data.codes.length });
      }
    } catch {
      setRecoveryErr({key: "settings.securityV2.recovery.error"});
    } finally {
      setBusy(false);
    }
  };

  const handleEnrollPQC = async () => {
    if (!token || busy) return;
    setBusy(true);
    setPqcStatus(null);
    try {
      const statusRes = await fetch("/api/users/me/pqc-key", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!statusRes.ok) {
        setPqcStatus({key: "settings.securityV2.pqc.http", status: statusRes.status});
        return;
      }
      const status = await statusRes.json() as { registered?: boolean; pqc_kem_pubkey?: string };
      const localSeed = pqcSeed ? b64uDecode(pqcSeed) : undefined;
      if (status.registered) {
        if (!localSeed || localSeed.length !== 64 || !status.pqc_kem_pubkey) {
          throw new Error("The server has a registered ML-KEM key but this encrypted bundle has no matching private seed.");
        }
        const existingPair = generateMLKEM1024Keypair(localSeed);
        const serverPublicKey = b64uDecode(status.pqc_kem_pubkey);
        if (serverPublicKey.length !== existingPair.publicKey.length || !existingPair.publicKey.every((byte, index) => byte === serverPublicKey[index])) {
          throw new Error("The local ML-KEM seed does not match the immutable public key registered on the server.");
        }
        setPqcStatus({key: "settings.securityV2.pqc.registered"});
        return;
      }

      if (!onRegisterPqcKey) {
        throw new Error("Atomic encrypted-bundle registration is unavailable; refusing to register an undecryptable public key.");
      }
      const pair = localSeed ? generateMLKEM1024Keypair(localSeed) : generateMLKEM1024Keypair();
      await onRegisterPqcKey(pair.seed64, pair.publicKey);
      setPqcStatus({key: "settings.securityV2.pqc.saved"});
    } catch {
      setPqcStatus({key: "settings.securityV2.pqc.error"});
    } finally {
      setBusy(false);
    }
  };

  const handleRegisterPasskey = async () => {
    if (!token || busy) return;
    setBusy(true);
    setPasskeyMsg(null);
    try {
      if (!await isWebAuthnAvailable()) {
        setPasskeyMsg({key: "settings.securityV2.passkey.unsupported"});
        return;
      }
      const beginRes = await fetch("/api/auth/passkeys/register/begin", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({registration_proof_version: 2}),
      });
      if (beginRes.status === 426) {
        setPasskeyMsg({key: "settings.securityV2.passkey.clientUpdateRequired"});
        return;
      }
      if (!beginRes.ok) {
        setPasskeyMsg({key: "settings.securityV2.passkey.http", status: beginRes.status});
        return;
      }
      const beginData = await beginRes.json();
      if (beginData.registration_proof_required !== true) {
        setPasskeyMsg({key: "settings.securityV2.passkey.serverUpdateRequired"});
        return;
      }
      if (!onSignPasskeyRegistrationChallenge) {
        setPasskeyMsg({key: "settings.securityV2.passkey.proofUnavailable"});
        return;
      }
      const opts = parsePasskeyCreationOptions(beginData);
      const cred = (await navigator.credentials.create({ publicKey: opts })) as PublicKeyCredential | null;
      if (!cred) {
        setPasskeyMsg({key: "settings.securityV2.passkey.cancelled"});
        return;
      }

      const att = cred.response as AuthenticatorAttestationResponse;
      if (!att.attestationObject || att.attestationObject.byteLength === 0) {
        setPasskeyMsg({key: "settings.securityV2.passkey.noAttestationObject"});
        return;
      }

      const credentialId = new Uint8Array(cred.rawId);
      const clientDataJSON = new Uint8Array(att.clientDataJSON);
      const attestationObject = new Uint8Array(att.attestationObject);
      const authSignature = onSignPasskeyRegistrationChallenge(
        beginData.challenge,
        credentialId,
        clientDataJSON,
        attestationObject,
      );
      const finishRes = await fetch("/api/auth/passkeys/register/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          challenge: beginData.challenge,
          auth_signature: authSignature,
          cred_id: b64uEncode(credentialId),
          name: passkeyName.trim() || "Устройство Passkey",
          client_data_json: b64uEncode(clientDataJSON),
          attestation_object: b64uEncode(attestationObject),
        }),
      });
      if (!finishRes.ok) {
        setPasskeyMsg({key: "settings.securityV2.passkey.http", status: finishRes.status});
        return;
      }
      setPasskeyName("");
      setPasskeyMsg({key: "settings.securityV2.passkey.added"});
      await loadStatus();
    } catch {
      setPasskeyMsg({key: "settings.securityV2.passkey.error"});
    } finally {
      setBusy(false);
    }
  };

  const handleDeletePasskey = async (credId: string) => {
    if (!token) return;
    const res = await fetch(`/api/auth/passkeys/${encodeURIComponent(credId)}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      setPasskeyMsg({key: "settings.securityV2.passkey.deleteHttp", status: res.status});
      return;
    }
    setPasskeyMsg(null);
    await loadStatus();
  };

  const handleLoadAuditLogs = async () => {
    if (!token) return;
    const nextOpen = !showAudit;
    setShowAudit(nextOpen);
    if (!nextOpen) return;
    const res = await fetch("/api/admin/audit-logs?limit=50", {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.ok) {
      const data = await res.json();
      setAuditLogs(Array.isArray(data.entries) ? data.entries : []);
    }
  };

  return (
    <div className="space-y-5 border-t border-zinc-800 pt-4" data-testid="security-v2-panel">
      {/* 1. TOTP One-Time Recovery Codes */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-zinc-400">
              <KeyRound className="h-3.5 w-3.5 text-amber-400" />
              {t("settings.securityV2.recovery.title")}
            </div>
            <div className="text-xs text-zinc-500">
              {recoveryCount
                ? formatCoreMessage(t, "settings.securityV2.recovery.count", recoveryCount)
                : t("settings.securityV2.recovery.help")}
            </div>
          </div>
          <button
            type="button"
            data-testid="generate-recovery-codes-btn"
            disabled={busy}
            onClick={() => void handleGenerateRecoveryCodes()}
            className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500 disabled:opacity-50"
          >
            {t("settings.securityV2.recovery.generate")}
          </button>
        </div>

        {recoveryErr && <div className="text-xs text-rose-400">{renderOperationMessage(t, recoveryErr)}</div>}

        {generatedCodes && (
          <div className="rounded-xl border border-amber-500/40 bg-amber-950/20 p-3 space-y-2">
            <div className="flex items-center justify-between text-xs text-amber-300">
              <span>{t("settings.securityV2.recovery.warning")}</span>
              <button
                type="button"
                onClick={() => {
                  copyToClipboard(generatedCodes.join("\n"));
                  setCopiedCodes(true);
                  setTimeout(() => setCopiedCodes(false), 1800);
                }}
                className="flex items-center gap-1 rounded bg-amber-600/80 px-2 py-1 text-[11px] font-semibold text-white"
              >
                {copiedCodes ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                {t(copiedCodes ? "settings.securityV2.recovery.copied" : "settings.securityV2.recovery.copy")}
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5 font-mono text-xs text-amber-200">
              {generatedCodes.map((c) => (
                <code key={c} className="rounded bg-[#1a1a1f] px-2 py-1 text-center select-all">
                  {c}
                </code>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 2. WebAuthn / Passkeys */}
      <div className="space-y-2 border-t border-white/10 pt-4">
        <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-zinc-400">
          <Fingerprint className="h-3.5 w-3.5 text-[#89acd7]" />
          {t("settings.securityV2.passkey.title")}
        </div>
        <div className="flex gap-2">
          <input
            type="text"
            value={passkeyName}
            onChange={(e) => setPasskeyName(e.target.value)}
            placeholder={t("settings.securityV2.passkey.name")}
            className="flex-1 rounded-lg border border-white/10 bg-[#1a1a1f] px-3 py-1.5 text-xs text-white placeholder-zinc-500"
          />
          <button
            type="button"
            data-testid="register-passkey-btn"
            disabled={busy || passkeySupported !== true || !onSignPasskeyRegistrationChallenge}
            onClick={() => void handleRegisterPasskey()}
            className="rounded-lg bg-[#6986a8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#7b97b8] disabled:opacity-50"
          >
            {t("settings.securityV2.passkey.add")}
          </button>
        </div>
        {passkeyMsg && <div className="text-xs text-[#a4c3e8]">{renderOperationMessage(t, passkeyMsg)}</div>}
        {passkeySupported === false && <div className="text-xs text-zinc-500">{t("settings.securityV2.passkey.unsupported")}</div>}
        {passkeys.length > 0 && (
          <div className="space-y-1.5">
            {passkeys.map((pk) => (
              <div
                key={pk.cred_id}
                className="flex items-center justify-between rounded-lg border border-white/10 bg-[#1a1a1f] px-3 py-2 text-xs"
              >
                <div>
                  <div className="font-semibold text-white">{pk.name}</div>
                  <div className="text-[11px] text-zinc-400">
                    {formatCoreMessage(t, "settings.securityV2.passkey.details", {algorithm: pk.alg === -8 ? "Ed25519" : "ES256 (P-256)", count: pk.sign_count})}
                  </div>
                </div>
                <button
                  type="button"
                  aria-label={formatCoreMessage(t, "settings.securityV2.passkey.delete", {name: pk.name})}
                  onClick={() => void handleDeletePasskey(pk.cred_id)}
                  className="rounded bg-rose-600/20 p-1.5 text-rose-400 hover:bg-rose-600/40"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 3. Post-Quantum Hybrid ML-KEM-1024 + CNSA 2.0 */}
      <div className="space-y-2 border-t border-zinc-800 pt-4">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-1.5 text-xs font-bold uppercase text-zinc-400">
              <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
              {t("settings.securityV2.pqc.title")}
            </div>
            <div className="text-xs text-zinc-500">
              {t("settings.securityV2.pqc.help")}
            </div>
          </div>
          <button
            type="button"
            data-testid="register-pqc-key-btn"
            disabled={busy}
            onClick={() => void handleEnrollPQC()}
            className="shrink-0 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {t("settings.securityV2.pqc.activate")}
          </button>
        </div>
        {pqcStatus && <div className="text-xs text-emerald-300">{renderOperationMessage(t, pqcStatus)}</div>}
      </div>

      {/* 4. Admin Security Audit Log */}
      {role === "admin" && (
        <div className="space-y-2 border-t border-zinc-800 pt-4">
          <button
            type="button"
            data-testid="toggle-audit-logs-btn"
            onClick={() => void handleLoadAuditLogs()}
            className="flex items-center gap-1.5 text-xs font-bold uppercase text-zinc-300 hover:text-white"
          >
            <History className="h-3.5 w-3.5 text-sky-400" />
            {t(showAudit ? "settings.securityV2.audit.hide" : "settings.securityV2.audit.show")}
          </button>
          {showAudit && (
            <div className="max-h-56 overflow-y-auto rounded-lg border border-white/10 bg-[#1a1a1f] p-2.5 font-mono text-[11px] space-y-1">
              {auditLogs.length === 0 ? (
                <div className="text-zinc-500">{t("settings.securityV2.audit.empty")}</div>
              ) : (
                auditLogs.map((e) => (
                  <div key={e.audit_id} className="flex flex-wrap gap-2 border-b border-zinc-800/70 pb-1 text-zinc-300">
                    <span className="text-zinc-500">{formatCoreDateTime(t, new Date(e.created_at * 1000))}</span>
                    <span className={e.outcome === "ok" ? "text-emerald-400" : "text-rose-400"}>[{e.outcome}]</span>
                    <span className="font-semibold text-sky-300">{e.action}</span>
                    {e.detail && <span className="text-zinc-400">{e.detail}</span>}
                  </div>
                ))
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
