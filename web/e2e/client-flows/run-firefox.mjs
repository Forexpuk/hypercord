import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { extname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { generateKeyPairSync } from "node:crypto";
import { signWidgetPackage } from "../../../plugins/sdk/sign-widget-package.mjs";
import { driverTimeout } from "../live-app/webdriver-request.mjs";

const here = resolve(fileURLToPath(new URL(".", import.meta.url)));
const webRoot = resolve(here, "../..");
const distRoot = resolve(webRoot, ".e2e-client-flows");
// Normal browser regressions read a frozen Go fixture. The explicit live
// exchange also invokes the real Go writers/readers against a temporary directory.
const liveCryptoExchange = process.env.HC_CRYPTO_WIRE_EXCHANGE === "1";
const cryptoFixturePath = resolve(distRoot, "crypto-wire-go.json");
const cryptoTemp = liveCryptoExchange ? await mkdtemp(join(homedir(), "hypercord-crypto-wire-")) : null;
function runCryptoGo(phase, directory) {
  const result = spawnSync("go", ["test", "-mod=readonly", "./internal/e2ee", "-run", "^TestPQCBrowserWireExchange$", "-count=1"], {
    cwd: resolve(webRoot, "../server"),
    env: {...process.env, HC_TEST_CRYPTO_WIRE_DIR: directory, HC_TEST_CRYPTO_WIRE_PHASE: phase},
    timeout: 120_000, encoding: "utf8", maxBuffer: 128 * 1024,
  });
  if (result.error || result.status !== 0) throw new Error(`Go crypto wire ${phase} failed: ${result.stderr || result.stdout || result.error}`);
}
try {
  if (liveCryptoExchange) {
    runCryptoGo("generate", cryptoTemp);
    await writeFile(cryptoFixturePath, await readFile(join(cryptoTemp, "go.json")));
  } else {
    const frozen = JSON.parse(await readFile(resolve(webRoot, "../server/internal/e2ee/testdata/pqc-wire-interop.json"), "utf8"));
    await writeFile(cryptoFixturePath, JSON.stringify(frozen.go));
  }
} finally {
  // Only synthetic fixture data is written, and no persistent keys are used.
  if (cryptoTemp) await rm(cryptoTemp, {recursive: true, force: true});
}

// The signed installer flow loads the actual graphite template CSS for its
// geometry checks, without changing unrelated client-flow fixtures.
await writeFile(resolve(distRoot, "signed-widget-test-theme.css"),
  await readFile(resolve(webRoot, "src/styles/hypercord-template.css")));

// Generate the data independently after the browser bundle is built. Only
// this isolated test server exposes the fixture; no product loader is added.
const presentation = spawnSync(process.execPath, [
  resolve(webRoot, "../plugins/packages/tamagotchi/build.mjs"), "--renderable",
], {timeout: 10_000, maxBuffer: 128 * 1024});
if (presentation.error || presentation.status !== 0 || !presentation.stdout.length) {
  throw new Error("Independent widget fixture build failed");
}
await writeFile(resolve(distRoot, "widget-presentation-fixture.json"), presentation.stdout);
// Independent signing after the test bundle build. The fixture key is ephemeral
// and is not a production trust root or a user signing credential.
const {publicKey, privateKey} = generateKeyPairSync("ed25519");
const normalizedSignedManifest = JSON.stringify({
  id: "community.signed-widget-browser", name: "Signed synthetic widget", version: "1.0.0",
  description: "", kind: "client", builtin: false, api_version: "2.0",
  icon: "puzzle", category: "custom", permissions: ["ui:rail", "telemetry:read"],
  entrypoints: {client: {slot: "widget", view_type: "declarative", title: "Signed synthetic widget"}},
});
await writeFile(resolve(distRoot, "signed-widget-fixture.json"),
  signWidgetPackage(normalizedSignedManifest, presentation.stdout.toString("utf8"), privateKey));
await writeFile(resolve(distRoot, "signed-widget-update-fixture.json"),
  signWidgetPackage(JSON.stringify({...JSON.parse(normalizedSignedManifest), version: "1.0.1"}),
    presentation.stdout.toString("utf8"), privateKey));
await writeFile(resolve(distRoot, "signed-widget-test-trust.json"),
  JSON.stringify({pinnedPublicKey: Buffer.from(publicKey.export({format:"jwk"}).x,"base64url").toString("hex")}));

const gecko =
  process.env.GECKODRIVER ||
  spawnSync("which", ["geckodriver"], { encoding: "utf8" }).stdout?.trim() ||
  "geckodriver";

async function reservePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolveClose, rejectClose) =>
    server.close((error) => (error ? rejectClose(error) : resolveClose())),
  );
  return port;
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(driverTimeout(options.method ?? "GET", new URL(url).pathname)),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      `${options.method ?? "GET"} ${url} failed (${response.status}): ${JSON.stringify(body)}`,
    );
  }
  return body;
}

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
};
const staticServer = createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    const requestedPath = requestUrl.pathname === "/" ? "/index.html" : requestUrl.pathname;
    const filePath = resolve(distRoot, `.${decodeURIComponent(requestedPath)}`);
    if (!filePath.startsWith(`${distRoot}${sep}`)) {
      response.writeHead(403).end();
      return;
    }
    const content = await readFile(filePath);
    response.writeHead(200, {
      "content-type": mimeTypes[extname(filePath)] ?? "application/octet-stream",
      "cache-control": "no-store",
    });
    response.end(content);
  } catch {
    response.writeHead(404).end();
  }
});

