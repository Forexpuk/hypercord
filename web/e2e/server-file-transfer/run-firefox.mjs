import { createServer } from "node:http";
import { createReadStream } from "node:fs";
import { mkdtemp, mkdir, open, readFile, rm } from "node:fs/promises";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { dirname, extname, join, resolve, sep } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import net from "node:net";

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, "../..");
const distRoot = resolve(webRoot, ".e2e-file");
const gecko = process.env.GECKODRIVER || spawnSync("which", ["geckodriver"], { encoding: "utf8" }).stdout.trim() || "/snap/bin/geckodriver";
const maxChunkBytes = 4 * 1024 * 1024;
const uploads = new Map();
const abortedIds = new Set();
const tempRoot = await mkdtemp(join(tmpdir(), "hypercord-server-file-e2e-"));

async function reservePort() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = server.address().port;
  await new Promise((resolveClose, rejectClose) => server.close((error) => error ? rejectClose(error) : resolveClose()));
  return port;
}

function sendJson(response, status, body) {
  response.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  response.end(JSON.stringify(body));
}

async function readJsonBody(request, maxBytes = 4096) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("JSON request body exceeded the limit");
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function fetchJson(url, options = {}) {
  const response = await fetch(url, { ...options, signal: options.signal ?? AbortSignal.timeout(15_000) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${options.method ?? "GET"} ${url} failed (${response.status}): ${JSON.stringify(body)}`);
  return body;
}

async function handleApi(request, response, pathname) {
  if (request.method === "POST" && pathname === "/api/files") {
    try {
      const body = await readJsonBody(request);
      const size = Number(body.size);
      const chunkCount = Number(body.chunk_count);
      if (!Number.isSafeInteger(size) || size < 40 || size > 64 * 1024 * 1024 ||
          !Number.isSafeInteger(chunkCount) || chunkCount < 1 ||
          Math.ceil(size / maxChunkBytes) !== chunkCount) {
        sendJson(response, 400, { error: "invalid upload metadata" });
        return;
      }
      const id = randomUUID();
      const directory = join(tempRoot, id);
      await mkdir(directory, { mode: 0o700 });
      uploads.set(id, {
        id,
        directory,
        size,
        chunkCount,
        bytes: 0,
        nextIndex: 0,
        chunkSizes: [],
        status: "uploading",
      });
      sendJson(response, 201, { upload_id: id });
      return;
    } catch (error) {
      sendJson(response, 400, { error: String(error?.message ?? error) });
      return;
    }
  }

  const chunkMatch = pathname.match(/^\/api\/files\/([0-9a-f-]{36})\/chunks\/(\d+)$/i);
  if (request.method === "PUT" && chunkMatch) {
    const state = uploads.get(chunkMatch[1]);
    const index = Number(chunkMatch[2]);
    if (!state || state.status !== "uploading") {
      sendJson(response, 404, { error: "upload not found" });
      return;
    }
    if (index !== state.nextIndex || index >= state.chunkCount) {
      sendJson(response, 409, { error: "chunk order mismatch" });
      return;
    }
    const expectedSize = Math.min(maxChunkBytes, state.size - state.bytes);
    if (expectedSize <= 0) {
      sendJson(response, 409, { error: "upload already has its declared size" });
      return;
    }
    const filePath = join(state.directory, `${index}.chunk`);
    let handle;
    let received = 0;
    try {
      handle = await open(filePath, "wx", 0o600);
      for await (const chunk of request) {
        received += chunk.length;
        if (received > expectedSize) throw new Error("chunk exceeds declared size");
        let offset = 0;
        while (offset < chunk.length) {
          const result = await handle.write(chunk, offset, chunk.length - offset);
          if (result.bytesWritten <= 0) throw new Error("short disk write");
          offset += result.bytesWritten;
        }
      }
      if (received !== expectedSize) throw new Error("chunk size does not match declaration");
      await handle.sync();
      await handle.close();
      handle = undefined;
      state.bytes += received;
      state.nextIndex++;
      state.chunkSizes.push(received);
      sendJson(response, 200, { ok: true });
      return;
    } catch (error) {
      try { await handle?.close(); } catch {}
      try { await rm(filePath, { force: true }); } catch {}
      sendJson(response, 400, { error: String(error?.message ?? error) });
      return;
    }
  }

  const completeMatch = pathname.match(/^\/api\/files\/([0-9a-f-]{36})\/complete$/i);
  if (request.method === "POST" && completeMatch) {
    const state = uploads.get(completeMatch[1]);
    if (!state || state.status !== "uploading") {
      sendJson(response, 404, { error: "upload not found" });
      return;
    }
    if (state.nextIndex !== state.chunkCount || state.bytes !== state.size) {
      sendJson(response, 409, { error: "upload is incomplete" });
      return;
    }
    state.status = "complete";
    sendJson(response, 200, { blob_id: state.id });
    return;
  }

  const fileMatch = pathname.match(/^\/api\/files\/([0-9a-f-]{36})$/i);
  if (fileMatch && request.method === "DELETE") {
    const state = uploads.get(fileMatch[1]);
    if (!state || state.status !== "uploading") {
      sendJson(response, 404, { error: "upload not found" });
      return;
    }
    await rm(state.directory, { recursive: true, force: true });
    state.status = "aborted";
    abortedIds.add(state.id);
    sendJson(response, 200, { ok: true });
    return;
  }

  if (fileMatch && request.method === "GET") {
    const state = uploads.get(fileMatch[1]);
    if (!state || state.status !== "complete") {
      sendJson(response, 404, { error: "file not found" });
      return;
    }
    response.writeHead(200, {
      "content-type": "application/octet-stream",
      "content-length": String(state.size),
      "cache-control": "no-store",
    });
    const source = Readable.from((async function* () {
      for (let index = 0; index < state.chunkCount; index++) {
        const path = join(state.directory, `${index}.chunk`);
        for await (const chunk of createReadStream(path)) yield chunk;
      }
    })());
    try {
      await pipeline(source, response);
    } catch (error) {
      if (!response.destroyed) response.destroy(error);
    }
    return;
  }

  sendJson(response, 404, { error: "API route not found" });
}

const staticServer = createServer(async (request, response) => {
  const pathname = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
  if (pathname.startsWith("/api/")) {
    await handleApi(request, response, pathname);
    return;
  }
  try {
    const candidate = resolve(distRoot, `.${pathname === "/" ? "/index.html" : pathname}`);
    if (candidate !== distRoot && !candidate.startsWith(`${distRoot}${sep}`)) {
      sendJson(response, 400, { error: "invalid path" });
      return;
    }
    const body = await readFile(candidate);
    const extension = extname(candidate);
    const contentType = extension === ".js" ? "text/javascript" :
      extension === ".css" ? "text/css" :
      extension === ".html" ? "text/html" :
      extension === ".svg" ? "image/svg+xml" : "application/octet-stream";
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
            prefs: { "media.peerconnection.enabled": true },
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
    signal: AbortSignal.timeout(180_000),
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      script: [
        "const done = arguments[arguments.length - 1];",
        "(async () => {",
        "  if (!window.runServerFileTransferE2E) throw new Error('E2E harness did not load');",
        "  return await window.runServerFileTransferE2E();",
        "})().then(done).catch((error) => done({ error: String(error?.stack || error) }));",
      ].join("\n"),
      args: [],
    }),
  });
  const result = execution.value;
  if (!result || result.error) throw new Error(result?.error ?? `Unexpected browser E2E result: ${JSON.stringify(execution)}`);

  const uploadState = uploads.get(result.uploadId);
  if (!uploadState || uploadState.status !== "complete") throw new Error("server did not complete the primary upload");
  if (uploadState.bytes !== result.encryptedBytes || uploadState.chunkSizes.length !== result.chunkCount) {
    throw new Error("server-side upload byte/chunk accounting mismatch");
  }
  if (Math.max(...uploadState.chunkSizes) > maxChunkBytes) throw new Error("server accepted an oversized HTTP chunk");
  if (!abortedIds.has(result.abortUploadId)) throw new Error("incomplete upload was not aborted");

  console.log(JSON.stringify({
    browser: "Firefox",
    ...result,
    server: {
      storedBytes: uploadState.bytes,
      acceptedChunks: uploadState.chunkSizes.length,
      largestHttpChunkBytes: Math.max(...uploadState.chunkSizes),
      incompleteUploadRemoved: abortedIds.has(result.abortUploadId),
    },
  }, null, 2));
} finally {
  if (sessionId) {
    try { await fetchJson(`http://127.0.0.1:${driverPort}/session/${sessionId}`, { method: "DELETE" }); } catch {}
  }
  driver.kill("SIGTERM");
  await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  await new Promise((resolveClose) => staticServer.close(resolveClose));
  await rm(tempRoot, { recursive: true, force: true });
}
