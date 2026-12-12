import {
  ENGLISH_LOCALE,
  canonicalLocale,
  resolveLocale,
  type LocaleResolution,
  type MessageCatalog,
} from "./locale-resolution";

export const CORE_CATALOG_SCHEMA_VERSION = 1;
export const MAX_CACHED_CATALOG_BYTES = 512 * 1024;
export const MAX_CACHED_CATALOG_ENTRIES = 4;

const CACHE_PREFIX = "hc_loc_v1:";

// Storage strings use UTF-16 code units, but catalog admission and download
// use UTF-8 bytes. Avoid allocating for obviously oversized strings first.
function boundedUtf8(raw: string | null): Uint8Array | null {
  if (!raw || raw.length > MAX_CACHED_CATALOG_BYTES) return null;
  const bytes = new TextEncoder().encode(raw);
  return bytes.byteLength <= MAX_CACHED_CATALOG_BYTES ? bytes : null;
}

export interface ServerLanguagePackMeta {
  readonly locale: string;
  readonly package_id: string;
  readonly version: string;
  readonly display_name: string;
  readonly direction: "ltr" | "rtl";
  readonly core_schema_version: number;
  readonly publisher?: string;
  readonly local_origin?: boolean;
  readonly content_digest: string;
  readonly translated_keys: number;
  readonly reference_keys: number;
}

export interface ServerLocalizationInventory {
  readonly revision: number;
  readonly server_default: string;
  readonly packs: readonly ServerLanguagePackMeta[];
  readonly user_preference: string;
}

export interface LocalizationClientState {
  readonly instanceOrigin: string;
  readonly accountId: string;
  readonly revision: number;
  readonly packs: readonly ServerLanguagePackMeta[];
  readonly resolution: LocaleResolution;
  readonly activeCatalog: MessageCatalog | null;
  readonly activeDigest: string | null;
  readonly direction: "ltr" | "rtl";
  readonly offlineFallback: boolean;
}

export interface StorageLike {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;
export type Sha256HexFn = (bytes: Uint8Array) => Promise<string>;

interface CachedSnapshotPayload {
  readonly revision: number;
  readonly server_default: string;
  readonly user_preference: string;
  readonly packs: readonly ServerLanguagePackMeta[];
  readonly active_locale: string;
  readonly active_digest: string | null;
  readonly active_messages: Record<string, string> | null;
  readonly saved_at: number;
}

async function defaultSha256Hex(bytes: Uint8Array): Promise<string> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

function scopeKey(instanceOrigin: string, accountId: string): string {
  return `${CACHE_PREFIX}snap:${encodeURIComponent(instanceOrigin)}:${encodeURIComponent(accountId)}:s${CORE_CATALOG_SCHEMA_VERSION}`;
}

function catalogKey(instanceOrigin: string, accountId: string, locale: string, digest: string): string {
  return `${CACHE_PREFIX}cat:${encodeURIComponent(instanceOrigin)}:${encodeURIComponent(accountId)}:s${CORE_CATALOG_SCHEMA_VERSION}:${locale}:${digest}`;
}

function isCompatiblePack(meta: ServerLanguagePackMeta): boolean {
  return (
    meta.core_schema_version === CORE_CATALOG_SCHEMA_VERSION &&
    Boolean(canonicalLocale(meta.locale)) &&
    meta.locale !== ENGLISH_LOCALE &&
    (meta.direction === "ltr" || meta.direction === "rtl") &&
    /^[0-9a-f]{64}$/i.test(meta.content_digest)
  );
}

function parseVerifiedMessages(rawText: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(rawText) as { messages?: unknown };
    if (!parsed || typeof parsed !== "object" || !parsed.messages || typeof parsed.messages !== "object" || Array.isArray(parsed.messages)) {
      return null;
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed.messages as Record<string, unknown>)) {
      if (typeof v === "string" && v.trim() !== "") {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return null;
  }
}

function emptyState(instanceOrigin: string, accountId: string): LocalizationClientState {
  return Object.freeze({
    instanceOrigin,
    accountId,
    revision: -1,
    packs: Object.freeze([]),
    resolution: resolveLocale([], ENGLISH_LOCALE, null),
    activeCatalog: null,
    activeDigest: null,
    direction: "ltr",
    offlineFallback: false,
  });
}

/**
 * Authenticated, bounded Core localization client with account/instance cache
 * isolation, SHA-256 digest verification, and revision/session fencing.
 */
export class LocalizationCatalogClient {
  private readonly fetchImpl: FetchLike;
  private readonly storage: StorageLike | null;
  private readonly sha256Hex: Sha256HexFn;
  private readonly listeners = new Set<(state: LocalizationClientState) => void>();

