import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { SoundpadModal } from "../../src/components/SoundpadModal";
import { TemplateSettingsDialog } from "../../src/components/template/TemplateSettingsDialog";
import { DEFAULT_CLIENT_SETTINGS } from "../../src/lib/app-types";
import type { ServerLanguagePackMeta } from "../../src/lib/localization/catalog-client";
import { useCoreMessages } from "../../src/lib/localization/core-message-context";
import {
  LocalizationRuntimeProvider,
  useLocalizationRuntime,
} from "../../src/lib/localization/LocalizationRuntimeProvider";

function canonicalPackDigest(rawJson: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(rawJson)));
}

/**
 * End-to-end Firefox browser flow verifying live runtime localization composition:
 * 1. Unauthenticated / zero-pack baseline renders English (en, ltr) across HTML root, Core, and modules, and hides non-admin selector.
 * 2. Admin previews, approves by digest + revision, and installs optional partial Japanese ("ja") and Russian ("ru") packs.
 * 3. Selecting "ja" updates <html lang="ja"> and Core UI live (with per-key English fallback) while English-only Soundpad stays English.
 * 4. Activating "ru" switches Core and SoundpadModal live to Russian without page reload.
 * 5. Admin two-step pack delete rolls server default back to "en" across Core, modules, and <html lang="en">.
 * 6. Logout resets active locale and clears session-scoped cache back to embedded English immediately.
 */
