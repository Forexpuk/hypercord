import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  LocalizationCatalogClient,
  type ServerLanguagePackMeta,
  type ServerLocalizationInventory,
} from "@/lib/localization/catalog-client";
import {
  LanguageSettingsPanel,
  adminDeleteLanguagePack,
  adminInstallLanguagePack,
  adminSetServerDefaultLocale,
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
  messages: { "settings.title": "設定" },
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

describe("LanguageSettingsPanel (LOC-05)", () => {
  it("omits user language selector when zero non-English packs are installed", async () => {
    const client = await createSyncedClient({
      revision: 0,
      server_default: "en",
      packs: [],
      user_preference: "",
    });
    const html = renderToStaticMarkup(
      <LanguageSettingsPanel client={client} isAdmin={false} />,
    );
    expect(html).not.toContain('data-testid="user-locale-select"');
    expect(html).toContain('data-testid="zero-packs-notice"');
    expect(html).toContain("English (en)");
    expect(html).not.toContain('data-testid="admin-localization-section"');
  });

  it("renders user language selector with Follow server default, English, and installed packs", async () => {
    const client = await createSyncedClient({
      revision: 2,
      server_default: "ja",
      packs: [JA_META],
      user_preference: "",
    });
    const html = renderToStaticMarkup(
      <LanguageSettingsPanel client={client} isAdmin={false} />,
    );
    expect(html).toContain('data-testid="user-locale-select"');
    expect(html).toContain("Follow server default (日本語 (ja))");
    expect(html).toContain("English (en)");
    expect(html).toContain("日本語 (ja)");
    expect(html).not.toContain('data-testid="admin-localization-section"');
  });

  it("shows dormant preference notice when user preference pack is unavailable", async () => {
    const client = await createSyncedClient({
      revision: 3,
      server_default: "en",
      packs: [JA_META],
      user_preference: "de",
    });
    const html = renderToStaticMarkup(
      <LanguageSettingsPanel client={client} isAdmin={false} />,
    );
    expect(html).toContain('data-testid="dormant-preference-notice"');
    expect(html).toContain("(de)");
  });

  it("renders admin controls only when isAdmin is true", async () => {
    const client = await createSyncedClient({
      revision: 4,
      server_default: "en",
      packs: [JA_META],
      user_preference: "en",
    });
    const html = renderToStaticMarkup(
      <LanguageSettingsPanel client={client} token="tok-admin" isAdmin={true} />,
    );
    expect(html).toContain('data-testid="admin-localization-section"');
    expect(html).toContain('data-testid="server-default-locale-select"');
    expect(html).toContain('data-testid="installed-pack-ja"');
    expect(html).toContain('data-testid="delete-pack-ja"');
    expect(html).toContain('data-testid="install-pack-form"');
    expect(html).toContain("local_origin");
    expect(html).toContain("1/10 keys");
  });

  it("keeps admin mutations disabled until the first inventory revision is loaded", () => {
    const client = new LocalizationCatalogClient({ storage: null });
    client.setSession("https://chat.example", "alice", "tok-admin");
    const html = renderToStaticMarkup(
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
  });

  it("adminInstallLanguagePack validates JSON client-side and forwards flags", async () => {
    const badJson = await adminInstallLanguagePack({
      origin: "https://chat.example",
      token: "tok-admin",
      rawPackJson: "{not-json",
      expectedRevision: 1,
      replace: false,
      approveLocalOrigin: false,
    });
    expect(badJson.ok).toBe(false);
    expect(badJson.status).toBe(0);

    let sentPayload: Record<string, unknown> = {};
    const okRes = await adminInstallLanguagePack({
      origin: "https://chat.example",
      token: "tok-admin",
      rawPackJson: FAKE_JA_PACK_JSON,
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
    expect(sentPayload.replace).toBe(true);
    expect(sentPayload.approve_local_origin).toBe(true);

    // Duplicate keys must survive the client envelope so the server's strict
    // decoder can reject ambiguous source JSON instead of receiving a collapsed object.
    const duplicatePack = FAKE_JA_PACK_JSON.replace(
      '"settings.title":"設定"',
      '"settings.title":"first","settings.title":"second"',
    );
    let duplicateBody = "";
    const duplicateRes = await adminInstallLanguagePack({
      origin: "https://chat.example",
      token: "tok-admin",
      rawPackJson: duplicatePack,
      expectedRevision: 3,
      replace: false,
      approveLocalOrigin: true,
      fetchImpl: async (_url, init) => {
        duplicateBody = String(init?.body ?? "");
        return new Response(JSON.stringify({ ok: true, revision: 4 }), { status: 201 });
      },
    });
    expect(duplicateRes.ok).toBe(true);
    expect(duplicateBody).toContain('"settings.title":"first","settings.title":"second"');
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
