"use client";

import { useEffect, useState } from "react";
import { useCoreMessages } from "@/lib/localization/core-message-context";
import type { CoreMessageKey } from "@/lib/localization/core-messages";

type TurnstileWidget = {
  render: (
    container: string,
    options: {
      sitekey: string;
      action: string;
      callback: (token: string) => void;
      "error-callback"?: () => void;
      "expired-callback"?: () => void;
    },
  ) => string;
  remove: (widgetId: string) => void;
  reset: (widgetId?: string) => void;
};

declare global {
  interface Window {
    turnstile?: TurnstileWidget;
  }
}

type CaptchaErrorState = { kind: "key"; key: CoreMessageKey } | { kind: "literal"; text: string } | null;

export default function CaptchaPage() {
  const t = useCoreMessages();
  const [messageKey, setMessageKey] = useState<CoreMessageKey>("auth.captcha.preparing");
  const [error, setError] = useState<CaptchaErrorState>(null);

  useEffect(() => {
    let cancelled = false;
    let widgetId: string | undefined;
    let script: HTMLScriptElement | undefined;

    const run = async () => {
      const challengeId = window.location.hash.slice(1);
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(challengeId)) {
        setError({ kind: "key", key: "auth.captcha.invalidLink" });
        return;
      }

      try {
        const configResponse = await fetch("/api/auth/captcha/challenge", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ challenge_id: challengeId }),
        });
        const config = await configResponse.json();
        if (!configResponse.ok) {
          if (!cancelled) {
            setError(config.error ? { kind: "literal", text: String(config.error) } : { kind: "key", key: "auth.captcha.configError" });
          }
          return;
        }
        if (cancelled) return;

        script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        script.onload = () => {
          if (cancelled || !window.turnstile) return;
          setMessageKey("auth.captcha.prompt");
          widgetId = window.turnstile.render("#turnstile-container", {
            sitekey: config.site_key,
            action: config.action,
            callback: async (token) => {
              setError(null);
              setMessageKey("auth.captcha.verifying");
              try {
                const response = await fetch("/api/auth/captcha/complete", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  cache: "no-store",
                  body: JSON.stringify({ challenge_id: challengeId, token }),
                });
                const result = await response.json();
                if (!response.ok) {
                  setError(result.error ? { kind: "literal", text: String(result.error) } : { kind: "key", key: "auth.captcha.failed" });
                  setMessageKey("auth.captcha.completeError");
                  if (widgetId && window.turnstile) window.turnstile.reset(widgetId);
                  return;
                }
                setMessageKey("auth.captcha.completed");
              } catch (e) {
                setError({ kind: "literal", text: (e as Error).message });
                setMessageKey("auth.captcha.completeError");
                if (widgetId && window.turnstile) window.turnstile.reset(widgetId);
              }
            },
            "error-callback": () => {
              setError({ kind: "key", key: "auth.captcha.loadError" });
            },
            "expired-callback": () => {
              setError({ kind: "key", key: "auth.captcha.expired" });
            },
          });
        };
        script.onerror = () => setError({ kind: "key", key: "auth.captcha.scriptError" });
        document.head.appendChild(script);
      } catch (e) {
        if (!cancelled) setError({ kind: "literal", text: (e as Error).message });
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
      script?.remove();
    };
  }, []);

  const errorText = error ? (error.kind === "key" ? t(error.key) : error.text) : null;

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#1e1f22] p-4 text-zinc-100">
      <section className="w-full max-w-md rounded-2xl border border-zinc-700 bg-[#2b2d31] p-7 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 font-bold">H</div>
          <div>
            <h1 className="text-lg font-semibold">HyperCord</h1>
            <p className="text-xs text-zinc-400">{t("auth.captcha.subtitle")}</p>
          </div>
        </div>
        <p className="text-sm text-zinc-300">{t(messageKey)}</p>
        <div id="turnstile-container" className="my-6 min-h-[65px]" />
        {errorText && <p role="alert" className="rounded-lg border border-rose-900/70 bg-rose-950/40 p-3 text-xs text-rose-300">{errorText}</p>}
        <p className="mt-5 text-[11px] leading-relaxed text-zinc-500">
          {t("auth.captcha.privacyNote")}
        </p>
      </section>
    </main>
  );
}
