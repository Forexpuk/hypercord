"use client";
import { createContext, useContext } from "react";
import { createCoreMessageLookup, type CoreMessageLookup } from "./core-messages";

// Default runtime baseline is complete embedded English ("en").
const CoreMessageContext = createContext<CoreMessageLookup>(
  createCoreMessageLookup("en"),
);
export const CoreMessageProvider = CoreMessageContext.Provider;
export function useCoreMessages(): CoreMessageLookup {
  return useContext(CoreMessageContext);
}
