import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  LocalizationCatalogClient,
  type ServerLanguagePackMeta,
  type ServerLocalizationInventory,
} from "./catalog-client";
import { useCoreMessages } from "./core-message-context";
import {
  LocalizationRuntimeProvider,
  syncDocumentLocaleAttributes,
  useLocalizationRuntime,
} from "./LocalizationRuntimeProvider";

const FAKE_JA_DIGEST = "b".repeat(64);
const FAKE_JA_PACK = JSON.stringify({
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
  },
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

function Probe() {
  const t = useCoreMessages();
  const rt = useLocalizationRuntime();
  return (
    <div
      data-locale={t.locale}
      data-dir={rt?.state.direction ?? "none"}
      data-show-selector={String(rt?.state.resolution.showSelector ?? false)}
      data-has-setter={String(typeof rt?.setAuthSession === "function")}
    >
      <span data-title>{t("call.title.voiceChannel")}</span>
      <span data-fallback>{t("call.stage.connected")}</span>
    </div>
  );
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
        return new Response(FAKE_JA_PACK, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    },
  });
  client.setSession("https://chat.example", "alice", "tok-alice");
  await client.sync();
  return client;
}

describe("LocalizationRuntimeProvider (LOC-05)", () => {
  it("renders embedded English when browser policy denies localStorage", () => {
    const browser = Object.defineProperty({}, "localStorage", {
      get() { throw new DOMException("Storage disabled by browser policy", "SecurityError"); },
    });
    vi.stubGlobal("window", browser);
    try {
      const html = renderToStaticMarkup(<LocalizationRuntimeProvider><Probe /></LocalizationRuntimeProvider>);
      expect(html).toContain('data-locale="en"');
      expect(html).toContain("Voice channel");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("provides embedded English by default when mounted without an authenticated client", () => {
    const html = renderToStaticMarkup(
      <LocalizationRuntimeProvider storage={null}>
        <Probe />
      </LocalizationRuntimeProvider>,
    );
    expect(html).toContain('data-locale="en"');
    expect(html).toContain('data-dir="ltr"');
    expect(html).toContain('data-show-selector="false"');
    expect(html).toContain('data-has-setter="true"');
    expect(html).toContain("Voice channel");
    expect(html).toContain("Connected");
  });

  it("provides embedded English by default when zero packs are installed", async () => {
    const client = await createSyncedClient({
      revision: 0,
      server_default: "en",
      packs: [],
      user_preference: "",
    });
    const html = renderToStaticMarkup(
      <LocalizationRuntimeProvider client={client}>
        <Probe />
      </LocalizationRuntimeProvider>,
    );
    expect(html).toContain('data-locale="en"');
    expect(html).toContain('data-dir="ltr"');
    expect(html).toContain('data-show-selector="false"');
    expect(html).toContain("Voice channel");
    expect(html).toContain("Connected");
  });

  it("applies verified non-English catalog with per-key English fallback", async () => {
    const client = await createSyncedClient({
      revision: 1,
      server_default: "ja",
      packs: [JA_META],
      user_preference: "",
    });
    const html = renderToStaticMarkup(
      <LocalizationRuntimeProvider client={client}>
        <Probe />
      </LocalizationRuntimeProvider>,
    );
    expect(html).toContain('data-locale="ja"');
    expect(html).toContain('data-show-selector="true"');
    expect(html).toContain("ボイスチャンネル");
    // Unprovided key falls back to embedded English
    expect(html).toContain("Connected");
  });

  it("synchronizes documentElement lang and dir idempotently including rtl", () => {
    const root = { lang: "en", dir: "ltr" };
    syncDocumentLocaleAttributes(root, "ar", "rtl");
    expect(root).toEqual({ lang: "ar", dir: "rtl" });

    syncDocumentLocaleAttributes(root, "en", "ltr");
    expect(root).toEqual({ lang: "en", dir: "ltr" });
  });
});
