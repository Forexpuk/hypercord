"use client";

import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import {
  type LocalizationCatalogClient,
  type LocalizationClientState,
} from "./catalog-client";
import { CoreMessageProvider } from "./core-message-context";
import { createCoreMessageLookup } from "./core-messages";
import { ENGLISH_LOCALE, type MessageCatalog } from "./locale-resolution";

export interface LocalizationRuntimeContextValue {
  readonly client: LocalizationCatalogClient;
  readonly state: LocalizationClientState;
}

const LocalizationRuntimeContext = createContext<LocalizationRuntimeContextValue | null>(null);

export function useLocalizationRuntime(): LocalizationRuntimeContextValue | null {
  return useContext(LocalizationRuntimeContext);
}

export interface LocalizationRuntimeProviderProps {
  /** Authenticated localization catalog client managing inventory and verified packs. */
  client: LocalizationCatalogClient;
  /**
   * Optional embedded fallback catalogs (e.g. transitional compatibility catalog
   * when no server pack is active). When omitted, zero-pack default is English ("en").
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
 */
export function LocalizationRuntimeProvider({
  client,
  fallbackCatalogs,
  documentElement,
  children,
}: LocalizationRuntimeProviderProps) {
  const [state, setState] = useState<LocalizationClientState>(() => client.getState());

  useEffect(() => {
    setState(client.getState());
    return client.subscribe((next) => setState(next));
  }, [client]);

  const effectiveLocale = state.resolution.effectiveLocale || ENGLISH_LOCALE;
  const direction = state.direction;

  useEffect(() => {
    const target =
      documentElement !== undefined
        ? documentElement
        : typeof document !== "undefined"
          ? document.documentElement
          : null;
    syncDocumentLocaleAttributes(target, effectiveLocale, direction);
  }, [documentElement, effectiveLocale, direction]);

  const lookup = useMemo(() => {
    const catalogs: Record<string, MessageCatalog> = fallbackCatalogs ? { ...fallbackCatalogs } : {};
    if (effectiveLocale !== ENGLISH_LOCALE && state.activeCatalog) {
      catalogs[effectiveLocale] = state.activeCatalog;
    }
    return createCoreMessageLookup(effectiveLocale, catalogs);
  }, [effectiveLocale, state.activeCatalog, fallbackCatalogs]);

  const runtimeValue = useMemo<LocalizationRuntimeContextValue>(
    () => ({ client, state }),
    [client, state],
  );

  return (
    <LocalizationRuntimeContext.Provider value={runtimeValue}>
      <CoreMessageProvider value={lookup}>{children}</CoreMessageProvider>
    </LocalizationRuntimeContext.Provider>
  );
}