  private instanceOrigin = "";
  private accountId = "";
  private token = "";
  private generation = 0;
  private syncSequence = 0;
  private runningSync: { generation: number; promise: Promise<LocalizationClientState> } | null = null;
  private preferenceTail: Promise<void> = Promise.resolve();
  private pendingPreferenceGeneration: number | null = null;
  private state: LocalizationClientState = emptyState("", "");

  constructor(opts: {
    fetchImpl?: FetchLike;
    storage?: StorageLike | null;
    sha256Hex?: Sha256HexFn;
  } = {}) {
    this.fetchImpl = opts.fetchImpl ?? ((input, init) => fetch(input, init));
    let storage = opts.storage ?? null;
    if (opts.storage === undefined && typeof window !== "undefined") {
      try {
        storage = window.localStorage;
      } catch {
        // Persistent storage can be unavailable under browser policy.
        // The online catalog and embedded English do not require a cache.
      }
    }
    this.storage = storage;
    this.sha256Hex = opts.sha256Hex ?? defaultSha256Hex;
  }

  getState(): LocalizationClientState {
    return this.state;
  }

  subscribe(listener: (state: LocalizationClientState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(next: LocalizationClientState): void {
    this.state = next;
    for (const fn of this.listeners) fn(next);
  }

  /**
   * Bind the client to a specific (instanceOrigin, accountId, token).
   * Immediately fences any in-flight requests from a prior account or instance.
   */
  setSession(instanceOrigin: string, accountId: string, token: string): void {
    const cleanOrigin = instanceOrigin.trim();
    const cleanAccount = accountId.trim();
    if (this.instanceOrigin === cleanOrigin && this.accountId === cleanAccount && this.token === token) {
      return;
    }
    this.generation++;
    if (this.instanceOrigin !== cleanOrigin || this.accountId !== cleanAccount) {
      this.preferenceTail = Promise.resolve();
    }
    this.instanceOrigin = cleanOrigin;
    this.accountId = cleanAccount;
    this.token = token;
    this.emit(emptyState(cleanOrigin, cleanAccount));
  }

  /**
   * Clear active state and remove cached snapshots for the current account/instance on logout.
   */
  clearForLogout(): void {
    const prevOrigin = this.instanceOrigin;
    const prevAccount = this.accountId;
    this.generation++;
    this.preferenceTail = Promise.resolve();
    this.instanceOrigin = "";
    this.accountId = "";
    this.token = "";
    if (prevOrigin && prevAccount) {
      this.purgeScopeCache(prevOrigin, prevAccount);
    }
    this.emit(emptyState("", ""));
  }

  /**
   * Refresh inventory from the server, verify and load the effective catalog if
   * non-English, and reconcile/evict revoked cached packs. On network failure,
   * falls back to the last verified offline snapshot for the same account/instance.
   */
  sync(): Promise<LocalizationClientState> {
    const generation = this.generation;
    const promise = this.syncInventory();
    const running = { generation, promise };
    this.runningSync = running;
    const clear = () => {
      if (this.runningSync === running) this.runningSync = null;
    };
    void promise.then(clear, clear);
    return promise;
  }

  /** Opportunistic refreshes must not supersede an explicit in-flight sync. */
  syncIfIdle(): Promise<LocalizationClientState> {
    if (this.pendingPreferenceGeneration === this.generation) {
      return this.preferenceTail.then(() => this.state);
    }
    if (this.runningSync?.generation === this.generation) return this.runningSync.promise;
    return this.sync();
  }

  private async syncInventory(): Promise<LocalizationClientState> {
    if (!this.instanceOrigin || !this.accountId || !this.token) {
      return this.state;
    }
    const gen = this.generation;
    const origin = this.instanceOrigin;
    const account = this.accountId;
    const token = this.token;
    // A newer refresh supersedes any pending refresh for the same session,
    // including preference changes that do not advance the inventory revision.
    const sequence = ++this.syncSequence;
    const isCurrent = () => this.isCurrent(gen, origin, account) && sequence === this.syncSequence;

    try {
      const resp = await this.fetchImpl(`${origin}/api/localization/inventory`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
        cache: "no-store",
      });
      if (!isCurrent()) return this.state;
      if (!resp.ok) {
        return this.applyOfflineFallback(origin, account, isCurrent);
      }
      const inv = (await resp.json()) as ServerLocalizationInventory;
      if (!isCurrent()) return this.state;
      if (typeof inv.revision !== "number" || inv.revision < this.state.revision) {
        // Stale or out-of-order response from an older revision — ignore.
        return this.state;
      }

      const compatiblePacks = (Array.isArray(inv.packs) ? inv.packs : []).filter(isCompatiblePack);
      let resolution = resolveLocale(
        compatiblePacks.map((p) => p.locale),
        inv.server_default,
        inv.user_preference || null,
      );

      this.evictRevokedCatalogs(origin, account, compatiblePacks);

      let activeCatalog: MessageCatalog | null = null;
      let activeDigest: string | null = null;
      let direction: "ltr" | "rtl" = "ltr";

      if (resolution.effectiveLocale !== ENGLISH_LOCALE) {
        const meta = compatiblePacks.find((p) => p.locale === resolution.effectiveLocale);
        if (meta) {
          const loaded = await this.loadVerifiedCatalog(origin, account, token, meta, isCurrent);
          if (!isCurrent()) return this.state;
          if (loaded) {
            activeCatalog = loaded;
            activeDigest = meta.content_digest.toLowerCase();
            direction = meta.direction;
          }
        }
      }

      // A selected locale is not active until its catalog has been verified.
      // Preserve the saved preference/default and inventory for a later retry.
      if (resolution.effectiveLocale !== ENGLISH_LOCALE && !activeCatalog) {
        resolution = Object.freeze({ ...resolution, effectiveLocale: ENGLISH_LOCALE });
      }

      const next: LocalizationClientState = Object.freeze({
        instanceOrigin: origin,
        accountId: account,
        revision: inv.revision,
        packs: Object.freeze([...compatiblePacks]),
        resolution,
        activeCatalog,
        activeDigest,
        direction,
        offlineFallback: false,
      });
      this.writeSnapshot(origin, account, {
        revision: inv.revision,
        server_default: inv.server_default,
        user_preference: inv.user_preference || "",
        packs: compatiblePacks,
        active_locale: resolution.effectiveLocale,
        active_digest: activeDigest,
        // Catalog content already lives in the digest-keyed cache.
        active_messages: null,
        saved_at: Date.now(),
      });
      this.emit(next);
      return next;
    } catch {
      if (!isCurrent()) return this.state;
      return this.applyOfflineFallback(origin, account, isCurrent);
    }
  }

  /**
   * Persist an explicit locale preference (or null to follow server default)
   * for the authenticated account and apply the resulting catalog live.
   */
  async setPreference(locale: string | null): Promise<LocalizationClientState> {
    if (!this.instanceOrigin || !this.accountId || !this.token) {
      throw new Error("No active localization session");
    }
    const gen = this.generation;
    const origin = this.instanceOrigin;
    const account = this.accountId;
    const token = this.token;

    // Serialize writes within a session so a slow earlier request cannot
    // overwrite a later choice. Fence queued work before dispatch as well.
    const operation = this.preferenceTail.then(async () => {
      if (!this.isCurrent(gen, origin, account)) return this.state;
      const resp = await this.fetchImpl(`${origin}/api/localization/preference`, {
        method: "PUT",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ locale: locale ?? "" }),
      });
      if (!this.isCurrent(gen, origin, account)) return this.state;
      if (!resp.ok) {
        throw new Error(`Failed to save locale preference (${resp.status})`);
      }
      return this.sync();
    });
    const tail = operation.then(() => undefined, () => undefined);
    this.preferenceTail = tail;
    this.pendingPreferenceGeneration = gen;
    void tail.then(() => {
      if (this.preferenceTail === tail) this.pendingPreferenceGeneration = null;
    });
    return operation;
  }

