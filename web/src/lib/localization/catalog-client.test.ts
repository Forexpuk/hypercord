import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  LocalizationCatalogClient,
  MAX_CACHED_CATALOG_BYTES,
  type FetchLike,
  type ServerLanguagePackMeta,
  type StorageLike,
} from "./catalog-client";

class MemoryStorage implements StorageLike {
  private readonly map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  key(index: number) {
    return Array.from(this.map.keys())[index] ?? null;
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  keys() {
    return Array.from(this.map.keys());
  }
}

const sha256Hex = async (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function makePack(locale: string, messages: Record<string, string>, direction: "ltr" | "rtl" = "ltr") {
  const raw = JSON.stringify({
    schema_version: 1,
    package_id: `community.${locale}`,
    version: "1.0.0",
    locale,
    display_name: locale.toUpperCase(),
    direction,
    core_schema_version: 1,
    local_origin: true,
    messages,
  });
  const digest = createHash("sha256").update(raw, "utf8").digest("hex");
  const meta: ServerLanguagePackMeta = {
    locale,
    package_id: `community.${locale}`,
    version: "1.0.0",
    display_name: locale.toUpperCase(),
    direction,
    core_schema_version: 1,
    local_origin: true,
    content_digest: digest,
    translated_keys: Object.keys(messages).length,
    reference_keys: Object.keys(messages).length,
  };
  return { raw, digest, meta };
}

describe("LOC-04 LocalizationCatalogClient", () => {
  it("keeps online catalog loading available when browser storage is denied", async () => {
    const getter = vi.fn(() => { throw new DOMException("Storage disabled", "SecurityError"); });
    vi.stubGlobal("window", Object.defineProperty({}, "localStorage", { get: getter }));
    try {
      const ja = makePack("ja", { "settings.title": "設定" });
      const fetchImpl: FetchLike = async (url) => new Response(url.endsWith("/inventory")
        ? JSON.stringify({ revision: 1, server_default: "ja", packs: [ja.meta], user_preference: "" })
        : ja.raw);
      const client = new LocalizationCatalogClient({ fetchImpl, sha256Hex });
      client.setSession("https://example.test", "alice", "test-session");
      expect((await client.sync()).activeCatalog?.["settings.title"]).toBe("設定");
      client.clearForLogout();
      expect(client.getState().resolution.effectiveLocale).toBe("en");
      expect(getter).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not access browser storage when explicit storage or null is supplied", async () => {
    const getter = vi.fn(() => { throw new DOMException("Storage disabled", "SecurityError"); });
    vi.stubGlobal("window", Object.defineProperty({}, "localStorage", { get: getter }));
    try {
      const storage = new MemoryStorage();
      const fetchImpl: FetchLike = async () => new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [], user_preference: "" }));
      for (const supplied of [storage, null]) {
        const client = new LocalizationCatalogClient({ fetchImpl, sha256Hex, storage: supplied });
        client.setSession("https://example.test", "alice", "test-session");
        expect((await client.sync()).revision).toBe(1);
      }
      expect(storage.keys().length).toBeGreaterThan(0);
      expect(getter).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("isolates two accounts and two instances and clears cache on logout", async () => {
    const storage = new MemoryStorage();
    const ja = makePack("ja", { "settings.title": "設定" });
    const fr = makePack("fr", { "settings.title": "Paramètres" });

    const fetchImpl: FetchLike = async (url, init) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (url === "https://srv-a.example/api/localization/inventory" && auth === "Bearer tok-a1") {
        return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [ja.meta], user_preference: "ja" }), { status: 200 });
      }
      if (url === "https://srv-a.example/api/localization/inventory" && auth === "Bearer tok-a2") {
        return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [ja.meta], user_preference: "en" }), { status: 200 });
      }
      if (url === "https://srv-b.example/api/localization/inventory" && auth === "Bearer tok-b1") {
        return new Response(JSON.stringify({ revision: 1, server_default: "fr", packs: [fr.meta], user_preference: "" }), { status: 200 });
      }
      if (url.endsWith("/api/localization/packs/ja")) {
        return new Response(ja.raw, { status: 200 });
      }
      if (url.endsWith("/api/localization/packs/fr")) {
        return new Response(fr.raw, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const client = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });

