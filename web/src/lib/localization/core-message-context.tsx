"use client";
import { createContext, useContext } from "react";
import { createCoreMessageLookup, LEGACY_RUSSIAN, type CoreMessageLookup } from "./core-messages";

// Preserve the existing application language while migrating individual
// surfaces. The eventual authenticated composition must supply a lookup
// constructed from the verified Core catalog and effective locale.
const CoreMessageContext = createContext<CoreMessageLookup>(
  createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN }),
);
export const CoreMessageProvider = CoreMessageContext.Provider;
export function useCoreMessages(): CoreMessageLookup {
  return useContext(CoreMessageContext);
}
