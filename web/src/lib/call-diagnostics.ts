import { createCoreMessageLookup, LEGACY_RUSSIAN, type CoreMessageLookup } from "@/lib/localization/core-messages";

const LEGACY_CALL_DIAGNOSTICS_LOOKUP = createCoreMessageLookup("ru", { ru: LEGACY_RUSSIAN });

export interface CallConnectionInfo {
  label: string;
  hint: string;
  tone: "good" | "warning" | "error" | "neutral";
}

export function getCallConnectionInfo(
  iceState: string,
  t: CoreMessageLookup = LEGACY_CALL_DIAGNOSTICS_LOOKUP,
): CallConnectionInfo {
  switch (iceState) {
    case "connected":
    case "completed":
      return {
        label: t("call.ice.connected.label"),
        hint: t("call.ice.connected.hint"),
        tone: "good",
      };
    case "checking":
      return {
        label: t("call.ice.checking.label"),
        hint: t("call.ice.checking.hint"),
        tone: "warning",
      };
    case "disconnected":
      return {
        label: t("call.ice.disconnected.label"),
        hint: t("call.ice.disconnected.hint"),
        tone: "warning",
      };
    case "failed":
      return {
        label: t("call.ice.failed.label"),
        hint: t("call.ice.failed.hint"),
        tone: "error",
      };
    case "closed":
      return {
        label: t("call.ice.closed.label"),
        hint: t("call.ice.closed.hint"),
        tone: "neutral",
      };
    case "new":
      return {
        label: t("call.ice.new.label"),
        hint: t("call.ice.new.hint"),
        tone: "neutral",
      };
    default:
      return {
        label: t("call.ice.unknown.label"),
        hint: t("call.ice.unknown.hint"),
        tone: "warning",
      };
  }
}