const staticPort = await reservePort();
staticServer.listen(staticPort, "127.0.0.1");
await once(staticServer, "listening");
const driverPort = await reservePort();
// Use a profile accessible to both geckodriver and packaged Firefox, as in live-app E2E.
const profileRoot = await mkdtemp(join(homedir(), "hypercord-client-flows-"));
const driver = spawn(gecko, [
  "--host", "127.0.0.1", "--port", String(driverPort),
  "--websocket-port", "0", "--profile-root", profileRoot, "--log", "warn",
], { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
const driverUrl = `http://127.0.0.1:${driverPort}`;
let sessionId;
let spawnError;
let startupLog = "";
driver.on("error", (error) => { spawnError = error; });
for (const stream of [driver.stdout, driver.stderr]) {
  stream.on("data", (chunk) => {
    if (!sessionId) startupLog = (startupLog + chunk.toString()).slice(-2048);
  });
}
const exited = () => driver.exitCode !== null || driver.signalCode !== null;
const sleep = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms));
function stop(signal) {
  if (!driver.pid) return;
  try {
    if (process.platform === "win32") driver.kill(signal);
    else process.kill(-driver.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
}

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (spawnError || exited()) throw new Error("geckodriver failed to start", { cause: spawnError });
    try {
      const status = await fetchJson(`${driverUrl}/status`);
      if (status.value?.ready === true) {
        ready = true;
        break;
      }
    } catch { /* wait for driver readiness */ }
    await sleep(100);
  }
  if (!ready) throw new Error("geckodriver did not become ready");

  const created = await fetchJson(`${driverUrl}/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      capabilities: {
        alwaysMatch: {
          browserName: "firefox",
          "moz:firefoxOptions": { args: ["-headless"], prefs: {
            "ui.prefersReducedMotion": process.env.HC_TEST_REDUCED_MOTION === "1" ? 1 : 0,
          } },
        },
      },
    }),
  });
  sessionId = created.value?.sessionId ?? created.sessionId;
  if (!sessionId) {
    throw new Error(`WebDriver returned no session ID: ${JSON.stringify(created)}`);
  }

  await fetchJson(`${driverUrl}/session/${sessionId}/timeouts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ script: 60_000, pageLoad: 30_000, implicit: 0 }),
  });
  await fetchJson(`${driverUrl}/session/${sessionId}/url`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `http://127.0.0.1:${staticPort}/` }),
  });

  // AudioContext requires an actual user activation in Firefox. Exercise a
  // trusted WebDriver click rather than disabling the browser's autoplay policy.
  const activation = await fetchJson(`${driverUrl}/session/${sessionId}/execute/sync`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ script: `
      const button = document.createElement("button");
      button.id = "client-flow-audio-activation";
      button.textContent = "Start client-flow tests";
      button.style.cssText = "position:fixed;top:8px;left:8px;z-index:2147483647";
      button.addEventListener("click", () => button.remove(), {once:true});
      document.body.appendChild(button);
      return button;
    `, args: [] }),
  });
  const activationId = activation.value?.["element-6066-11e4-a52e-4f735466cecf"];
  if (!activationId) throw new Error("Missing browser activation element");
  await fetchJson(`${driverUrl}/session/${sessionId}/element/${activationId}/click`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  });
  // Keep the WebDriver command channel available for a trusted gesture when
  // the audio fixture requests it, rather than relying on a stale activation
  // from the beginning of the suite. The overall deadline is unchanged.
  const execute = async script => (await fetchJson(`${driverUrl}/session/${sessionId}/execute/sync`, {
    method: "POST", headers: {"content-type": "application/json"},
    body: JSON.stringify({script,args:[]}),
  })).value;
  const harnessDeadline = Date.now()+5000;
  while (!await execute("return typeof window.runClientFlowsE2E === 'function'")) {
    if (Date.now()>=harnessDeadline) throw new Error("E2E harness did not load");
    await sleep(50);
  }
  await execute(`
    window.runClientFlowsE2E().then(result => { window.__clientFlowsResult=result; },
      error => { window.__clientFlowsResult={error:String(error?.message||error)+"\\n"+String(error?.stack||"")}; });
  `);
  const deadline=Date.now()+60_000;
  let result;
  while(Date.now()<deadline) {
    const status=await execute("return {result:window.__clientFlowsResult??null,activation:document.getElementById('rc9-activate-audio')}");
    if(status.result) { result=status.result; break; }
    const id=status.activation?.["element-6066-11e4-a52e-4f735466cecf"];
    if(id) await fetchJson(`${driverUrl}/session/${sessionId}/element/${id}/click`, {
      method:"POST",headers:{"content-type":"application/json"},body:"{}",
    });
    await sleep(100);
  }
  if(!result) throw new Error("Client-flow suite exceeded 60 second deadline");
  if (!result || result.error || result.ok !== true) {
    throw new Error(result?.error ?? `Unexpected browser result: ${JSON.stringify(result)}`);
  }

  await fetchJson(`${driverUrl}/session/${sessionId}/execute/sync`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ script: "window.unmountClientFlowsFixture?.();", args: [] }),
  });

  const { cryptoWireResponse, ...publicResult } = result;
  if (!cryptoWireResponse) throw new Error("Browser crypto response missing");
  if (liveCryptoExchange) {
    const verifyDir = await mkdtemp(join(homedir(), "hypercord-crypto-verify-"));
    try {
      await writeFile(join(verifyDir, "browser.json"), JSON.stringify(cryptoWireResponse), {mode: 0o600});
      runCryptoGo("verify", verifyDir);
      publicResult.checks.push("crypto-wire-browser-go-read");
    } finally {
      await rm(verifyDir, {recursive: true, force: true});
    }
  }
  console.log(JSON.stringify({ browser: "Firefox", ...publicResult }));
} catch (error) {
  if (!sessionId && startupLog.trim()) console.error("Driver startup diagnostics:\n" + startupLog.trim());
  throw error;
} finally {
  try {
    if (sessionId) {
      await fetchJson(`${driverUrl}/session/${sessionId}`, { method: "DELETE" }).catch(() => {});
    }
    stop("SIGTERM");
    if (!exited() && driver.pid) await Promise.race([once(driver, "exit"), sleep(3000)]);
    if (process.platform !== "win32" || !exited()) stop("SIGKILL");
    if (!exited() && driver.pid) await Promise.race([once(driver, "exit"), sleep(3000)]);
  } finally {
    await Promise.all([
      rm(profileRoot, { recursive: true, force: true }),
      new Promise((resolveClose) => staticServer.close(() => resolveClose())),
    ]);
  }
}
