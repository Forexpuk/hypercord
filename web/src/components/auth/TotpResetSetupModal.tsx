"use client";

import React, { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { copyToClipboard } from "@/lib/sound";

type AuthenticatedApiFetch = (
  path: string,
  opts?: RequestInit,
  token?: string,
) => Promise<Record<string, unknown>>;

export function TotpResetSetupModal({
  apiFetch,
  token,
  onDone,
}: {
  apiFetch: AuthenticatedApiFetch;
  token: string;
  onDone: () => void;
}) {
  const [secret, setSecret] = useState("");
  const [otpauthUri, setOtpauthUri] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [loadingSetup, setLoadingSetup] = useState(true);
  const [setupAttempt, setSetupAttempt] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const activeTokenRef = useRef(token);
  const confirmControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    activeTokenRef.current = token;
    return () => {
      // A late setup/confirmation response from this component must never
      // update or dismiss a prompt belonging to a different session.
      activeTokenRef.current = "";
      confirmControllerRef.current?.abort();
      confirmControllerRef.current = null;
    };
  }, [token]);

  useEffect(() => {
    let alive = true;
    const controller = new AbortController();
    setSecret("");
    setOtpauthUri("");
    setQrDataUrl("");
    setCode("");
    setCopied(false);
    setErr("");
    setLoadingSetup(true);

    apiFetch("/api/users/me/totp/setup", {
      method: "POST",
      signal: controller.signal,
    }, token)
      .then((data) => {
        if (
          typeof data.totp_secret !== "string" ||
          !data.totp_secret.trim() ||
          typeof data.otpauth_uri !== "string" ||
          !data.otpauth_uri.trim()
        ) {
          throw new Error("Не удалось подготовить новый TOTP. Повторите попытку.");
        }
        if (alive && activeTokenRef.current === token) {
          setSecret(data.totp_secret);
          setOtpauthUri(data.otpauth_uri);
        }
      })
      .catch((error: unknown) => {
        if (alive && !controller.signal.aborted && activeTokenRef.current === token) {
          setErr(error instanceof Error ? error.message : "Не удалось подготовить новый TOTP. Повторите попытку.");
        }
      })
      .finally(() => {
        if (alive && activeTokenRef.current === token) setLoadingSetup(false);
      });
    return () => {
      alive = false;
      controller.abort();
    };
  }, [apiFetch, token, setupAttempt]);

  useEffect(() => {
    if (!otpauthUri) {
      setQrDataUrl("");
      return;
    }
    let alive = true;
    import("qrcode")
      .then(({ default: QRCode }) => QRCode.toDataURL(otpauthUri, { width: 200, margin: 1 }))
      .then((url) => {
        if (alive) setQrDataUrl(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [otpauthUri]);

  return (
    <div data-testid="totp-reset-modal" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
      <div className="w-full max-w-sm rounded-2xl border border-white/10 bg-[#242429] p-5 shadow-2xl">
        <h3 className="text-base font-bold text-[#f3f3f6]">Привязка нового TOTP</h3>
        <p className="mt-1 text-xs text-[#9e9eaa]">
          Ваш TOTP был сброшен администратором. Отсканируйте QR-код в Google Authenticator (или введите ключ вручную) и введите 6-значный код.
        </p>
        {qrDataUrl && (
          <div className="mt-3 flex justify-center">
            <img src={qrDataUrl} alt="TOTP QR" className="rounded-lg bg-white p-2" />
          </div>
        )}
        {secret && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-[#1a1a1f] px-3 py-2">
            <div className="min-w-0">
              <div className="text-[10px] uppercase text-[#8a8a98]">Секретный ключ</div>
              <div className="truncate select-all font-mono text-xs font-bold text-[#9dc4ef]">{secret}</div>
            </div>
            <button
              type="button"
              onClick={async () => {
                if (await copyToClipboard(secret)) {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 1500);
                }
              }}
              className="shrink-0 rounded bg-white/10 p-1.5 text-[#e2e2e8] hover:bg-white/15"
              title="Копировать ключ"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[#78cdb3]" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>
        )}
        {loadingSetup && !secret && <div className="mt-3 text-xs text-[#9e9eaa]" role="status">Подготовка нового TOTP…</div>}
        <input
          data-testid="totp-reset-confirm-input"
          value={code}
          onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
          placeholder="Код из приложения (6 цифр)"
          inputMode="numeric"
          autoComplete="one-time-code"
          disabled={!secret || loadingSetup || confirming}
          className="mt-3 w-full rounded-lg border border-white/10 bg-[#1a1a1f] px-3 py-2 text-center font-mono text-lg tracking-widest text-white outline-none focus:border-[#6986a8]"
        />
        {err && (
          <div className="mt-2 text-xs text-[#f3a8aa]" role="alert">
            {err}
            {!secret && (
              <button type="button" className="ml-2 underline" onClick={() => setSetupAttempt((attempt) => attempt + 1)}>
                Повторить
              </button>
            )}
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <button
            type="button"
            data-testid="totp-reset-confirm-btn"
            disabled={!secret || !otpauthUri || code.length !== 6 || loadingSetup || confirming}
            onClick={async () => {
              const requestToken = token;
              const controller = new AbortController();
              confirmControllerRef.current = controller;
              setConfirming(true);
              setErr("");
              try {
                await apiFetch("/api/users/me/totp/confirm", {
                  method: "POST",
                  signal: controller.signal,
                  body: JSON.stringify({ totp_secret: secret, code }),
                }, requestToken);
                if (activeTokenRef.current === requestToken) onDone();
              } catch {
                if (activeTokenRef.current === requestToken && !controller.signal.aborted) {
                  setErr("Не удалось подтвердить код. Проверьте время на устройстве и повторите попытку.");
                }
              } finally {
                if (activeTokenRef.current === requestToken) setConfirming(false);
                if (confirmControllerRef.current === controller) confirmControllerRef.current = null;
              }
            }}
            className="w-full rounded-lg bg-[#6986a8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#7b97b8] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {confirming ? "Подтверждение…" : "Подтвердить и привязать TOTP"}
          </button>
        </div>
      </div>
    </div>
  );
}