  private isCurrent(gen: number, origin: string, account: string): boolean {
    return this.generation === gen && this.instanceOrigin === origin && this.accountId === account;
  }

  private async loadVerifiedCatalog(
    origin: string,
    account: string,
    token: string,
    meta: ServerLanguagePackMeta,
    isCurrent: () => boolean,
  ): Promise<MessageCatalog | null> {
    const expectedDigest = meta.content_digest.toLowerCase();
    const cKey = catalogKey(origin, account, meta.locale, expectedDigest);

    // 1. Check bounded account/instance-scoped cache and verify digest before use.
    const cachedRaw = this.readStorage(cKey);
    const cachedBytes = boundedUtf8(cachedRaw);
    if (cachedRaw && cachedBytes) {
      const digest = await this.sha256Hex(cachedBytes);
      if (!isCurrent()) return null;
      if (digest === expectedDigest) {
        const msgs = parseVerifiedMessages(cachedRaw);
        if (msgs) return Object.freeze(msgs);
      }
      this.removeStorage(cKey);
    }

    // 2. Fetch bounded catalog from server and verify SHA-256 digest before rendering.
    try {
      const resp = await this.fetchImpl(
        `${origin}/api/localization/packs/${encodeURIComponent(meta.locale)}`,
        {
          method: "GET",
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        },
      );
      if (!isCurrent() || !resp.ok) return null;
      const buf = new Uint8Array(await resp.arrayBuffer());
      if (!isCurrent()) return null;
      if (buf.byteLength === 0 || buf.byteLength > MAX_CACHED_CATALOG_BYTES) return null;

      const actualDigest = await this.sha256Hex(buf);
      if (!isCurrent()) return null;
      if (actualDigest !== expectedDigest) return null;

      const rawText = new TextDecoder("utf-8", { fatal: true }).decode(buf);
      const msgs = parseVerifiedMessages(rawText);
      if (!msgs) return null;

      this.writeBoundedCatalog(origin, account, cKey, rawText);
      return Object.freeze(msgs);
    } catch {
      return null;
    }
  }