    // Account 1 on Instance A -> Japanese
    client.setSession("https://srv-a.example", "acc-1", "tok-a1");
    const s1 = await client.sync();
    expect(s1.resolution.effectiveLocale).toBe("ja");
    expect(s1.activeCatalog?.["settings.title"]).toBe("設定");

    // Account 2 on Instance A -> English (must not leak Account 1's Japanese catalog)
    client.setSession("https://srv-a.example", "acc-2", "tok-a2");
    const s2 = await client.sync();
    expect(s2.resolution.effectiveLocale).toBe("en");
    expect(s2.activeCatalog).toBeNull();

    // Same account ID on Instance B -> French (isolated from Instance A)
    client.setSession("https://srv-b.example", "acc-1", "tok-b1");
    const s3 = await client.sync();
    expect(s3.resolution.effectiveLocale).toBe("fr");
    expect(s3.activeCatalog?.["settings.title"]).toBe("Paramètres");

    // Logout clears Instance B / acc-1 cache and resets active state to English
    client.clearForLogout();
    expect(client.getState().resolution.effectiveLocale).toBe("en");
    expect(client.getState().activeCatalog).toBeNull();
    expect(storage.keys().some((k) => k.includes("srv-b.example"))).toBe(false);
    expect(storage.keys().some((k) => k.includes("srv-a.example"))).toBe(true);
  });

  it("coalesces opportunistic refreshes without blocking a new session", async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const inventory = (revision: number) => new Response(JSON.stringify({ revision, server_default: "en", packs: [], user_preference: "" }));
    let calls = 0;
    const client = new LocalizationCatalogClient({ storage: null, sha256Hex, fetchImpl: async () => ++calls === 1 ? pending : inventory(2) });
    client.setSession("https://example.test", "first", "fixture-first");
    const explicit = client.sync();
    expect(client.syncIfIdle()).toBe(explicit);
    expect(client.syncIfIdle()).toBe(explicit);
    expect(calls).toBe(1);
    client.setSession("https://example.test", "second", "fixture-second");
    expect((await client.syncIfIdle()).accountId).toBe("second");
    expect(calls).toBe(2);
    release(inventory(1));
    await explicit;
    expect(client.getState().revision).toBe(2);
    await client.syncIfIdle();
    expect(calls).toBe(3);
    client.clearForLogout();
    await client.syncIfIdle();
    expect(calls).toBe(3);
  });

  it("fences stale responses from a previous account or older revision", async () => {
    const storage = new MemoryStorage();
    const ja = makePack("ja", { "settings.title": "設定" });
    let resolveSlow!: (resp: Response) => void;
    const slowPromise = new Promise<Response>((r) => { resolveSlow = r; });

    let call = 0;
    const fetchImpl: FetchLike = async (url) => {
      call++;
      if (call === 1) return slowPromise;
      if (url.endsWith("/inventory")) {
        return new Response(JSON.stringify({ revision: 2, server_default: "en", packs: [], user_preference: "" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const client = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });
    client.setSession("https://srv.example", "acc-old", "tok-old");
    const oldSync = client.sync();

    // Switch account before the slow request completes
    client.setSession("https://srv.example", "acc-new", "tok-new");
    const newState = await client.sync();
    expect(newState.accountId).toBe("acc-new");
    expect(newState.revision).toBe(2);

    // Resolve slow response for acc-old; it must be ignored
    resolveSlow(new Response(JSON.stringify({ revision: 1, server_default: "ja", packs: [ja.meta], user_preference: "ja" }), { status: 200 }));
    await oldSync;
    expect(client.getState().accountId).toBe("acc-new");
    expect(client.getState().resolution.effectiveLocale).toBe("en");
  });

  it("does not replace a newer locale inventory when an earlier download finishes later", async () => {
    const storage = new MemoryStorage();
    const ja = makePack("ja", { "settings.title": "設定" });
    let release!: (response: Response) => void;
    const delayedPack = new Promise<Response>(resolve => { release = resolve; });
    let started!: () => void;
    const packStarted = new Promise<void>(resolve => { started = resolve; });
    let inventoryCalls = 0;
    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith("/inventory")) {
        return new Response(JSON.stringify(++inventoryCalls === 1
          ? { revision: 1, server_default: "ja", packs: [ja.meta], user_preference: "ja" }
          : { revision: 2, server_default: "en", packs: [], user_preference: "ja" }));
      }
      started();
      return delayedPack;
    };
    const client = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });
    client.setSession("https://srv.example", "acc-1", "tok-1");
    const first = client.sync();
    await packStarted;
    const second = await client.sync();
    expect(second.revision).toBe(2);
    release(new Response(ja.raw));
    await first;
    expect(client.getState()).toBe(second);
    expect(storage.keys().some(key => key.includes(":cat:"))).toBe(false);
  });

  it("retains the newer preference when two refreshes use the same inventory revision", async () => {
    const ja = makePack("ja", { "settings.title": "設定" });
    let release!: (response: Response) => void;
    const delayed = new Promise<Response>(resolve => { release = resolve; });
    let calls = 0;
    const fetchImpl: FetchLike = async (url) => {
      if (!url.endsWith("/inventory")) return new Response(ja.raw);
      if (++calls === 1) return delayed;
      return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [ja.meta], user_preference: "en" }));
    };
    const client = new LocalizationCatalogClient({ fetchImpl, storage: null, sha256Hex });
    client.setSession("https://srv.example", "acc-1", "tok-1");
    const first = client.sync();
    const second = await client.sync();
    release(new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [ja.meta], user_preference: "ja" })));
    await first;
    expect(client.getState()).toBe(second);
    expect(client.getState().resolution.effectiveLocale).toBe("en");
  });

  it("rejects tampered catalog digest and falls back cleanly to English", async () => {
    const storage = new MemoryStorage();
    const ja = makePack("ja", { "settings.title": "設定" });

    const fetchImpl: FetchLike = async (url) => {
      if (url.endsWith("/inventory")) {
        return new Response(JSON.stringify({ revision: 1, server_default: "ja", packs: [ja.meta], user_preference: "" }), { status: 200 });
      }
      // Return tampered bytes whose SHA-256 does not match meta.content_digest
      return new Response(JSON.stringify({ messages: { "settings.title": "TAMPERED" } }), { status: 200 });
    };

    const client = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });
    client.setSession("https://srv.example", "acc-1", "tok-1");
    const state = await client.sync();
    expect(state.activeCatalog).toBeNull();
    expect(state.activeDigest).toBeNull();
    expect(state.resolution.effectiveLocale).toBe("en");
    expect(state.resolution.serverDefault).toBe("ja");
    expect(state.resolution.showSelector).toBe(true);
    expect(state.direction).toBe("ltr");
  });

  it("keeps explicit locale intent on a failed download and applies the verified catalog on retry", async () => {
    const ar = makePack("ar", { "settings.title": "الإعدادات" }, "rtl");
    let unavailable = true;
    const client = new LocalizationCatalogClient({ storage: null, sha256Hex, fetchImpl: async (url) => {
      if (url.endsWith("/inventory")) return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [ar.meta], user_preference: "ar" }));
      return unavailable ? new Response("unavailable", { status: 503 }) : new Response(ar.raw);
    }});
    client.setSession("https://srv.example", "acc-1", "tok-1");
    const fallback = await client.sync();
    expect(fallback.resolution.preference).toBe("ar");
    expect(fallback.resolution.availableLocales).toContain("ar");
    expect(fallback.resolution.effectiveLocale).toBe("en");
    expect(fallback.direction).toBe("ltr");
    expect(fallback.activeCatalog).toBeNull();
    unavailable = false;
    const recovered = await client.sync();
    expect(recovered.resolution.effectiveLocale).toBe("ar");
    expect(recovered.direction).toBe("rtl");
    expect(recovered.activeCatalog?.["settings.title"]).toBe("الإعدادات");
    expect(recovered.activeDigest).toBe(ar.digest);
  });

  it("defers opportunistic refreshes during a pending locale preference change", async () => {
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    let inventoryCalls = 0;
    let preferenceCalls = 0;
    const client = new LocalizationCatalogClient({ storage: null, sha256Hex, fetchImpl: async (url) => {
      if (url.endsWith("/preference")) {
        preferenceCalls++;
        await pending;
        return new Response("{}");
      }
      inventoryCalls++;
      return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [], user_preference: "en" }));
    }});
    client.setSession("https://example.test", "alice", "fixture-session");
    const write = client.setPreference("en");
    const refresh = client.syncIfIdle();
    await Promise.resolve();
    expect(preferenceCalls).toBe(1);
    expect(inventoryCalls).toBe(0);
    release();
    await Promise.all([write, refresh]);
    expect(inventoryCalls).toBe(1);
    await client.syncIfIdle();
    expect(inventoryCalls).toBe(2);
  });

  it("persists preference changes in invocation order even when the first request is slow", async () => {
    const ja = makePack("ja", { "settings.title": "設定" });
    let persisted = "en";
    const writes: string[] = [];
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    const client = new LocalizationCatalogClient({ storage: null, sha256Hex, fetchImpl: async (url, init) => {
      if (url.endsWith("/preference")) {
        const locale = JSON.parse(String(init?.body)).locale as string;
        writes.push(locale);
        if (locale === "ja") await delayed;
        persisted = locale;
        return new Response("{}", { status: 200 });
      }
      if (url.endsWith("/inventory")) return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [ja.meta], user_preference: persisted }));
      return new Response(ja.raw);
    }});
    client.setSession("https://srv.example", "acc-1", "tok-1");
    const first = client.setPreference("ja");
    const second = client.setPreference("en");
    await Promise.resolve();
    const beforeRelease = [...writes];
    release();
    await Promise.all([first, second]);
    expect(beforeRelease).toEqual(["ja"]);
    expect(writes).toEqual(["ja", "en"]);
    expect(persisted).toBe("en");
    expect(client.getState().resolution.effectiveLocale).toBe("en");
  });

  it("does not dispatch queued writes after logout and does not block a new account", async () => {
    const writes: string[] = [];
    let release!: () => void;
    const delayed = new Promise<void>(resolve => { release = resolve; });
    const client = new LocalizationCatalogClient({ storage: null, sha256Hex, fetchImpl: async (url, init) => {
      if (url.endsWith("/preference")) {
        const auth = (init?.headers as Record<string, string>).Authorization;
        const locale = JSON.parse(String(init?.body)).locale;
        writes.push(`${auth}:${locale}`);
        if (auth === "Bearer old" && locale === "ja") await delayed;
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [], user_preference: "en" }));
    }});
    client.setSession("https://srv.example", "acc-old", "old");
    const first = client.setPreference("ja");
    const second = client.setPreference("en");
    await Promise.resolve();
    client.clearForLogout();
    client.setSession("https://srv.example", "acc-new", "new");
    const third = client.setPreference("en");
    try { await third; } finally { release(); }
    await Promise.all([first, second]);
    expect(writes).toEqual(["Bearer old:ja", "Bearer new:en"]);
    expect(client.getState().accountId).toBe("acc-new");
  });

  it("continues processing preference writes after a rejected request", async () => {
    const writes: string[] = [];
    const client = new LocalizationCatalogClient({ storage: null, sha256Hex, fetchImpl: async (url, init) => {
      if (url.endsWith("/preference")) {
        writes.push(JSON.parse(String(init?.body)).locale);
        return new Response("{}", { status: writes.length === 1 ? 409 : 200 });
      }
      return new Response(JSON.stringify({ revision: 1, server_default: "en", packs: [], user_preference: "" }));
    }});
    client.setSession("https://srv.example", "acc-1", "tok-1");
    const failed = expect(client.setPreference("ja")).rejects.toThrow("409");
    const later = client.setPreference(null);
    await failed;
    expect((await later).resolution.effectiveLocale).toBe("en");
    expect(writes).toEqual(["ja", ""]);
  });

  it.each(["a", "語"])("keeps an exact-limit catalog cacheable and usable offline (%s)", async (character) => {
    const storage = new MemoryStorage();
    const messages = Object.fromEntries(Array.from({ length: 512 }, (_, index) => [`example.entry.${index}`, "Translation"]));
    let remaining = MAX_CACHED_CATALOG_BYTES - Buffer.byteLength(makePack("ja", messages).raw);
    const width = Buffer.byteLength(character);
    for (const key of Object.keys(messages)) {
      const count = Math.min(1000, Math.floor(remaining / width));
      messages[key] += character.repeat(count);
      remaining -= count * width;
    }
    expect(remaining).toBeLessThan(width);
    messages["example.entry.511"] += "a".repeat(remaining);
    const pack = makePack("ja", messages);
    expect(Buffer.byteLength(pack.raw)).toBe(MAX_CACHED_CATALOG_BYTES);
    let online = true;
    const fetchImpl: FetchLike = async (url) => {
      if (!online) throw new Error("offline");
      return new Response(url.endsWith("/inventory")
        ? JSON.stringify({ revision: 1, server_default: "ja", packs: [pack.meta], user_preference: "" })
        : pack.raw);
    };
    const client = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });
    client.setSession("https://example.test", "alice", "test-session");
    const state = await client.sync();
    expect(state.activeCatalog).toEqual(messages);
    expect(state.activeDigest).toBe(pack.digest);
    expect(storage.keys().length).toBe(2);
    const snapshotKey = storage.keys().find((key) => key.includes(":snap:"))!;
    expect(JSON.parse(storage.getItem(snapshotKey)!).active_messages).toBeNull();
    online = false;
    const offline = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });
    offline.setSession("https://example.test", "alice", "test-session");
    const restored = await offline.sync();
    expect(restored.offlineFallback).toBe(true);
    expect(restored.activeDigest).toBe(pack.digest);
    expect(restored.activeCatalog).toEqual(messages);
  });

  it("uses verified offline snapshot on network error and evicts revoked packs on reconnect", async () => {
    const storage = new MemoryStorage();
    const ja = makePack("ja", { "settings.title": "設定" });
    let mode: "online" | "offline" | "revoked" = "online";

    const fetchImpl: FetchLike = async (url) => {
      if (mode === "offline") throw new Error("network down");
      if (url.endsWith("/inventory")) {
        if (mode === "revoked") {
          return new Response(JSON.stringify({ revision: 2, server_default: "en", packs: [], user_preference: "ja" }), { status: 200 });
        }
        return new Response(JSON.stringify({ revision: 1, server_default: "ja", packs: [ja.meta], user_preference: "ja" }), { status: 200 });
      }
      if (url.endsWith("/packs/ja")) {
        return new Response(ja.raw, { status: 200 });
      }
      return new Response("not found", { status: 404 });
    };

    const client = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });
    client.setSession("https://srv.example", "acc-1", "tok-1");
    const onlineState = await client.sync();
    expect(onlineState.activeCatalog?.["settings.title"]).toBe("設定");

    // Offline client reloads last verified snapshot for the same account/instance
    mode = "offline";
    const offlineClient = new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex });
    offlineClient.setSession("https://srv.example", "acc-1", "tok-1");
    const offlineState = await offlineClient.sync();
    expect(offlineState.offlineFallback).toBe(true);
    expect(offlineState.activeCatalog?.["settings.title"]).toBe("設定");

    // Reconnect after pack revocation evicts cached catalog and falls back to en
    mode = "revoked";
    const reconciled = await offlineClient.sync();
    expect(reconciled.offlineFallback).toBe(false);
    expect(reconciled.resolution.effectiveLocale).toBe("en");
    expect(reconciled.resolution.preferenceUnavailable).toBe(true);
    expect(reconciled.activeCatalog).toBeNull();
    expect(storage.keys().some((k) => k.includes(":cat:"))).toBe(false);
  });
});