export async function runLocalizationSettingsAndModuleFlow(): Promise<string[]> {
  const origFetch = window.fetch.bind(window);
  const origLang = document.documentElement.lang;
  const origDir = document.documentElement.dir;

  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);

  const origin = window.location.origin;
  const adminToken = "synthetic-runtime-admin-token";

  const jaPackJson = JSON.stringify({
    schema_version: 1,
    core_schema_version: 1,
    package_id: "org.example.ja",
    version: "1.0.0",
    locale: "ja",
    display_name: "日本語",
    direction: "ltr",
    local_origin: true,
    messages: {
      "call.title.voiceChannel": "ボイスチャンネル",
      "settings.appearance.title": "外観",
    },
  });
  const ruPackJson = JSON.stringify({
    schema_version: 1,
    core_schema_version: 1,
    package_id: "org.example.ru",
    version: "1.0.0",
    locale: "ru",
    display_name: "Русский",
    direction: "ltr",
    local_origin: true,
    messages: {
      "call.title.voiceChannel": "Голосовой канал",
      "settings.appearance.title": "Интерфейс",
    },
  });

  const jaMeta: ServerLanguagePackMeta = {
    locale: "ja",
    package_id: "org.example.ja",
    version: "1.0.0",
    display_name: "日本語",
    direction: "ltr",
    core_schema_version: 1,
    local_origin: true,
    content_digest: canonicalPackDigest(jaPackJson),
    translated_keys: 2,
    reference_keys: 1191,
  };
  const ruMeta: ServerLanguagePackMeta = {
    locale: "ru",
    package_id: "org.example.ru",
    version: "1.0.0",
    display_name: "Русский",
    direction: "ltr",
    core_schema_version: 1,
    local_origin: true,
    content_digest: canonicalPackDigest(ruPackJson),
    translated_keys: 2,
    reference_keys: 1191,
  };

  let revision = 0;
  let serverDefault = "en";
  let userPreference = "";
  const installedPacks = new Map<string, { meta: ServerLanguagePackMeta; raw: string }>();

  const jsonResp = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "Content-Type": "application/json" },
    });

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = rawUrl.startsWith("/") ? new URL(rawUrl, origin) : new URL(rawUrl);
    if (url.origin !== origin) {
      return origFetch(input, init);
    }
    const path = url.pathname;
    const method = (init?.method ?? "GET").toUpperCase();

    if (path === "/api/soundpad" && method === "GET") {
      return jsonResp({ items: [] });
    }
    if (path === "/api/localization/inventory" && method === "GET") {
      return jsonResp({
        revision,
        server_default: serverDefault,
        user_preference: userPreference,
        packs: Array.from(installedPacks.values()).map((p) => p.meta),
      });
    }
    if (path.startsWith("/api/localization/packs/") && method === "GET") {
      const loc = decodeURIComponent(path.slice("/api/localization/packs/".length));
      const found = installedPacks.get(loc);
      if (!found) return jsonResp({ error: "not found" }, 404);
      return new Response(found.raw, {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (path === "/api/localization/preference" && method === "PUT") {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { locale?: string };
      userPreference = payload.locale ?? "";
      return jsonResp({ ok: true });
    }
    if (path === "/api/admin/localization/packs/preview" && method === "POST") {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { pack?: { locale?: string } };
      const loc = payload.pack?.locale;
      if (loc === "ja") return jsonResp({ revision, pack: jaMeta });
      if (loc === "ru") return jsonResp({ revision, pack: ruMeta });
      return jsonResp({ error: "unsupported fixture pack" }, 400);
    }
    if (path === "/api/admin/localization/packs" && method === "POST") {
      const payload = JSON.parse(String(init?.body ?? "{}")) as {
        pack?: { locale?: string };
        expected_revision?: number;
        expected_digest?: string;
        approve_local_origin?: boolean;
      };
      const loc = payload.pack?.locale;
      const entry = loc === "ja" ? { meta: jaMeta, raw: jaPackJson } : loc === "ru" ? { meta: ruMeta, raw: ruPackJson } : null;
      if (
        !entry ||
        payload.expected_revision !== revision ||
        payload.expected_digest !== entry.meta.content_digest ||
        payload.approve_local_origin !== true
      ) {
        return jsonResp({ error: "fixture admission rejected" }, 400);
      }
      revision += 1;
      installedPacks.set(entry.meta.locale, entry);
      return jsonResp({ ok: true, revision }, 201);
    }
    if (path === "/api/admin/localization/default" && method === "PUT") {
      const payload = JSON.parse(String(init?.body ?? "{}")) as { locale?: string; expected_revision?: number };
      if (payload.expected_revision !== revision) {
        return jsonResp({ error: "stale revision" }, 409);
      }
      serverDefault = payload.locale || "en";
      revision += 1;
      return jsonResp({ ok: true, revision });
    }
    if (path.startsWith("/api/admin/localization/packs/") && method === "DELETE") {
      const loc = decodeURIComponent(path.slice("/api/admin/localization/packs/".length));
      const expRev = Number(url.searchParams.get("expected_revision"));
      if (expRev !== revision || !installedPacks.has(loc)) {
        return jsonResp({ error: "delete conflict" }, 409);
      }
      installedPacks.delete(loc);
      if (serverDefault === loc) serverDefault = "en";
      revision += 1;
      return jsonResp({ ok: true, revision });
    }
    if (path === "/api/users/me/devices") {
      return jsonResp({ devices: [] });
    }
    return jsonResp({ error: `unexpected path ${method} ${path}` }, 404);
  }) as typeof window.fetch;

  let setAuth: ((s: { token: string; accountId: string } | null) => void) = () => {};
  let setAdminRole: ((admin: boolean) => void) = () => {};

  function AppShellFixture() {
    const t = useCoreMessages();
    const runtime = useLocalizationRuntime();
    const [sessionState, setSessionState] = useState<{ token: string; accountId: string } | null>(null);
    const [isAdmin, setIsAdmin] = useState(false);

    setAuth = setSessionState;
    setAdminRole = setIsAdmin;

    useEffect(() => {
      if (!runtime) return;
      if (sessionState) {
        runtime.setAuthSession({
          token: sessionState.token,
          accountId: sessionState.accountId,
          instanceOrigin: origin,
        });
      } else {
        runtime.setAuthSession(null);
      }
    }, [runtime, sessionState]);

    return (
      <div data-testid="loc-runtime-fixture" data-locale={t.locale}>
        <span data-testid="loc-core-voice">{t("call.title.voiceChannel")}</span>
        <span data-testid="loc-core-connected">{t("call.stage.connected")}</span>
        {sessionState && (
          <TemplateSettingsDialog
            open={true}
            initialTab="appearance"
            onClose={() => {}}
            uiPrefs={{
              layout: "team",
              compact: false,
              seasonal: false,
              smoothScroll: true,
              enterToSend: true,
              quietByDefault: false,
              sounds: true,
            }}
            onSaveUiPrefs={() => {}}
            clientSettings={DEFAULT_CLIENT_SETTINGS}
            onUpdateClientSettings={() => {}}
            onResetLayoutSizes={() => {}}
            layoutResetStatus="hint"
            token={sessionState.token}
            userId={sessionState.accountId}
            username="alice"
            role={isAdmin ? "admin" : "member"}
          />
        )}
        <SoundpadModal
          isOpen={true}
          token={sessionState?.token ?? ""}
          locale={t.locale}
          onPlay={() => {}}
          onClose={() => {}}
        />
      </div>
    );
  }

  const wait = async (cond: () => boolean, label: string) => {
    const deadline = performance.now() + 6000;
    while (performance.now() < deadline) {
      if (cond()) return;
      await new Promise<void>((r) => requestAnimationFrame(() => r()));
    }
    throw new Error(`Localization runtime E2E timeout: ${label}`);
  };

  const q = <T extends HTMLElement>(sel: string) => host.querySelector<T>(sel);
  const editTextarea = (el: HTMLTextAreaElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const selectValue = (el: HTMLSelectElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  };

  const installPackThroughUI = async (rawJson: string, locale: string) => {
    const form = q<HTMLFormElement>('[data-testid="install-pack-form"]');
    if (!form) throw new Error("install-pack-form missing");
    const textarea = form.querySelector<HTMLTextAreaElement>("textarea")!;
    editTextarea(textarea, rawJson);
    const previewBtn = q<HTMLButtonElement>('[data-testid="preview-language-pack"]')!;
    await wait(() => !previewBtn.disabled, `preview enabled for ${locale}`);
    previewBtn.click();
    await wait(() => Boolean(q('[data-testid="language-pack-preview"]')), `preview shown for ${locale}`);
    const approveBox = form.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    approveBox.click();
    const submitBtn = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
    await wait(() => !submitBtn.disabled, `install enabled for ${locale}`);
    submitBtn.click();
    await wait(() => Boolean(q(`[data-testid="installed-pack-${locale}"]`)), `installed-pack-${locale} listed`);
  };

  try {
    root.render(
      <LocalizationRuntimeProvider storage={null}>
        <AppShellFixture />
      </LocalizationRuntimeProvider>,
    );

    // 1. Zero-pack unauthenticated English default across Core, module, and <html lang dir>
    await wait(
      () =>
        document.documentElement.lang === "en" &&
        document.documentElement.dir === "ltr" &&
        q('[data-testid="loc-core-voice"]')?.textContent === "Voice channel" &&
        (q('[data-testid="soundpad-modal"]')?.textContent ?? "").includes("Soundpad (shared in room)"),
      "initial unauthenticated English baseline",
    );

    // 2. Non-admin session with zero packs keeps selector hidden
    setAdminRole(false);
    setAuth({ token: adminToken, accountId: "bob" });
    await wait(
      () =>
        Boolean(q('[data-testid="language-settings-panel"]')) &&
        Boolean(q('[data-testid="zero-packs-notice"]')) &&
        !q('[data-testid="user-locale-select"]') &&
        !q('[data-testid="admin-localization-section"]'),
      "non-admin zero-pack hides selector and admin section",
    );

    // 3. Switch to admin session, preview + approve + install "ja" pack
    setAdminRole(true);
    setAuth({ token: adminToken, accountId: "alice" });
    await wait(() => Boolean(q('[data-testid="install-pack-form"]')), "admin form visible");
    await installPackThroughUI(jaPackJson, "ja");

    // 4. User switches live to "ja": Core + <html lang="ja"> update with per-key fallback; Soundpad stays English
    const userSelect = () => q<HTMLSelectElement>('[data-testid="user-locale-select"]')!;
    await wait(() => Boolean(userSelect()), "user-locale-select visible after install");
    selectValue(userSelect(), "ja");
    await wait(
      () =>
        document.documentElement.lang === "ja" &&
        document.documentElement.dir === "ltr" &&
        q('[data-testid="loc-core-voice"]')?.textContent === "ボイスチャンネル" &&
        q('[data-testid="loc-core-connected"]')?.textContent === "Connected" &&
        (q('[data-testid="soundpad-modal"]')?.textContent ?? "").includes("Soundpad (shared in room)"),
      "live activation of partial ja pack across Core, HTML root, and en-only module fallback",
    );

    // 5. Install "ru" pack and switch live to "ru": both Core and SoundpadModal follow "ru" without reload
    await installPackThroughUI(ruPackJson, "ru");
    const serverDefaultSelect = () => q<HTMLSelectElement>('[data-testid="server-default-locale-select"]')!;
    await wait(() => Boolean(serverDefaultSelect()) && !serverDefaultSelect().disabled, "server default select enabled");
    selectValue(serverDefaultSelect(), "ru");
    await wait(() => userPreference === "ja" && serverDefault === "ru", "server default set to ru");
    selectValue(userSelect(), "");
    await wait(
      () =>
        document.documentElement.lang === "ru" &&
        q('[data-testid="loc-core-voice"]')?.textContent === "Голосовой канал" &&
        (q('[data-testid="soundpad-modal"]')?.textContent ?? "").includes("Soundpad (общий для комнаты)"),
      "live switch to ru updates Core, HTML root, and SoundpadModal without reload",
    );

    // 6. Admin two-step delete of active server-default "ru" pack rolls server default back to "en" across Core & module
    const deleteBtn = q<HTMLButtonElement>('[data-testid="delete-pack-ru"]')!;
    deleteBtn.click();
    await wait(() => Boolean(q('[data-testid="confirm-delete-pack-submit-ru"]')), "delete confirmation rendered");
    q<HTMLButtonElement>('[data-testid="confirm-delete-pack-submit-ru"]')!.click();
    await wait(
      () =>
        serverDefault === "en" &&
        document.documentElement.lang === "en" &&
        q('[data-testid="loc-core-voice"]')?.textContent === "Voice channel" &&
        (q('[data-testid="soundpad-modal"]')?.textContent ?? "").includes("Soundpad (shared in room)"),
      "pack delete rollback restores English baseline",
    );

    // 7. Activate "ja" again, then log out -> immediate reset to embedded English without reload
    selectValue(userSelect(), "ja");
    await wait(() => document.documentElement.lang === "ja", "re-activated ja before logout");
    setAuth(null);
    await wait(
      () =>
        document.documentElement.lang === "en" &&
        document.documentElement.dir === "ltr" &&
        q('[data-testid="loc-core-voice"]')?.textContent === "Voice channel",
      "logout resets locale immediately to English",
    );

    return [
      "localization-runtime-zero-pack-english-default",
      "localization-runtime-install-activate-core-and-module",
      "localization-runtime-delete-rollback-and-logout-reset",
    ];
  } finally {
    window.fetch = origFetch;
    root.unmount();
    host.remove();
    document.documentElement.lang = origLang || "en";
    document.documentElement.dir = origDir || "ltr";
  }
}