  private async applyOfflineFallback(origin: string, account: string, isCurrent: () => boolean): Promise<LocalizationClientState> {
    if (!isCurrent()) return this.state;
    const raw = this.readStorage(scopeKey(origin, account));
    if (!raw || !boundedUtf8(raw)) return this.state;
    try {
      const snap = JSON.parse(raw) as CachedSnapshotPayload;
      if (typeof snap.revision !== "number" || snap.revision < this.state.revision) {
        return this.state;
      }
      const packs = (Array.isArray(snap.packs) ? snap.packs : []).filter(isCompatiblePack);
      const resolved = resolveLocale(
        packs.map((p) => p.locale),
        snap.server_default,
        snap.user_preference || null,
      );

      let resolution = resolved;
      let activeCatalog: MessageCatalog | null = null;
      let activeDigest: string | null = null;
      let direction: "ltr" | "rtl" = "ltr";

      if (resolved.effectiveLocale !== ENGLISH_LOCALE) {
        const meta = packs.find((p) => p.locale === resolved.effectiveLocale);
        const expectedDigest = meta?.content_digest.toLowerCase() ?? "";
        const cachedDigest = typeof snap.active_digest === "string" ? snap.active_digest.toLowerCase() : "";
        const cacheKey = meta && catalogKey(origin, account, meta.locale, expectedDigest);
        const cachedPack = cacheKey ? this.readStorage(cacheKey) : null;
        const cachedPackBytes = boundedUtf8(cachedPack);

        // Never activate the duplicated active_messages snapshot. Re-read the
        // canonical pack bytes from the digest-keyed cache and verify them before
        // parsing so a modified snapshot cannot inject arbitrary translations.
        if (
          meta &&
          snap.active_locale === resolved.effectiveLocale &&
          cachedDigest === expectedDigest &&
          cachedPack &&
          cachedPackBytes
        ) {
          const actualDigest = await this.sha256Hex(cachedPackBytes);
          if (!isCurrent()) return this.state;
          if (actualDigest === expectedDigest) {
            const messages = parseVerifiedMessages(cachedPack);
            if (messages) {
              activeCatalog = Object.freeze(messages);
              activeDigest = expectedDigest;
              direction = meta.direction;
            }
          } else if (cacheKey) {
            this.removeStorage(cacheKey);
          }
        }

        // If there is no matching verified catalog cache, use the embedded
        // English fallback rather than activating unverified snapshot content.
        if (!activeCatalog) {
          resolution = Object.freeze({ ...resolved, effectiveLocale: ENGLISH_LOCALE });
        }
      }

      const next: LocalizationClientState = Object.freeze({
        instanceOrigin: origin,
        accountId: account,
        revision: snap.revision,
        packs: Object.freeze([...packs]),
        resolution,
        activeCatalog,
        activeDigest,
        direction,
        offlineFallback: true,
      });
      this.emit(next);
      return next;
    } catch {
      return this.state;
    }
  }

