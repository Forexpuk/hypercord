import { createServer } from "node:http";
import { readFile, mkdtemp, rm } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { extname, join, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import net from "node:net";
import { createDriverRequest } from "../live-app/webdriver-request.mjs";

const here = resolve(fileURLToPath(new URL(".", import.meta.url)));
const webRoot = resolve(here, "../..");
const distRoot = resolve(webRoot, ".e2e-client-flows");
const gecko =
  process.env.GECKODRIVER ||
  spawnSync("which", ["geckodriver"], { encoding: "utf8" }).stdout.trim() ||
  "/snap/bin/geckodriver";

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

const mimeTypes = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
};
const heldResponses = new Map();
const keyLifecycle = { keys: 0, bundles: 0 };
const logoutLifecycle = { count: 0, authorization: "" };
let disconnectLogout = false;
function json(response, status, value) {
  response.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
  response.end(JSON.stringify(value));
}
function holdResponse(id, response) {
  if (heldResponses.has(id)) { response.writeHead(409).end(); return; }
  heldResponses.set(id, response);
  response.on("close", () => { if (heldResponses.get(id) === response) heldResponses.delete(id); });
}

const staticServer = createServer(async (request, response) => {
  try {
    const requestUrl = new URL(request.url ?? "/", "http://127.0.0.1");
    if (requestUrl.pathname === "/api/auth/logout" && request.method === "POST") {
      logoutLifecycle.count++;
      logoutLifecycle.authorization = request.headers.authorization || "";
      // Firefox may replay a request whose connection was lost before
      // headers. Keep the final transport-failure fixture disconnected.
      if (disconnectLogout) { response.destroy(); return; }
      holdResponse("logout-lifecycle", response);
      return;
    }
    if (requestUrl.pathname === "/__fixture/logout/state" && request.method === "GET") {
      json(response, 200, { ...logoutLifecycle, pending: heldResponses.has("logout-lifecycle") });
      return;
    }
    const logoutRelease = /^\/__fixture\/logout\/release\/(200|401|503|disconnect)$/.exec(requestUrl.pathname);
    if (logoutRelease && request.method === "POST") {
      const held = heldResponses.get("logout-lifecycle");
      if (!held) { response.writeHead(409).end(); return; }
      heldResponses.delete("logout-lifecycle");
      if (logoutRelease[1] === "disconnect") {
        disconnectLogout = true;
        held.destroy();
      } else {
        json(held, Number(logoutRelease[1]), {});
      }
      response.writeHead(204).end();
      return;
    }
    // Dedicated synthetic endpoints for exercising the real auth hook.
    if (requestUrl.pathname === "/api/room/keys" && request.method === "GET") {
      keyLifecycle.keys++;
      holdResponse("key-lifecycle-keys", response);
      return;
    }
    if (requestUrl.pathname === "/api/room/members" && request.method === "GET") {
      json(response, 200, { members: [] });
      return;
    }
    if (requestUrl.pathname === "/api/users/me/bundle" && request.method === "PUT") {
      request.resume();
      keyLifecycle.bundles++;
      holdResponse("key-lifecycle-bundle", response);
      return;
    }
    if (requestUrl.pathname === "/__fixture/key-lifecycle/state" && request.method === "GET") {
      json(response, 200, { ...keyLifecycle, pendingKeys: heldResponses.has("key-lifecycle-keys"), pendingBundle: heldResponses.has("key-lifecycle-bundle") });
      return;
    }
    const keyRelease = /^\/__fixture\/key-lifecycle\/(keys|bundle)$/.exec(requestUrl.pathname);
    if (keyRelease && request.method === "POST") {
      const id = "key-lifecycle-" + keyRelease[1];
      const held = heldResponses.get(id);
      if (!held) { response.writeHead(409).end(); return; }
      let body = "";
      for await (const chunk of request) {
        body += chunk;
        if (body.length > 16384) { response.writeHead(413).end(); return; }
      }
      const value = JSON.parse(body);
      heldResponses.delete(id);
      json(held, 200, value);
      response.writeHead(204).end();
      return;
    }
    // Test-only loopback endpoints: hold the real HTTP response until the
    // browser has transitioned to the next session. No product API is mocked.
    const fixture = /^\/__fixture\/session\/([a-z]+)\/(hold|pending|release)$/.exec(requestUrl.pathname);
    if (fixture) {
      const [, id, action] = fixture;
      if (action === "hold" && request.method === "GET" && !heldResponses.has(id)) {
        heldResponses.set(id, response);
        response.on("close", () => { if (heldResponses.get(id) === response) heldResponses.delete(id); });
        return;
      }
      if (action === "pending" && request.method === "GET") {
        response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
        response.end(JSON.stringify({ pending: heldResponses.has(id) }));
        return;
      }
      if (action === "release" && request.method === "POST" && heldResponses.has(id)) {
        const held = heldResponses.get(id);
        heldResponses.delete(id);
        held.writeHead(401, { "content-type": "application/json", "cache-control": "no-store" });
        held.end(JSON.stringify({ error: "fixture unauthorized" }));
        response.writeHead(204).end();
        return;
      }
      response.writeHead(400).end();
      return;
    }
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
const driverPort = await reservePort();
const profileRoot = await mkdtemp(join(homedir(), "hypercord-client-flows-e2e-"));
let driver;
let sessionId;
let spawnError;
let startupLog = "";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const exited = () => driver?.exitCode !== null || driver?.signalCode !== null;
const stop = signal => {
  if (!driver?.pid) return;
  try {
    if (process.platform === "win32") driver.kill(signal);
    else process.kill(-driver.pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH") throw error;
  }
};
const request = createDriverRequest("http://127.0.0.1:" + driverPort, AbortSignal.timeout(180_000));

try {
  staticServer.listen(staticPort, "127.0.0.1");
  await once(staticServer, "listening");
  driver = spawn(gecko, [
    "--host", "127.0.0.1", "--port", String(driverPort),
    "--websocket-port", "0", "--profile-root", profileRoot, "--log", "warn",
  ], { stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
  driver.on("error", err => { spawnError = err; });
  for (const stream of [driver.stdout, driver.stderr]) {
    stream.on("data", chunk => {
      if (!sessionId) startupLog = (startupLog + chunk.toString()).slice(-2048);
    });
  }
  const startupDeadline = Date.now() + 20_000;
  let ready = false;
  while (Date.now() < startupDeadline) {
    if (spawnError || exited()) throw new Error("geckodriver failed to start");
    try {
      if ((await request("/status"))?.ready === true) { ready = true; break; }
    } catch {}
    await sleep(100);
  }
  if (!ready) throw new Error("geckodriver did not become ready");
  console.log("WebDriver ready; creating Firefox client-flow session");
  const created = await request("/session", "POST", {
    capabilities: { alwaysMatch: {
      browserName: "firefox",
      "moz:firefoxOptions": { args: ["-headless"] },
    } },
  });
  sessionId = created?.sessionId;
  if (!sessionId) throw new Error("WebDriver returned no session ID");
  console.log("Firefox client-flow session ready");
  await request(`/session/${sessionId}/timeouts`, "POST", { script: 60_000, pageLoad: 30_000, implicit: 0 });
  await request(`/session/${sessionId}/url`, "POST", { url: `http://127.0.0.1:${staticPort}/` });
  const result = await request(`/session/${sessionId}/execute/async`, "POST", {
      script: [
        "const done = arguments[arguments.length - 1];",
        "const wait = async () => {",
        "  for (let attempt = 0; attempt < 100; attempt += 1) {",
        "    if (window.runClientFlowsE2E) return await window.runClientFlowsE2E();",
        "    await new Promise((resolve) => setTimeout(resolve, 50));",
        "  }",
        "  throw new Error(`E2E harness did not load: ${JSON.stringify({ body: document.body.innerText, errors: window.__clientFlowsErrors })}`);",
        "};",
        "wait().then(done).catch((error) => done({ error: `${error?.message || error}\\n${error?.stack || ''}` }));",
      ].join("\n"),
      args: [],
  });
  if (!result || result.error || result.ok !== true) {
    throw new Error(result?.error ?? "Unexpected browser result");
  }
  await request(`/session/${sessionId}/execute/sync`, "POST", { script: "window.unmountClientFlowsFixture?.();", args: [] });
  console.log(JSON.stringify({ browser: "Firefox", ...result }));
} catch (error) {
  if (!sessionId && startupLog.trim()) console.error("Driver startup diagnostics:\n" + startupLog.trim());
  throw error;
} finally {
  try {
    if (sessionId) await request(`/session/${sessionId}`, "DELETE", undefined, false, true).catch(() => {});
    stop("SIGTERM");
    if (driver?.pid && !exited()) await Promise.race([once(driver, "exit"), sleep(3000)]);
    if (process.platform !== "win32" || !exited()) stop("SIGKILL");
    if (driver?.pid && !exited()) await Promise.race([once(driver, "exit"), sleep(3000)]);
  } finally {
    for (const response of heldResponses.values()) response.destroy();
    heldResponses.clear();
    staticServer.closeAllConnections();
    await new Promise(resolveClose => staticServer.close(() => resolveClose()));
    await rm(profileRoot, { recursive: true, force: true });
  }
}
