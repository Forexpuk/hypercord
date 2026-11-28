import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { dirname, extname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import net from "node:net";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "../..");
const distRoot = resolve(webRoot, ".e2e-media");
const gecko = process.env.GECKODRIVER || spawnSync("which", ["geckodriver"], { encoding: "utf8" }).stdout.trim() || "/snap/bin/geckodriver";

async function reservePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
  return port;
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(15_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${options.method ?? "GET"} ${url} failed (${response.status}): ${JSON.stringify(body)}`);
  return body;
}

const staticServer = createServer(async (request, response) => {
  try {
    const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const candidate = resolve(distRoot, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (candidate !== distRoot && !candidate.startsWith(`${distRoot}${sep}`)) {
      sendJson(response, 400, { error: "invalid path" });
      return;
    }
    const body = await readFile(candidate);
    const contentType = extname(candidate) === ".js" ? "text/javascript" : extname(candidate) === ".css" ? "text/css" : "text/html";
    response.writeHead(200, { "content-type": `${contentType}; charset=utf-8`, "cache-control": "no-store" });
    response.end(body);
  } catch {
    sendJson(response, 404, { error: "not found" });
  }
});

const staticPort = await reservePort();
staticServer.listen(staticPort, "127.0.0.1");
await once(staticServer, "listening");

const driverPort = await reservePort();
const driver = spawn(gecko, ["--host", "127.0.0.1", "--port", String(driverPort)], { stdio: "ignore" });
let sessionId;
try {
  const driverUrl = `http://127.0.0.1:${driverPort}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (driver.exitCode !== null) throw new Error(`geckodriver exited with ${driver.exitCode}`);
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
          "moz:firefoxOptions": {
            args: ["-headless"],
            prefs: {
              "media.navigator.permission.disabled": true,
              "media.navigator.streams.fake": true,
              "media.peerconnection.enabled": true,
            },
          },
        },
      },
    }),
  });
  sessionId = created.value?.sessionId ?? created.sessionId;
  if (!sessionId) throw new Error(`WebDriver did not return a session id: ${JSON.stringify(created)}`);

  await fetchJson(`${driverUrl}/session/${sessionId}/timeouts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ script: 180_000, pageLoad: 30_000, implicit: 0 }),
  });
  await fetchJson(`${driverUrl}/session/${sessionId}/url`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ url: `http://127.0.0.1:${staticPort}/` }),
  });
  const execution = await fetchJson(`${driverUrl}/session/${sessionId}/execute/async`, {
    signal: AbortSignal.timeout(60_000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      script: [
        "const done = arguments[arguments.length - 1];",
        "(async () => {",
        "  if (!window.runMediaQualityE2E) throw new Error('E2E harness did not load');",
        "  return await window.runMediaQualityE2E();",
        "})().then(done).catch((error) => done({ error: String(error?.name ?? 'Error') + ': ' + String(error?.message ?? error) + '\\n' + String(error?.stack ?? '') }));",
      ].join("\n"),
      args: [],
    }),
  });
  const result = execution.value;
  if (!result || result.error) throw new Error(result?.error ?? `Unexpected browser E2E result: ${JSON.stringify(execution)}`);
  console.log(JSON.stringify({ browser: "Firefox", ...result }, null, 2));
} finally {
  if (sessionId) {
    try {
      await fetchJson(`http://127.0.0.1:${driverPort}/session/${sessionId}`, { method: "DELETE" });
    } catch {}
  }
  driver.kill("SIGTERM");
  await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  await new Promise((resolveClose) => staticServer.close(resolveClose));
}
