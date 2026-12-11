import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  LocalizationCatalogClient,
  type ServerLanguagePackMeta,
  type ServerLocalizationInventory,
  type StorageLike,
} from "@/lib/localization/catalog-client";
import { CoreMessageProvider } from "@/lib/localization/core-message-context";
import { createCoreMessageLookup, LEGACY_RUSSIAN } from "@/lib/localization/core-messages";
import {
  LanguagePackDeleteConfirmation,
  LanguageSettingsPanel,
  adminDeleteLanguagePack,
  adminInstallLanguagePack,
  adminPreviewLanguagePack,
  adminSetServerDefaultLocale,
  renderLanguagePanelError,
  renderLanguagePanelStatus,
} from "../LanguageSettingsPanel";

const FAKE_JA_DIGEST = "a".repeat(64);
const FAKE_JA_PACK_JSON = JSON.stringify({
  schema_version: 1,
  core_schema_version: 1,
  package_id: "org.example.ja",
  version: "1.0.0",
  locale: "ja",
  display_name: "日本語",
  direction: "ltr",
  local_origin: true,
  messages: { "settings.appearance.title": "外観" },
});

const JA_META: ServerLanguagePackMeta = {
  locale: "ja",
  package_id: "org.example.ja",
  version: "1.0.0",
  display_name: "日本語",
  direction: "ltr",
  core_schema_version: 1,
  local_origin: true,
  content_digest: FAKE_JA_DIGEST,
  translated_keys: 1,
  reference_keys: 10,
};

const EN_LOOKUP = createCoreMessageLookup("en");
const RU_LOOKUP = createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN });
const PARTIAL_JA_LOOKUP = createCoreMessageLookup("ja", {
  ja: {
    "settings.language.title": "表示言語",
    "settings.language.selectorLabel": "言語",
    "settings.language.followServerDefault": "サーバーの既定に従う ({locale})",
    "settings.language.status.packRemoved": "言語パック ({locale}) を削除しました。",
    "settings.language.error.httpStatus": "リクエスト失敗 (HTTP {status})",
    "settings.language.admin.confirmDeleteWarning":
      "このサーバーの全ユーザーから言語パック {label} を削除しますか？ {locale} を使用中のユーザーは直ちにフォールバックし、サーバー既定の場合は English (en) に戻ります。",
  },
});

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
    removeItem(key: string) {
      map.delete(key);
    },
  };
}

