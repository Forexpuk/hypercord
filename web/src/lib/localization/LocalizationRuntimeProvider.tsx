"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  LocalizationCatalogClient,
  type FetchLike,
  type LocalizationClientState,
  type Sha256HexFn,
  type StorageLike,
} from "./catalog-client";
import { CoreMessageProvider } from "./core-message-context";
import { createCoreMessageLookup } from "./core-messages";
import { ENGLISH_LOCALE, type MessageCatalog } from "./locale-resolution";

export interface LocalizationAuthSession {
  readonly token: string;
  readonly accountId: string;
  readonly instanceOrigin: string;
}

export interface LocalizationRuntimeContextValue {
  readonly client: LocalizationCatalogClient;
  readonly state: LocalizationClientState;
  readonly setAuthSession: (session: LocalizationAuthSession | null) => void;
}

const INVENTORY_REFRESH_INTERVAL_MS = 60_000;

/** Register visible-session refresh triggers and return their symmetric cleanup. */
export function subscribeInventoryRefresh(refreshInventory: () => void): () => void {
  const refresh = () => {
    if (document.visibilityState !== "hidden") refreshInventory();
  };
  window.addEventListener("focus", refresh);
  window.addEventListener("online", refresh);
  document.addEventListener("visibilitychange", refresh);
  const interval = window.setInterval(refresh, INVENTORY_REFRESH_INTERVAL_MS);
  return () => {
    window.clearInterval(interval);
    window.removeEventListener("focus", refresh);
    window.removeEventListener("online", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}

const LocalizationRuntimeContext = createContext<LocalizationRuntimeContextValue | null>(null);

export function useLocalizationRuntime(): LocalizationRuntimeContextValue | null {
  return useContext(LocalizationRuntimeContext);
}

export interface LocalizationRuntimeProviderProps {
  /**
   * Optional pre-configured localization catalog client (for unit tests and
   * browser flows). When omitted, the provider manages an internal client.
   */
  client?: LocalizationCatalogClient;
  fetchImpl?: FetchLike;
  storage?: StorageLike | null;
  sha256Hex?: Sha256HexFn;
  /**
   * Optional embedded fallback catalogs. Zero-pack default is English ("en").
   */
  fallbackCatalogs?: Readonly<Record<string, MessageCatalog>>;
  /**
   * Optional document target for synchronizing lang and dir attributes.
   * Defaults to window.document.documentElement when running in a browser.
   */
  documentElement?: { lang: string; dir: string } | null;
  children: React.ReactNode;
}

/**
 * Pure helper applying effective locale and text direction to the root element.
 * Keeps DOM updates idempotent so live locale changes never trigger page reloads.
 */
export function syncDocumentLocaleAttributes(
  target: { lang: string; dir: string } | null | undefined,
  effectiveLocale: string,
  direction: "ltr" | "rtl",
): void {
  if (!target) return;
  const nextLang = effectiveLocale || ENGLISH_LOCALE;
  const nextDir = direction === "rtl" ? "rtl" : "ltr";
  if (target.lang !== nextLang) target.lang = nextLang;
  if (target.dir !== nextDir) target.dir = nextDir;
}

/**
 * Live runtime provider that connects LocalizationCatalogClient to
 * CoreMessageProvider and keeps <html lang dir> synchronized in place.
 * Only activates a non-English locale once its catalog has been verified.
 */
export function LocalizationRuntimeProvider({
  client,
  fetchImpl,
  storage,
  sha256Hex,
  fallbackCatalogs,
  documentElement,
  children,
}: LocalizationRuntimeProviderProps) {
  const [internalClient] = useState(
    () => new LocalizationCatalogClient({ fetchImpl, storage, sha256Hex }),
  );
  const activeClient = client ?? internalClient;

  const subscribe = useCallback(
    (notify: () => void) => activeClient.subscribe(notify),
    [activeClient],
  );
  const getSnapshot = useCallback(() => activeClient.getState(), [activeClient]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const setAuthSession = useCallback(
    (session: LocalizationAuthSession | null) => {
      if (session && session.token && session.accountId && session.instanceOrigin) {
        activeClient.setSession(session.instanceOrigin, session.accountId, session.token);
        if (activeClient.getState().revision < 0) {
          void activeClient.syncIfIdle();
        }
        return;
      }
      const current = activeClient.getState();
      if (current.accountId || current.instanceOrigin || current.revision >= 0) {
        activeClient.clearForLogout();
      }
    },
    [activeClient],
  );

  // Active sessions discover remote pack edits and recover from transient
  // failures without reopening settings. Background tabs refresh on return.
  useEffect(() => {
    if (!state.accountId || !state.instanceOrigin || typeof window === "undefined") return;
    return subscribeInventoryRefresh(() => { void activeClient.syncIfIdle(); });
  }, [activeClient, state.accountId, state.instanceOrigin]);

  // Only expose a non-English locale once the verified catalog is loaded.
  const effectiveLocale = state.activeCatalog
    ? state.resolution.effectiveLocale || ENGLISH_LOCALE
    : ENGLISH_LOCALE;
  const direction = effectiveLocale === ENGLISH_LOCALE ? "ltr" : state.direction;

  useEffect(() => {
    const target =
      documentElement !== undefined
        ? documentElement
        : typeof document !== "undefined"
          ? document.documentElement
          : null;
    if (!target) return;
    const before = { lang: target.lang, dir: target.dir };
    syncDocumentLocaleAttributes(target, effectiveLocale, direction);
    return () => {
      if (target.lang === effectiveLocale) target.lang = before.lang;
      if (target.dir === direction) target.dir = before.dir;
    };
  }, [documentElement, effectiveLocale, direction]);

  const lookup = useMemo(() => {
    const catalogs: Record<string, MessageCatalog> = fallbackCatalogs ? { ...fallbackCatalogs } : {};
    if (effectiveLocale !== ENGLISH_LOCALE && state.activeCatalog) {
      catalogs[effectiveLocale] = state.activeCatalog;
    }
    return createCoreMessageLookup(effectiveLocale, catalogs);
  }, [effectiveLocale, state.activeCatalog, fallbackCatalogs]);

  const runtimeValue = useMemo<LocalizationRuntimeContextValue>(
    () => ({ client: activeClient, state, setAuthSession }),
    [activeClient, state, setAuthSession],
  );

  return (
    <LocalizationRuntimeContext.Provider value={runtimeValue}>
      <CoreMessageProvider value={lookup}>{children}</CoreMessageProvider>
    </LocalizationRuntimeContext.Provider>
  );
}
