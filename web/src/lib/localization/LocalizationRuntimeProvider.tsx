"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useSyncExternalStore } from "react";
import type { LocalizationCatalogClient, LocalizationClientState } from "./catalog-client";
import { CoreMessageProvider } from "./core-message-context";
import { createCoreMessageLookup } from "./core-messages";
import { ENGLISH_LOCALE } from "./locale-resolution";

interface LocalizationRuntimeContextValue {
  readonly client: LocalizationCatalogClient;
  readonly state: LocalizationClientState;
}
const LocalizationRuntimeContext = createContext<LocalizationRuntimeContextValue | null>(null);

export function useLocalizationRuntime(): LocalizationRuntimeContextValue | null {
  return useContext(LocalizationRuntimeContext);
}

// The composition root owns authenticated client binding, synchronization and
// cleanup. This provider only publishes the current verified snapshot.
export function LocalizationRuntimeProvider({ client, documentElement, children }: {
  client: LocalizationCatalogClient;
  documentElement?: { lang: string; dir: string } | null;
  children: React.ReactNode;
}) {
  const subscribe = useCallback((notify: () => void) => client.subscribe(notify), [client]);
  const getSnapshot = useCallback(() => client.getState(), [client]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const locale = state.activeCatalog ? state.resolution.effectiveLocale : ENGLISH_LOCALE;
  const direction = locale === ENGLISH_LOCALE ? "ltr" : state.direction;
  const lookup = useMemo(() => createCoreMessageLookup(locale,
    locale !== ENGLISH_LOCALE && state.activeCatalog ? { [locale]: state.activeCatalog } : {}),
    [locale, state.activeCatalog]);
  const runtime = useMemo(() => ({ client, state }), [client, state]);

  useEffect(() => {
    const target = documentElement === undefined
      ? (typeof document !== "undefined" ? document.documentElement : null)
      : documentElement;
    if (!target) return;
    const before = { lang: target.lang, dir: target.dir };
    if (target.lang !== locale) target.lang = locale;
    if (target.dir !== direction) target.dir = direction;
    return () => {
      if (target.lang === locale) target.lang = before.lang;
      if (target.dir === direction) target.dir = before.dir;
    };
  }, [documentElement, locale, direction]);

  return <LocalizationRuntimeContext.Provider value={runtime}>
    <CoreMessageProvider value={lookup}>{children}</CoreMessageProvider>
  </LocalizationRuntimeContext.Provider>;
}
