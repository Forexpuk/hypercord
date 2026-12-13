import { getAndroidBridge } from "./android-bridge";

const page = window as Window & {__fixtureStatus?: string; __hcNativeDownloadToken?: string; HyperCordAndroidMessage?: {postMessage:(data:string)=>void}};
const check = (condition: boolean) => { if (!condition) throw new Error("fixture assertion"); };
async function run() {
  const bridge = getAndroidBridge();
  check(!!bridge && !!page.HyperCordAndroidMessage);
  check(await bridge!.getServerUrl!() === location.origin);
  check(await bridge!.isWebAuthnSupported!() === true);
  check(await bridge!.getFcmToken!() === "synthetic-fixture");
  check(await bridge!.saveBase64File!(page.__hcNativeDownloadToken!, "fixture.txt", "text/plain", "YQ==") === true);
  const other = location.hostname === "bridge-a.invalid" ? "https://bridge-b.invalid" : "https://bridge-a.invalid";
  const sameFrame = document.createElement("iframe");
  const otherFrame = document.createElement("iframe");
  const received = new Set<string>();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { window.removeEventListener("message", onMessage); reject(new Error("fixture frame deadline")); }, 5000);
    function onMessage(event: MessageEvent) {
      if (event.source === sameFrame.contentWindow && event.origin === location.origin && event.data?.fixture === "same" && event.data.present === true) received.add("same");
      if (event.source === otherFrame.contentWindow && event.origin === other && event.data?.fixture === "other" && event.data.present === false) received.add("other");
      if (received.size === 2) { clearTimeout(timer); window.removeEventListener("message", onMessage); resolve(); }
    }
    window.addEventListener("message", onMessage);
    sameFrame.src = `${location.origin}/fixture-frame`;
    otherFrame.src = `${other}/fixture-frame`;
    document.body.append(sameFrame, otherFrame);
  });
  // Synthetic stale-document control; the real dispatcher must not receive it.
  page.HyperCordAndroidMessage!.postMessage(JSON.stringify({id: crypto.randomUUID(), token: "0".repeat(64), method: "getInstallationId", args: []}));
  check(await bridge!.getServerUrl!() === location.origin);
  page.__fixtureStatus = "PASS";
}
window.addEventListener("hc-native-bridge-ready", () => { void run().catch(() => { page.__fixtureStatus = "FAIL"; }); }, {once: true});
