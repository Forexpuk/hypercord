import { describe, expect, it } from "vitest";
import { getCallConnectionInfo } from "./call-diagnostics";
import { describeMediaE2EERejection } from "./call-media-capabilities";
import { createCoreMessageLookup } from "@/lib/localization/core-messages";

describe("getCallConnectionInfo", () => {
  it("reports active ICE without presenting it as an end-to-end media quality score", () => {
    const info = getCallConnectionInfo("connected");

    expect(info.label).toBe("Соединение установлено");
    expect(info.hint).toContain("не точная оценка качества медиа");
    expect(info.tone).toBe("good");
  });

  it("offers TURN and network guidance when ICE fails", () => {
    const info = getCallConnectionInfo("failed");

    expect(info.label).toBe("Не удалось установить соединение");
    expect(info.hint).toContain("доступность TURN");
    expect(info.tone).toBe("error");
  });

  it("explains that a disconnected peer is being retried automatically", () => {
    const info = getCallConnectionInfo("disconnected");

    expect(info.hint).toContain("автоматическая попытка переподключения");
    expect(info.tone).toBe("warning");
  });

  it("does not mislabel unknown browser states as connected", () => {
    expect(getCallConnectionInfo("future-state").tone).toBe("warning");
  });

  it("localizes ICE diagnostics and Media E2EE rejections with English and partial Japanese fallback", () => {
    const en = createCoreMessageLookup("en");
    const ja = createCoreMessageLookup("ja", {
      ja: { "call.ice.connected.label": "接続済み" },
    });

    const enConnected = getCallConnectionInfo("connected", en);
    expect(enConnected.label).toBe("Connected");
    expect(enConnected.hint).not.toMatch(/[А-Яа-яЁё]/u);

    const jaConnected = getCallConnectionInfo("connected", ja);
    expect(jaConnected.label).toBe("接続済み");
    expect(jaConnected.hint).toContain("ICE state");

    expect(describeMediaE2EERejection("local_browser_unsupported", en)).toContain("WebRTC Encoded Transform");
    expect(describeMediaE2EERejection("local_browser_unsupported", en)).not.toMatch(/[А-Яа-яЁё]/u);
    expect(describeMediaE2EERejection("peer_requires_unsupported_version", en)).toContain("incompatible Media E2EE");
  });
});
