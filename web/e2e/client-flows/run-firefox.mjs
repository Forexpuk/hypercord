import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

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

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(15_000),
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
};
const heldResponses = new Map();
const keyLifecycle = { keys: 0, bundles: 0 };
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
staticServer.listen(staticPort, "127.0.0.1");
await once(staticServer, "listening");
const driverPort = await reservePort();
const driver = spawn(gecko, ["--host", "127.0.0.1", "--port", String(driverPort)], {
  stdio: "ignore",
});
const driverUrl = `http://127.0.0.1:${driverPort}`;
let sessionId;

try {
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (driver.exitCode !== null) {
      throw new Error(`geckodriver exited with ${driver.exitCode}`);
    }
    try {
      await fetchJson(`${driverUrl}/status`);
      ready = true;
      break;
    } catch {
      await new Promise((resolveWait) => setTimeout(resolveWait, 100));
    }
  }
  if (!ready) throw new Error("geckodriver did not become ready");

  const created = await fetchJson(`${driverUrl}/session`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      capabilities: {
        alwaysMatch: {
          browserName: "firefox",
          "moz:firefoxOptions": { args: ["-headless"] },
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

  const execution = await fetchJson(`${driverUrl}/session/${sessionId}/execute/async`, {
    signal: AbortSignal.timeout(90_000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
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
    }),
  });
  const result = execution.value;
  if (!result || result.error || result.ok !== true) {
    throw new Error(result?.error ?? `Unexpected browser result: ${JSON.stringify(execution)}`);
  }

  await fetchJson(`${driverUrl}/session/${sessionId}/execute/sync`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ script: "window.unmountClientFlowsFixture?.();", args: [] }),
  });

  console.log(JSON.stringify({ browser: "Firefox", ...result }));
} finally {
  if (sessionId) {
    await fetchJson(`${driverUrl}/session/${sessionId}`, { method: "DELETE" }).catch(() => {});
  }
  driver.kill("SIGTERM");
  for (const response of heldResponses.values()) response.destroy();
  heldResponses.clear();
  await new Promise((resolveClose) => staticServer.close(() => resolveClose()));
}
