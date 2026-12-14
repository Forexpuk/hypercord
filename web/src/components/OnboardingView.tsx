"use client";

import React, { useEffect, useState } from "react";
import { Check, Copy, Fingerprint } from "lucide-react";
import { copyToClipboard } from "@/lib/sound";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import type { CoreMessageKey } from "@/lib/localization/core-messages";
import { isWebAuthnAvailable } from "@/lib/webauthn";

interface OnboardingProps {
  error: string | null;
  pendingTotp: { username: string; secret: string; uri: string } | null;
  onLogin: (username: string, code: string, encryptionPassword: string, confirmEncryptionPassword: string, captchaGrant?: string) => Promise<void>;
  onPasskeyLogin?: (username: string, encryptionPassword: string, confirmEncryptionPassword: string) => Promise<void>;
  onStartRegister: (inviteCode: string, username: string, encryptionPassword: string, captchaGrant?: string) => Promise<void>;
  onStartSetup: (setupToken: string, username: string, encryptionPassword: string, captchaGrant?: string) => Promise<void>;
  onVerifyTotp: (code: string, captchaGrant?: string) => Promise<void>;
  onCompleteCaptcha: (challengeId: string) => Promise<string>;
  onCancelTotp: () => void;
}

export function validateOnboardingEncryptionPassword(
  password: string,
  confirmPassword: string,
): "auth.password.lengthInvalid" | "auth.password.mismatch" | null {
  const length = Array.from(password).length;
  if (length < 12 || length > 128) return "auth.password.lengthInvalid";
  if (password !== confirmPassword) return "auth.password.mismatch";
  return null;
}

