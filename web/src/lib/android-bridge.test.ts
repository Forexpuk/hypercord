import { afterEach, describe, expect, it, vi } from "vitest";
import { getAndroidBridge } from "./android-bridge";
import { isWebAuthnAvailable } from "./webauthn";

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

function fixture() {
  const messages: Array<Record<string, unknown>> = [];
  const channel = { onmessage: null as null | ((event: {data: unknown}) => void), postMessage: (data: string) => messages.push(JSON.parse(data)) };
  const page = { HyperCordAndroidMessage: channel, __hcNativeDownloadToken: "a".repeat(64), top: null as unknown, navigator: {userAgent: "HyperCordAndroid/3.0"} };
  page.top = page;
  vi.stubGlobal("window", page);
  return { messages, channel, page };
}

describe("Android native transport compatibility", () => {
  it("preserves installed synchronous legacy clients", () => {
    const legacy = { getFcmToken: () => "public-fixture", isWebAuthnSupported: () => false };
    const page = { HyperCordAndroid: legacy, top: null as unknown, navigator: {userAgent: "HyperCordAndroid/2.0"} };
    page.top = page;
    vi.stubGlobal("window", page);
    expect(getAndroidBridge()).toBe(legacy);
  });
  it("correlates asynchronous replies without forwarding web session secrets", async () => {
    const {channel, messages} = fixture();
    const bridge = getAndroidBridge()!;
    bridge.setSession?.("synthetic-session", "fixture-user", "https://example.invalid");
    bridge.clearSession?.();
    expect(messages).toEqual([]);
    const one = bridge.getFcmToken!();
    const two = bridge.isWebAuthnSupported!();
    expect(messages.map(m => m.method)).toEqual(["getFcmToken", "isWebAuthnSupported"]);
    expect(messages.every(m => m.token === "a".repeat(64))).toBe(true);
    channel.onmessage?.({data: JSON.stringify({id: messages[1].id, ok: true, value: true})});
    channel.onmessage?.({data: JSON.stringify({id: messages[0].id, ok: true, value: "public-fixture"})});
    await expect(one).resolves.toBe("public-fixture");
    await expect(two).resolves.toBe(true);
  });
  it("fails closed for missing modern channel and refuses legacy downgrade", async () => {
    const legacy = { isWebAuthnSupported: () => true };
    const page = { HyperCordAndroid: legacy, top: null as unknown, navigator: {userAgent: "HyperCordAndroid/3.0"} };
    page.top = page;
    vi.stubGlobal("window", page);
    expect(getAndroidBridge()).not.toBe(legacy);
    expect(await getAndroidBridge()?.isWebAuthnSupported?.()).toBe(false);
  });
  it("refuses unavailable authorization, unexpected result type and unconfirmed writes", async () => {
    vi.useFakeTimers();
    const {channel, messages, page} = fixture();
    const bridge = getAndroidBridge()!;
    page.__hcNativeDownloadToken = "";
    await expect(bridge.getFcmToken!()).resolves.toBeNull();
    expect(messages).toHaveLength(0);
    page.__hcNativeDownloadToken = "b".repeat(64);
    const supported = bridge.isWebAuthnSupported!();
    channel.onmessage?.({data: JSON.stringify({id: messages[0].id, ok: true, value: "true"})});
    await expect(supported).resolves.toBe(false);
    const saved = bridge.saveBase64File!(page.__hcNativeDownloadToken, "fixture.txt", "text/plain", "YQ==");
    const refusal = expect(saved).rejects.toThrow("Native operation not confirmed");
    await vi.advanceTimersByTimeAsync(30000);
    await refusal;
  });
  it("rejects a reply for a revoked document and never treats failure as success", async () => {
    const {channel, messages, page} = fixture();
    const bridge = getAndroidBridge()!;
    const old = bridge.getInstallationId!();
    page.__hcNativeDownloadToken = "c".repeat(64);
    channel.onmessage?.({data: JSON.stringify({id: messages[0].id, ok: true, value: "synthetic-id"})});
    await expect(old).resolves.toBeNull();
    const failed = bridge.saveBase64File!(page.__hcNativeDownloadToken, "fixture.txt", "text/plain", "YQ==");
    channel.onmessage?.({data: JSON.stringify({id: messages[1].id, ok: true, value: false})});
    await expect(failed).resolves.toBe(false);
    const success = bridge.saveBase64File!(page.__hcNativeDownloadToken, "fixture.txt", "text/plain", "YQ==");
    channel.onmessage?.({data: JSON.stringify({id: messages[2].id, ok: true, value: true})});
    await expect(success).resolves.toBe(true);
  });
  it("WebAuthn requires the confirmed native capability rather than a Promise truth value", async () => {
    const {channel, messages, page} = fixture();
    Object.assign(page, {isSecureContext:true, PublicKeyCredential:class {}});
    vi.stubGlobal("navigator", {credentials:{get:()=>{},create:()=>{}}});
    const support = isWebAuthnAvailable();
    channel.onmessage?.({data:JSON.stringify({id:messages[0].id,ok:true,value:false})});
    await expect(support).resolves.toBe(false);
    const confirmed = isWebAuthnAvailable();
    channel.onmessage?.({data:JSON.stringify({id:messages[1].id,ok:true,value:true})});
    await expect(confirmed).resolves.toBe(true);
    Object.assign(page, {HyperCordAndroidMessage:undefined});
    await expect(isWebAuthnAvailable()).resolves.toBe(false);
    page.navigator.userAgent = "ordinary browser";
    await expect(isWebAuthnAvailable()).resolves.toBe(true);
  });
  it("does not expose the adapter in subframes", () => {
    const {page} = fixture(); page.top = {};
    expect(getAndroidBridge()).toBeNull();
  });
});
