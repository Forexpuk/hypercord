"use client";

import { useEffect, useState } from "react";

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

export default function CaptchaPage() {
  const [message, setMessage] = useState("Подготавливаем проверку безопасности…");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let widgetId: string | undefined;
    let script: HTMLScriptElement | undefined;

    const run = async () => {
      const challengeId = window.location.hash.slice(1);
      if (!/^[A-Za-z0-9_-]{40,64}$/.test(challengeId)) {
        setError("Ссылка на проверку недействительна или устарела. Вернитесь в HyperCord и повторите вход.");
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
        if (!configResponse.ok) throw new Error(config.error || "Не удалось получить параметры проверки.");
        if (cancelled) return;

        script = document.createElement("script");
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
        script.async = true;
        script.defer = true;
        script.onload = () => {
          if (cancelled || !window.turnstile) return;
          setMessage("Подтвердите, что вы не робот.");
          widgetId = window.turnstile.render("#turnstile-container", {
            sitekey: config.site_key,
            action: config.action,
            callback: async (token) => {
              setError(null);
              setMessage("Проверяем результат…");
              try {
                const response = await fetch("/api/auth/captcha/complete", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  cache: "no-store",
                  body: JSON.stringify({ challenge_id: challengeId, token }),
                });
                const result = await response.json();
                if (!response.ok) throw new Error(result.error || "Проверка не пройдена.");
                setMessage("Проверка завершена. Вернитесь в HyperCord — вход продолжится автоматически.");
              } catch (e) {
                setError((e as Error).message);
                setMessage("Не удалось завершить проверку.");
                if (widgetId && window.turnstile) window.turnstile.reset(widgetId);
              }
            },
            "error-callback": () => {
              setError("Не удалось загрузить проверку. Проверьте соединение и попробуйте ещё раз.");
            },
            "expired-callback": () => {
              setError("Время проверки истекло. Вернитесь в HyperCord и повторите вход.");
            },
          });
        };
        script.onerror = () => setError("Не удалось загрузить Cloudflare Turnstile.");
        document.head.appendChild(script);
      } catch (e) {
        if (!cancelled) setError((e as Error).message);
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (widgetId && window.turnstile) window.turnstile.remove(widgetId);
      script?.remove();
    };
  }, []);

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#1e1f22] p-4 text-zinc-100">
      <section className="w-full max-w-md rounded-2xl border border-zinc-700 bg-[#2b2d31] p-7 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600 font-bold">H</div>
          <div>
            <h1 className="text-lg font-semibold">HyperCord</h1>
            <p className="text-xs text-zinc-400">Проверка безопасности</p>
          </div>
        </div>
        <p className="text-sm text-zinc-300">{message}</p>
        <div id="turnstile-container" className="my-6 min-h-[65px]" />
        {error && <p role="alert" className="rounded-lg border border-rose-900/70 bg-rose-950/40 p-3 text-xs text-rose-300">{error}</p>}
        <p className="mt-5 text-[11px] leading-relaxed text-zinc-500">
          Проверка используется только при подозрительной активности. HyperCord не получает доступ к содержимому ваших сообщений.
        </p>
      </section>
    </main>
  );
}