export function OnboardingView({
  error,
  pendingTotp,
  onLogin,
  onPasskeyLogin,
  onStartRegister,
  onStartSetup,
  onVerifyTotp,
  onCompleteCaptcha,
  onCancelTotp,
}: OnboardingProps) {
  const t = useCoreMessages();
  const [tab, setTab] = useState<"login" | "invite" | "setup">("login");
  const [username, setUsername] = useState("");
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState<{ kind: "key"; key: CoreMessageKey } | { kind: "raw"; text: string } | null>(null);
  const [captchaChallenge, setCaptchaChallenge] = useState<{ id: string; url: string } | null>(null);
  const [captchaGrant, setCaptchaGrant] = useState<string | null>(null);
  const [captchaBusy, setCaptchaBusy] = useState(false);
  const resolvedLocalError = localError ? (localError.kind === "key" ? t(localError.key) : localError.text) : null;

  useEffect(() => {
    if (pendingTotp) {
      setPassword("");
      setConfirmPassword("");
    }
    let alive = true;
    if (pendingTotp?.uri) {
      import("qrcode")
        .then(({ default: QRCode }) => QRCode.toDataURL(pendingTotp.uri, { width: 200, margin: 1 }))
        .then((url) => {
          if (alive) setQrDataUrl(url);
        })
        .catch(() => {});
    } else {
      setQrDataUrl("");
    }
    return () => {
      alive = false;
    };
  }, [pendingTotp]);

  const handleCaptcha = async () => {
    if (!captchaChallenge || captchaBusy) return;
    const url = new URL(captchaChallenge.url, window.location.origin).toString();
    window.open(url, "_blank", "noopener,noreferrer");
    setCaptchaBusy(true);
    setLocalError({ kind: "key", key: "auth.captcha.waiting" });
    try {
      const grant = await onCompleteCaptcha(captchaChallenge.id);
      setCaptchaGrant(grant);
      setCaptchaChallenge(null);
      setLocalError({ kind: "key", key: "auth.captcha.passed" });
    } catch (e) {
      if (!captureCaptchaRequired(e)) setLocalError({ kind: "raw", text: (e as Error).message });
    } finally {
      setCaptchaBusy(false);
    }
  };

  const captureCaptchaRequired = (error: unknown): boolean => {
    if (typeof error !== "object" || error === null || !("data" in error)) return false;
    const data = (error as { data?: Record<string, unknown> }).data;
    if (data?.captcha_required !== true || typeof data.captcha_challenge_id !== "string" || typeof data.captcha_url !== "string") return false;
    setCaptchaChallenge({ id: data.captcha_challenge_id, url: data.captcha_url });
    setCaptchaGrant(null);
    setLocalError({ kind: "key", key: "auth.captcha.required" });
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setLocalError(null);
    try {
      if (pendingTotp) {
        await onVerifyTotp(code.trim(), captchaGrant ?? undefined);
      } else {
        if (tab === "login") {
          await onLogin(username.trim(), code.trim(), password, confirmPassword, captchaGrant ?? undefined);
          setPassword("");
          setConfirmPassword("");
        } else {
          const passwordErrorKey = validateOnboardingEncryptionPassword(password, confirmPassword);
          if (passwordErrorKey) {
            setLocalError({ kind: "key", key: passwordErrorKey });
            return;
          }
          if (tab === "invite") {
            await onStartRegister(token.trim(), username.trim(), password, captchaGrant ?? undefined);
          } else {
            await onStartSetup(token.trim(), username.trim(), password, captchaGrant ?? undefined);
          }
          setCaptchaGrant(null);
        }
      }
    } catch (e) {
      if (!captureCaptchaRequired(e)) setLocalError({ kind: "raw", text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const [passkeySupported, setPasskeySupported] = useState<boolean | null>(null);

  useEffect(() => {
    const refreshSupport = () => setPasskeySupported(isWebAuthnAvailable());
    refreshSupport();
    window.addEventListener("hc-webauthn-support-changed", refreshSupport);
    return () => window.removeEventListener("hc-webauthn-support-changed", refreshSupport);
  }, []);

  const copySecret = async () => {
    if (!pendingTotp) return;
    if (await copyToClipboard(pendingTotp.secret)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } else {
      setLocalError({ kind: "key", key: "auth.totp.copyFailed" });
    }
  };

  return (
    <div className="hc-auth-page" data-theme="graphite">
      <form onSubmit={handleSubmit} className="hc-auth-card" aria-labelledby="auth-heading">
        {pendingTotp ? (
          <>
            <header className="hc-auth-head">
              <span className="hc-auth-badge" aria-hidden="true">2FA</span>
              <div>
                <h2 id="auth-heading">{t("auth.totp.title")}</h2>
                <p>{t("auth.totp.description")}</p>
              </div>
            </header>
            <div className="hc-auth-body">
              {qrDataUrl && (
                <div style={{ display: "flex", justifyContent: "center" }}>
                  <img
                    src={qrDataUrl}
                    alt={t("auth.totp.qrAlt")}
                    style={{ borderRadius: "10px", background: "#fff", padding: "8px", width: "184px", height: "184px" }}
                  />
                </div>
              )}
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  borderRadius: "8px",
                  background: "rgba(56,56,61,.85)",
                  padding: "8px 10px",
                }}
              >
                <code
                  style={{
                    flex: 1,
                    overflow: "hidden",
                    textOverflow: "ellipsis",
                    fontFamily: '"Geist Mono Local", monospace',
                    fontSize: "12px",
                    color: "#c8dff7",
                  }}
                >
                  {pendingTotp.secret}
                </code>
                <button
                  type="button"
                  onClick={copySecret}
                  aria-label={t("auth.totp.copyAria")}
                  title={t("auth.totp.copyTitle")}
                  style={{ color: "#d0d0d3", padding: "4px", borderRadius: "6px" }}
                >
                  {copied ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
                </button>
              </div>
              <label className="hc-auth-field">
                {t("auth.totp.codeLabel")}
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={8}
                  placeholder={t("auth.totp.codePlaceholder")}
                  autoFocus
                  required
                />
              </label>
              {(resolvedLocalError || error) && (
                <p className="hc-auth-error" role="alert">
                  {resolvedLocalError || error}
                </p>
              )}
              {captchaChallenge && (
                <button
                  type="button"
                  onClick={handleCaptcha}
                  disabled={captchaBusy}
                  className="hc-auth-secondary"
                >
                  {captchaBusy ? t("auth.captcha.busy") : t("auth.captcha.action")}
                </button>
              )}
              <div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: "8px", marginTop: "4px" }}>
                <button
                  type="button"
                  onClick={() => {
                    setCode("");
                    setCaptchaChallenge(null);
                    setCaptchaGrant(null);
                    onCancelTotp();
                  }}
                  className="hc-auth-secondary"
                  style={{ paddingInline: "14px" }}
                >
                  {t("auth.totp.back")}
                </button>
                <button type="submit" disabled={busy} className="hc-auth-primary">
                  {busy ? t("auth.totp.verifying") : t("auth.totp.confirm")}
                </button>
              </div>
            </div>
            <footer className="hc-auth-foot">
              <span>@{pendingTotp.username}</span>
              <span>RFC 6238 TOTP · E2EE</span>
            </footer>
          </>
        ) : (
          <>
            <header className="hc-auth-head">
              <span className="hc-auth-badge" aria-hidden="true">HC</span>
              <div>
                <h1 id="auth-heading">HyperCord</h1>
                <p>{t("auth.subtitle")}</p>
              </div>
            </header>

            <div className="hc-auth-body">
              <div className="hc-auth-tabs" role="tablist" aria-label={t("auth.tabs.label")}>
                {(
                  [
                    ["login", t("auth.tabs.login")],
                    ["invite", t("auth.tabs.invite")],
                    ["setup", t("auth.tabs.setup")],
                  ] as const
                ).map(([k, label]) => (
                  <button
                    key={k}
                    type="button"
                    role="tab"
                    aria-selected={tab === k}
                    onClick={() => {
                      setTab(k);
                      setPassword("");
                      setConfirmPassword("");
                      setCode("");
                      setLocalError(null);
                      setCaptchaChallenge(null);
                      setCaptchaGrant(null);
                    }}
                    className="hc-auth-tab"
                  >
                    {label}
                  </button>
                ))}
              </div>

              {tab !== "login" && (
                <label className="hc-auth-field">
                  {tab === "invite" ? t("auth.invite.label") : t("auth.setup.label")}
                  <input
                    value={token}
                    onChange={(e) => setToken(e.target.value)}
                    placeholder={tab === "invite" ? "HC-XXXX-XXXX" : t("auth.setup.placeholder")}
                    autoComplete="off"
                    required
                  />
                </label>
              )}

              <label className="hc-auth-field">
                {t("auth.username.label")}
                <input
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={t("auth.username.placeholder")}
                  autoComplete="username"
                  required
                />
              </label>

              <label className="hc-auth-field">
                {t(tab === "login" ? "auth.password.loginLabel" : "auth.password.setupLabel")}
                <input
                  type="password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  autoComplete={tab === "login" ? "current-password" : "new-password"}
                  minLength={tab === "login" ? undefined : 12}
                  maxLength={256}
                  required
                />
              </label>

              {tab === "login" && (
                <label className="hc-auth-field">
                  {t("auth.password.confirmLoginLabel")}
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="off"
                    maxLength={256}
                  />
                </label>
              )}

              {tab !== "login" && (
                <label className="hc-auth-field">
                  {t("auth.password.confirmSetupLabel")}
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    minLength={12}
                    maxLength={256}
                    required
                  />
                </label>
              )}

              <p className="hc-auth-info" role="note">
                {t("auth.password.infoNote")}
              </p>

              {tab === "login" && (
                <label className="hc-auth-field">
                  {t("auth.login.codeLabel")}
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder={t("auth.login.codePlaceholder")}
                    autoComplete="one-time-code"
                  />
                </label>
              )}

              {(resolvedLocalError || error) && (
                <p className="hc-auth-error" role="alert">
                  {resolvedLocalError || error}
                </p>
              )}

              {captchaChallenge && (
                <button
                  type="button"
                  onClick={handleCaptcha}
                  disabled={captchaBusy}
                  className="hc-auth-secondary"
                >
                  {captchaBusy ? t("auth.captcha.busy") : t("auth.captcha.action")}
                </button>
              )}

              <button type="submit" disabled={busy} className="hc-auth-primary">
                {busy ? t("auth.submit.loading") : tab === "login" ? t("auth.submit.login") : t("auth.submit.createTotp")}
              </button>

              {tab === "login" && onPasskeyLogin && (
                <>
                  <button
                    type="button"
                    data-testid="passkey-login-btn"
                    disabled={busy || !username.trim() || !password || passkeySupported !== true}
                    title={
                      passkeySupported === false
                        ? t("auth.passkey.unsupportedTitle")
                        : !username.trim()
                          ? t("auth.passkey.enterUsernameTitle")
                          : !password
                            ? t("auth.passkey.enterPasswordTitle")
                            : t("auth.passkey.title")
                    }
                    onClick={async () => {
                      if (busy) return;
                      setBusy(true);
                      setLocalError(null);
                      try {
                        await onPasskeyLogin(username.trim(), password, confirmPassword);
                        setPassword("");
                        setConfirmPassword("");
                      } catch (e) {
                        setLocalError({ kind: "raw", text: (e as Error).message });
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="hc-auth-secondary"
                  >
                    <Fingerprint className="h-4 w-4" />
                    {t("auth.passkey.button")}
                  </button>
                  {passkeySupported === false && (
                    <p className="hc-auth-info">
                      {t("auth.passkey.unsupportedInfo")}
                    </p>
                  )}
                  {passkeySupported !== false && !username.trim() && (
                    <p className="hc-auth-info" style={{ fontSize: "11.5px", opacity: 0.85 }}>
                      {t("auth.passkey.enterUsernameInfo")}
                    </p>
                  )}
                </>
              )}
            </div>

            <footer className="hc-auth-foot">
              <span>{t("auth.footer.e2ee")}</span>
              <span>Graphite v14</span>
            </footer>
          </>
        )}
      </form>
    </div>
  );
}