  private writeSnapshot(origin: string, account: string, payload: CachedSnapshotPayload): void {
    const raw = JSON.stringify(payload);
    if (boundedUtf8(raw)) {
      this.writeStorage(scopeKey(origin, account), raw);
    }
  }

  private writeBoundedCatalog(origin: string, account: string, key: string, raw: string): void {
    if (!this.storage) return;
    const prefix = `${CACHE_PREFIX}cat:${encodeURIComponent(origin)}:${encodeURIComponent(account)}:`;
    const existing: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const k = this.storage.key(i);
      if (k && k.startsWith(prefix) && k !== key) existing.push(k);
    }
    while (existing.length >= MAX_CACHED_CATALOG_ENTRIES) {
      const victim = existing.shift();
      if (victim) this.removeStorage(victim);
    }
    this.writeStorage(key, raw);
  }

  private evictRevokedCatalogs(origin: string, account: string, validPacks: readonly ServerLanguagePackMeta[]): void {
    if (!this.storage) return;
    const prefix = `${CACHE_PREFIX}cat:${encodeURIComponent(origin)}:${encodeURIComponent(account)}:`;
    const validKeys = new Set(
      validPacks.map((p) => catalogKey(origin, account, p.locale, p.content_digest.toLowerCase())),
    );
    const toDelete: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const k = this.storage.key(i);
      if (k && k.startsWith(prefix) && !validKeys.has(k)) {
        toDelete.push(k);
      }
    }
    for (const k of toDelete) this.removeStorage(k);
  }

  private purgeScopeCache(origin: string, account: string): void {
    if (!this.storage) return;
    const snap = scopeKey(origin, account);
    const catPrefix = `${CACHE_PREFIX}cat:${encodeURIComponent(origin)}:${encodeURIComponent(account)}:`;
    const toDelete: string[] = [];
    for (let i = 0; i < this.storage.length; i++) {
      const k = this.storage.key(i);
      if (k && (k === snap || k.startsWith(catPrefix))) {
        toDelete.push(k);
      }
    }
    for (const k of toDelete) this.removeStorage(k);
  }

  private readStorage(key: string): string | null {
    try {
      return this.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private writeStorage(key: string, value: string): void {
    try {
      this.storage?.setItem(key, value);
    } catch {
      // Ignore quota failures; embedded English remains usable.
    }
  }

  private removeStorage(key: string): void {
    try {
      this.storage?.removeItem(key);
    } catch {
      // Ignore storage cleanup errors.
    }
  }
}
