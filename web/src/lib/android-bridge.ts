/** Versioned Android bridge contract. The legacy ABI remains available to
 * installed v2 APKs; the origin-scoped v3 transport has no legacy fallback. */
type MaybePromise<T> = T | Promise<T>;

export interface HyperCordAndroidBridge {
  isWebAuthnSupported?: () => MaybePromise<boolean>;
  showNotification?: (title: string, body: string, kind?: string) => MaybePromise<void | boolean>;
  setSession?: (token: string, userId: string, baseUrl: string) => void;
  clearSession?: () => void;
  setCallNotifyMode?: (mode: string) => void;
  setCallActive?: (active: boolean) => void;
  enterPip?: () => MaybePromise<void | boolean>;
  getFcmToken?: () => MaybePromise<string | null>;
  getInstallationId?: () => MaybePromise<string | null>;
  getServerUrl?: () => MaybePromise<string | null>;
  setServerUrl?: (capabilityToken: string, url: string) => MaybePromise<boolean>;
  saveKek?: (capabilityToken: string, kekB64: string) => MaybePromise<boolean>;
  loadKek?: (capabilityToken: string) => MaybePromise<string | null>;
  clearKek?: (capabilityToken: string) => MaybePromise<void>;
  saveBase64File?: (capabilityToken: string, name: string, mime: string, b64: string) => MaybePromise<boolean | void>;
}

type MessageChannel = {
  postMessage: (data: string) => void;
  onmessage: ((event: {data: unknown}) => void) | null;
};
type BridgePage = Window & {
  HyperCordAndroid?: HyperCordAndroidBridge;
  HyperCordAndroidMessage?: MessageChannel;
  __hcNativeDownloadToken?: string;
};
type Pending = {resolve: (value: unknown) => void; reject: () => void; timer: ReturnType<typeof setTimeout>; token: string};
const closed: HyperCordAndroidBridge = Object.freeze({isWebAuthnSupported: () => false, saveBase64File: () => false});
const adapters = new WeakMap<MessageChannel, HyperCordAndroidBridge>();
const tokenPattern = /^[a-f0-9]{64}$/;
const MAX_PENDING = 16;
const TIMEOUT = 30000;

function requestId(): string {
  // Older WebViews can support the message listener without randomUUID.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}

function createAdapter(page: BridgePage, channel: MessageChannel): HyperCordAndroidBridge {
  const pending = new Map<string, Pending>();
  const unconfirmed = () => new Error("Native operation not confirmed");
  channel.onmessage = ({data}) => {
    if (typeof data !== "string") return;
    try {
      const reply = JSON.parse(data);
      if (!reply || typeof reply.id !== "string") return;
      const entry = pending.get(reply.id);
      if (!entry) return;
      pending.delete(reply.id);
      clearTimeout(entry.timer);
      if (page.__hcNativeDownloadToken !== entry.token || reply.ok !== true) entry.reject();
      else entry.resolve(reply.value);
    } catch { /* Invalid responses never complete a pending operation. */ }
  };
  function request(method: string, args: unknown[] = [], suppliedToken?: string): Promise<unknown> {
    const token = page.__hcNativeDownloadToken;
    if (!token || !tokenPattern.test(token) || (suppliedToken !== undefined && suppliedToken !== token) || pending.size >= MAX_PENDING) {
      return Promise.reject(unconfirmed());
    }
    return new Promise((resolve, reject) => {
      const id = requestId();
      const timer = setTimeout(() => { pending.delete(id); reject(unconfirmed()); }, TIMEOUT);
      pending.set(id, {resolve, reject: () => reject(unconfirmed()), timer, token});
      try { channel.postMessage(JSON.stringify({id, token, method, args})); }
      catch { clearTimeout(timer); pending.delete(id); reject(unconfirmed()); }
    });
  }
  const readBoolean = async (method: string) => { try { return await request(method) === true; } catch { return false; } };
  const readString = async (method: string, token?: string) => {
    try { const value = await request(method, [], token); return typeof value === "string" ? value : null; }
    catch { return null; }
  };
  const command = (method: string, args: unknown[] = []) => { void request(method, args).catch(() => {}); };
  const writeBoolean = async (method: string, args: unknown[], token?: string) => {
    const value = await request(method, args, token);
    if (typeof value !== "boolean") throw unconfirmed();
    return value;
  };
  return Object.freeze({
    isWebAuthnSupported: () => readBoolean("isWebAuthnSupported"),
    getFcmToken: () => readString("getFcmToken"),
    getInstallationId: () => readString("getInstallationId"),
    getServerUrl: () => readString("getServerUrl"),
    // Native v2 session methods were no-ops. Never send bearer tokens to v3.
    setSession: () => {}, clearSession: () => {},
    showNotification: (title: string, body: string, kind?: string) => writeBoolean("showNotification", [title, body, kind ?? "message"]),
    setCallNotifyMode: (mode: string) => command("setCallNotifyMode", [mode]),
    setCallActive: (active: boolean) => command("setCallActive", [active]),
    enterPip: () => writeBoolean("enterPip", []),
    setServerUrl: (token: string, url: string) => writeBoolean("setServerUrl", [url], token),
    saveKek: (token: string, kek: string) => writeBoolean("saveKek", [kek], token),
    loadKek: (token: string) => readString("loadKek", token),
    clearKek: async (token: string) => { if (!await writeBoolean("clearKek", [], token)) throw unconfirmed(); },
    saveBase64File: (token: string, name: string, mime: string, b64: string) => writeBoolean("saveBase64File", [name, mime, b64], token),
  });
}

export function getAndroidBridge(): HyperCordAndroidBridge | null {
  if (typeof window === "undefined" || window.top !== window) return null;
  const page = window as BridgePage;
  const channel = page.HyperCordAndroidMessage;
  if (channel && typeof channel.postMessage === "function") {
    let adapter = adapters.get(channel);
    if (!adapter) { adapter = createAdapter(page, channel); adapters.set(channel, adapter); }
    return adapter;
  }
  if (/HyperCordAndroid\/(?:[3-9]|[1-9][0-9]+)\./.test(page.navigator.userAgent)) return closed;
  return page.HyperCordAndroid || null;
}