async function createSyncedClient(inv: ServerLocalizationInventory): Promise<LocalizationCatalogClient> {
  const client = new LocalizationCatalogClient({
    storage: null,
    sha256Hex: async () => FAKE_JA_DIGEST,
    fetchImpl: async (url) => {
      if (url.endsWith("/api/localization/inventory")) {
        return new Response(JSON.stringify(inv), { status: 200 });
      }
      if (url.endsWith("/api/localization/packs/ja")) {
        return new Response(FAKE_JA_PACK_JSON, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  client.setSession("https://chat.example", "alice", "tok-alice");
  await client.sync();
  return client;
}

function renderWithLookup(
  lookup: ReturnType<typeof createCoreMessageLookup>,
  node: React.ReactElement,
): string {
  return renderToStaticMarkup(<CoreMessageProvider value={lookup}>{node}</CoreMessageProvider>);
}

describe("LanguageSettingsPanel (LOC-05)", () => {
  it("omits user language selector when zero non-English packs are installed", async () => {
    const client = await createSyncedClient({
      revision: 0,
      server_default: "en",
      packs: [],
      user_preference: "",
    });
    const html = renderWithLookup(
      EN_LOOKUP,
      <LanguageSettingsPanel client={client} isAdmin={false} />,
    );
    expect(html).not.toContain('data-testid="user-locale-select"');
    expect(html).toContain('data-testid="zero-packs-notice"');
    expect(html).toContain("English (en)");
    expect(html).not.toContain('data-testid="admin-localization-section"');
    expect(html).not.toMatch(/[А-Яа-яЁё]/u);
  });

  it("renders user language selector in English and localizes with partial-pack English fallback", async () => {
    const client = await createSyncedClient({
      revision: 2,
      server_default: "ja",
      packs: [JA_META],
      user_preference: "",
    });
    const enHtml = renderWithLookup(
      EN_LOOKUP,
      <LanguageSettingsPanel client={client} isAdmin={true} token="tok-admin" />,
    );
    expect(enHtml).toContain('data-testid="user-locale-select"');
    expect(enHtml).toContain("Follow server default (日本語 (ja))");
    expect(enHtml).toContain("English (en)");
    expect(enHtml).toContain("Server Language Packs (Admin)");
    expect(enHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const jaHtml = renderWithLookup(
      PARTIAL_JA_LOOKUP,
      <LanguageSettingsPanel client={client} isAdmin={true} token="tok-admin" />,
    );
    // Translated keys in partial Japanese catalog:
    expect(jaHtml).toContain("表示言語");
    expect(jaHtml).toContain("サーバーの既定に従う (日本語 (ja))");
    // Missing keys in partial Japanese catalog fall back to embedded English (never Russian):
    expect(jaHtml).toContain("Server Language Packs (Admin)");
    expect(jaHtml).toContain("Install or update language pack (JSON)");
    expect(jaHtml).not.toMatch(/[А-Яа-яЁё]/u);

    const ruHtml = renderWithLookup(
      RU_LOOKUP,
      <LanguageSettingsPanel client={client} isAdmin={true} token="tok-admin" />,
    );
    expect(ruHtml).toContain("Язык интерфейса");
    expect(ruHtml).toContain("Языковые пакеты сервера (Админ)");
  });

  it("shows dormant preference notice when user preference pack is unavailable", async () => {
    const client = await createSyncedClient({
      revision: 3,
      server_default: "en",
      packs: [JA_META],
      user_preference: "de",
    });
    const html = renderWithLookup(
      EN_LOOKUP,
      <LanguageSettingsPanel client={client} isAdmin={false} />,
    );
    expect(html).toContain('data-testid="dormant-preference-notice"');
    expect(html).toContain("(de)");
  });

  it("distinguishes digest-verified offline pack cache from unverified offline English fallback", async () => {
    const storage = createMemoryStorage();
    let online = true;
    const client = new LocalizationCatalogClient({
      storage,
      sha256Hex: async () => FAKE_JA_DIGEST,
      fetchImpl: async (url) => {
        if (!online) throw new Error("network down");
        if (url.endsWith("/api/localization/inventory")) {
          return new Response(
            JSON.stringify({
              revision: 4,
              server_default: "ja",
              packs: [JA_META],
              user_preference: "",
            }),
            { status: 200 },
          );
        }
        if (url.endsWith("/api/localization/packs/ja")) {
          return new Response(FAKE_JA_PACK_JSON, { status: 200 });
        }
        return new Response("not found", { status: 404 });
      },
    });
    client.setSession("https://chat.example", "alice", "tok-alice");
    await client.sync();

    // Restart client offline with intact digest-verified pack cache
    online = false;
    const offlineVerifiedClient = new LocalizationCatalogClient({
      storage,
      sha256Hex: async () => FAKE_JA_DIGEST,
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    offlineVerifiedClient.setSession("https://chat.example", "alice", "tok-alice");
    await offlineVerifiedClient.sync();

    const verifiedHtml = renderWithLookup(
      EN_LOOKUP,
      <LanguageSettingsPanel client={offlineVerifiedClient} isAdmin={false} />,
    );
    expect(verifiedHtml).toContain("(offline cache; pack digest verified)");

    // Tamper digest check so pack bytes fail verification -> client falls back to English with activeDigest=null
    const offlineUnverifiedClient = new LocalizationCatalogClient({
      storage,
      sha256Hex: async () => "f".repeat(64),
      fetchImpl: async () => {
        throw new Error("network down");
      },
    });
    offlineUnverifiedClient.setSession("https://chat.example", "alice", "tok-alice");
    await offlineUnverifiedClient.sync();

    const fallbackHtml = renderWithLookup(
      EN_LOOKUP,
      <LanguageSettingsPanel client={offlineUnverifiedClient} isAdmin={false} />,
    );
    expect(fallbackHtml).not.toContain("pack digest verified");
    expect(fallbackHtml).toContain("(offline fallback)");
  });

  it("resolves semantic status and error states dynamically across locales while preserving literal external errors", () => {
    const removedStatus = { kind: "packRemoved" as const, locale: "ja" };
    expect(renderLanguagePanelStatus(EN_LOOKUP, removedStatus)).toBe("Removed language pack (ja).");
    expect(renderLanguagePanelStatus(PARTIAL_JA_LOOKUP, removedStatus)).toBe("言語パック (ja) を削除しました。");
    expect(renderLanguagePanelStatus(RU_LOOKUP, removedStatus)).toBe("Языковой пакет (ja) удалён.");

    const httpErr = { kind: "httpStatus" as const, status: 503 };
    expect(renderLanguagePanelError(EN_LOOKUP, httpErr)).toBe("Request failed (HTTP 503)");
    expect(renderLanguagePanelError(PARTIAL_JA_LOOKUP, httpErr)).toBe("リクエスト失敗 (HTTP 503)");
    expect(renderLanguagePanelError(RU_LOOKUP, httpErr)).toBe("Ошибка запроса (HTTP 503)");

    const rawErr = { kind: "raw" as const, message: "revision conflict: expected 4, actual 5" };
    expect(renderLanguagePanelError(EN_LOOKUP, rawErr)).toBe("revision conflict: expected 4, actual 5");
    expect(renderLanguagePanelError(PARTIAL_JA_LOOKUP, rawErr)).toBe("revision conflict: expected 4, actual 5");
    expect(renderLanguagePanelError(RU_LOOKUP, rawErr)).toBe("revision conflict: expected 4, actual 5");
  });

  it("renders admin controls only when isAdmin is true and does not show delete confirmation before Remove is clicked", async () => {
    const client = await createSyncedClient({
      revision: 4,
      server_default: "en",
      packs: [JA_META],
      user_preference: "en",
    });
    const html = renderWithLookup(
      EN_LOOKUP,
      <LanguageSettingsPanel client={client} token="tok-admin" isAdmin={true} />,
    );
    expect(html).toContain('data-testid="admin-localization-section"');
    expect(html).toContain('data-testid="server-default-locale-select"');
    expect(html).toContain('data-testid="installed-pack-ja"');
    expect(html).toContain('data-testid="delete-pack-ja"');
    expect(html).not.toContain('data-testid="confirm-delete-pack-ja"');
    expect(html).toContain('data-testid="install-pack-form"');
    expect(html).toContain("local_origin");
    expect(html).toContain("1/10 keys");
  });

  it("renders explicit server-wide pack deletion confirmation with English reference when locale is non-English", () => {
    const enConfirm = renderWithLookup(
      EN_LOOKUP,
      <LanguagePackDeleteConfirmation
        pack={JA_META}
        busy={false}
        inventoryReady={true}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(enConfirm).toContain('data-testid="confirm-delete-pack-ja"');
    expect(enConfirm).toContain("Remove language pack 日本語 (ja) for all users on this server?");
    expect(enConfirm).toContain("Active sessions using ja will fall back immediately");
    expect(enConfirm).toContain('data-testid="confirm-delete-pack-submit-ja"');
    expect(enConfirm).toContain('data-testid="cancel-delete-pack-ja"');
    expect(enConfirm).not.toContain('data-testid="confirm-delete-pack-en-ref-ja"');

    const jaConfirm = renderWithLookup(
      PARTIAL_JA_LOOKUP,
      <LanguagePackDeleteConfirmation
        pack={JA_META}
        busy={false}
        inventoryReady={true}
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(jaConfirm).toContain("このサーバーの全ユーザーから言語パック 日本語 (ja) を削除しますか？");
    // Retains stable Core English warning reference alongside translated destructive prompt:
    expect(jaConfirm).toContain('data-testid="confirm-delete-pack-en-ref-ja"');
    expect(jaConfirm).toContain("Remove language pack 日本語 (ja) for all users on this server?");
    // Untranslated submit/cancel buttons in partial Japanese pack fall back to English:
    expect(jaConfirm).toContain("Confirm removal");
    expect(jaConfirm).toContain("Cancel");
  });

  it("keeps admin mutations disabled until the first inventory revision is loaded", () => {
    const client = new LocalizationCatalogClient({ storage: null });
    client.setSession("https://chat.example", "alice", "tok-admin");
    const html = renderWithLookup(
      EN_LOOKUP,
      <LanguageSettingsPanel client={client} token="tok-admin" isAdmin={true} />,
    );
    expect(html).toContain('data-testid="localization-inventory-loading"');
    expect(html).toMatch(/data-testid="server-default-locale-select"[^>]*disabled/);
    expect(html).toMatch(/type="file"[^>]*disabled/);
    expect(html).toMatch(/type="submit"[^>]*disabled/);
  });

  it("adminSetServerDefaultLocale sends expected_revision and handles 409 conflict", async () => {
    let capturedBody = "";
    const okRes = await adminSetServerDefaultLocale({
      origin: "https://chat.example",
      token: "tok-admin",
      locale: "ja",
      expectedRevision: 5,
      fetchImpl: async (url, init) => {
        expect(url).toBe("https://chat.example/api/admin/localization/default");
        expect(init?.method).toBe("PUT");
        capturedBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ ok: true, revision: 6 }), { status: 200 });
      },
    });
    expect(okRes.ok).toBe(true);
    expect(JSON.parse(capturedBody)).toEqual({ locale: "ja", expected_revision: 5 });

    const conflictRes = await adminSetServerDefaultLocale({
      origin: "https://chat.example",
      token: "tok-admin",
      locale: "ja",
      expectedRevision: 4,
      fetchImpl: async () => new Response(JSON.stringify({ error: "revision conflict" }), { status: 409 }),
    });
    expect(conflictRes.ok).toBe(false);
    expect(conflictRes.status).toBe(409);
    expect(conflictRes.error).toBe("revision conflict");
    expect(conflictRes.errorCode).toBe("remote_error");
  });

  it("previews the original pack and receives the canonical digest and revision", async () => {
    const result = await adminPreviewLanguagePack({
      origin: "https://chat.example", token: "tok-admin", rawPackJson: FAKE_JA_PACK_JSON,
      fetchImpl: async (url, init) => {
        expect(url).toBe("https://chat.example/api/admin/localization/packs/preview");
        expect(init?.body).toBe(`{"pack":${FAKE_JA_PACK_JSON}}`);
        return new Response(JSON.stringify({ revision: 2, pack: JA_META }));
      },
    });
    expect(result.revision).toBe(2);
    expect(result.pack.content_digest).toBe(FAKE_JA_DIGEST);
    await expect(adminPreviewLanguagePack({
      origin: "https://chat.example", token: "tok-admin", rawPackJson: FAKE_JA_PACK_JSON,
      fetchImpl: async () => new Response(JSON.stringify({ revision: 2, pack: { ...JA_META, local_origin: false } })),
    })).rejects.toThrow();
  });

  it("adminInstallLanguagePack validates JSON client-side and forwards flags", async () => {
    const badJson = await adminInstallLanguagePack({
      origin: "https://chat.example",
      token: "tok-admin",
      rawPackJson: "{not-json",
      expectedDigest: FAKE_JA_DIGEST,
      expectedRevision: 1,
      replace: false,
      approveLocalOrigin: false,
    });
    expect(badJson.ok).toBe(false);
    expect(badJson.status).toBe(0);
    expect(badJson.errorCode).toBe("invalid_json");

    let sentPayload: Record<string, unknown> = {};
    const okRes = await adminInstallLanguagePack({
      origin: "https://chat.example",
      token: "tok-admin",
      rawPackJson: FAKE_JA_PACK_JSON,
      expectedDigest: FAKE_JA_DIGEST,
      expectedRevision: 2,
      replace: true,
      approveLocalOrigin: true,
      fetchImpl: async (url, init) => {
        expect(url).toBe("https://chat.example/api/admin/localization/packs");
        expect(init?.method).toBe("POST");
        sentPayload = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(JSON.stringify({ ok: true, revision: 3 }), { status: 201 });
      },
    });
    expect(okRes.ok).toBe(true);
    expect(sentPayload.expected_revision).toBe(2);
    expect(sentPayload.expected_digest).toBe(FAKE_JA_DIGEST);
    expect(sentPayload.replace).toBe(true);
    expect(sentPayload.approve_local_origin).toBe(true);

    // Duplicate keys must survive the client envelope so the server's strict
    // decoder can reject ambiguous source JSON instead of receiving a collapsed object.
    const duplicatePack = FAKE_JA_PACK_JSON.replace(
      '"settings.appearance.title":"外観"',
      '"settings.appearance.title":"first","settings.appearance.title":"second"',
    );
    let duplicateBody = "";
    const duplicateRes = await adminInstallLanguagePack({
      origin: "https://chat.example",
      token: "tok-admin",
      rawPackJson: duplicatePack,
      expectedDigest: FAKE_JA_DIGEST,
      expectedRevision: 3,
      replace: false,
      approveLocalOrigin: true,
      fetchImpl: async (_url, init) => {
        duplicateBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ ok: true, revision: 4 }), { status: 201 });
      },
    });
    expect(duplicateRes.ok).toBe(true);
    expect(duplicateBody).toContain('"settings.appearance.title":"first","settings.appearance.title":"second"');
  });

  it("adminDeleteLanguagePack sends DELETE with expected_revision query parameter", async () => {
    let capturedUrl = "";
    const res = await adminDeleteLanguagePack({
      origin: "https://chat.example",
      token: "tok-admin",
      locale: "ja",
      expectedRevision: 7,
      fetchImpl: async (url, init) => {
        capturedUrl = url;
        expect(init?.method).toBe("DELETE");
        return new Response(JSON.stringify({ ok: true, revision: 8, server_default: "en" }), { status: 200 });
      },
    });
    expect(res.ok).toBe(true);
    expect(capturedUrl).toBe("https://chat.example/api/admin/localization/packs/ja?expected_revision=7");
  });
});
