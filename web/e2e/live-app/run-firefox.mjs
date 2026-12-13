import assert from "node:assert/strict";
import { createHmac, createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import net from "node:net";
import { mkdtemp, rm, readdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createDriverRequest } from "./webdriver-request.mjs";

const upstream = new URL(process.env.HC_TEST_URL);
assert.equal(upstream.protocol, "http:");
assert.equal(upstream.hostname, "127.0.0.1");
const setupToken = process.env.HC_TEST_SETUP_TOKEN;
assert.ok(setupToken, "test setup token required");
// Four additional reload logins each need a fresh 30-second TOTP step.
// Keep the original four-minute run budget plus those four steps; the Go
// subprocess deadline leaves another minute for browser/driver cleanup.
const runSignal = AbortSignal.timeout(360_000);
const testProxyKey = randomBytes(32).toString("hex");
const browserSessions = new Map();
function readCookie(header, name) {
  for (const part of String(header || "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return "";
}
const proxyServer = createServer((req, res) => {
  const requestURL = new URL(req.url || "/", upstream);
  if (requestURL.pathname === "/__hc_test/session") {
    if (req.headers["x-hc-test-key"] !== testProxyKey) {
      res.writeHead(403, { "cache-control": "no-store" });
      res.end();
      return;
    }
    const browserId = requestURL.searchParams.get("browser_id") || "";
    const session = browserSessions.get(browserId);
    if (!session) {
      res.writeHead(404, { "cache-control": "no-store" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
    res.end(JSON.stringify(session));
    return;
  }

  const requestBrowserId = readCookie(req.headers.cookie, "hc_e2e_browser");
  const bundleRecoveryPendingAtRequest = Boolean(
    requestBrowserId && browserSessions.get(requestBrowserId)?.bundleRecoveryPending === true,
  );
  const chunks = [];
  req.on("data", chunk => chunks.push(chunk));
  req.on("end", () => {
    const body = Buffer.concat(chunks);
    const headers = { ...req.headers };
    for (const name of ["host", "connection", "keep-alive", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade", "content-length"]) {
      delete headers[name];
    }
    headers.host = upstream.host;
    if (headers.origin) headers.origin = upstream.origin;
    if (headers.referer) headers.referer = new URL(requestURL.pathname + requestURL.search, upstream).href;
    if (headers.cookie) {
      headers.cookie = headers.cookie.split(";").map(value => value.trim()).filter(value => !value.startsWith("hc_e2e_browser=")).join("; ");
      if (!headers.cookie) delete headers.cookie;
    }
    if (body.length) headers["content-length"] = String(body.length);

    const upstreamRequest = httpRequest({
      hostname: upstream.hostname,
      port: Number(upstream.port || 80),
      method: req.method,
      path: requestURL.pathname + requestURL.search,
      headers,
    }, upstreamResponse => {
      const captureSession = req.method === "POST" &&
        ["/api/auth/verify-totp", "/api/auth/login-totp"].includes(requestURL.pathname);
      const captureBundleRead = req.method === "GET" && requestURL.pathname === "/api/users/me/bundle";
      const captureBundleWrite = req.method === "PUT" && requestURL.pathname === "/api/users/me/bundle";
      const capturePQCWrite = req.method === "PUT" && requestURL.pathname === "/api/users/me/pqc-key";
      if (!captureSession && !captureBundleRead && !captureBundleWrite && !capturePQCWrite) {
        res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
        upstreamResponse.pipe(res);
        return;
      }
      const responseChunks = [];
      upstreamResponse.on("data", chunk => responseChunks.push(chunk));
      upstreamResponse.on("end", () => {
        const responseBody = Buffer.concat(responseChunks);
        if ((upstreamResponse.statusCode || 500) >= 200 && (upstreamResponse.statusCode || 500) < 300) {
          try {
            const payload = JSON.parse(responseBody.toString("utf8"));
            const browserId = readCookie(req.headers.cookie, "hc_e2e_browser");
            if (browserId && captureSession && typeof payload.session_token === "string" && typeof payload.user_id === "string") {
              browserSessions.set(browserId, {
                token: payload.session_token,
                userId: payload.user_id,
                username: String(payload.username || ""),
                deviceId: String(payload.device_id || ""),
                bundleWriteCount: 0,
                bundleResponseDropped: false,
                bundleRecoveryPending: false,
                bundleRecoveryRevision: 0,
                bundleRecoveryReadDropped: false,
                bundleRecoveryCount: 0,
                pqcResponseDropped: false,
              });
            } else if (browserId && captureBundleRead && bundleRecoveryPendingAtRequest && Number.isSafeInteger(Number(payload.bundle_revision))) {
              const current = browserSessions.get(browserId);
              if (current?.bundleRecoveryPending === true && current.bundleRecoveryReadDropped !== true) {
                browserSessions.set(browserId, { ...current, bundleRecoveryReadDropped: true });
                // The write committed, its response was lost, and now the first
                // authenticated reconciliation snapshot is also lost. The live
                // client must retry room-key synchronization and install the
                // already-committed revision without waiting for another event.
                res.destroy();
                return;
              }
              if (current?.bundleRecoveryPending === true && Number(payload.bundle_revision) >= Number(current.bundleRecoveryRevision || 0)) {
                browserSessions.set(browserId, {
                  ...current,
                  bundleRecoveryPending: false,
                  bundleRecoveryCount: Number(current.bundleRecoveryCount || 0) + 1,
                });
              }
            } else if (browserId && (captureBundleWrite || capturePQCWrite) && Number.isSafeInteger(Number(payload.bundle_revision))) {
              const current = browserSessions.get(browserId);
              if (current) {
                const dropBundleResponse = captureBundleWrite && current.bundleResponseDropped !== true;
                const dropPQCResponse = capturePQCWrite && current.pqcResponseDropped !== true;
                browserSessions.set(browserId, {
                  ...current,
                  bundleWriteCount: Number(current.bundleWriteCount || 0) + (captureBundleWrite ? 1 : 0),
                  bundleRevision: Number(payload.bundle_revision),
                  bundleResponseDropped: current.bundleResponseDropped === true || dropBundleResponse,
                  bundleRecoveryPending: current.bundleRecoveryPending === true || dropBundleResponse,
                  bundleRecoveryRevision: dropBundleResponse ? Number(payload.bundle_revision) : Number(current.bundleRecoveryRevision || 0),
                  pqcResponseDropped: current.pqcResponseDropped === true || dropPQCResponse,
                });
                if (dropBundleResponse || dropPQCResponse) {
                  // The upstream database commit succeeded, but the browser never
                  // receives the response. Bundle writes must recover through the
                  // authenticated snapshot; PQC enrollment must verify status and
                  // reconcile the latest encrypted bundle.
                  res.destroy();
                  return;
                }
              }
            }
          } catch {
            // Authentication/bundle response parsing is test instrumentation only.
          }
        }
        res.writeHead(upstreamResponse.statusCode || 502, upstreamResponse.headers);
        res.end(responseBody);
      });
    });
    upstreamRequest.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain", "cache-control": "no-store" });
      res.end("upstream proxy error");
    });
    upstreamRequest.end(body);
  });
});
proxyServer.on("upgrade", (req, socket, head) => {
  const target = net.connect({ host: upstream.hostname, port: Number(upstream.port || 80) }, () => {
    const headers = { ...req.headers, host: upstream.host };
    if (headers.origin) headers.origin = upstream.origin;
    const lines = Object.entries(headers).map(([name, value]) => `${name}: ${Array.isArray(value) ? value.join(", ") : value}`).join("\r\n");
    target.write(`${req.method} ${req.url} HTTP/${req.httpVersion}\r\n${lines}\r\n\r\n`);
    if (head.length) target.write(head);
    target.pipe(socket);
    socket.pipe(target);
  });
  target.on("error", error => socket.destroy(error));
  socket.on("error", () => target.destroy());
  socket.on("close", () => target.destroy());
  target.on("close", () => socket.destroy());
});
proxyServer.listen(0, "127.0.0.1");
await once(proxyServer, "listening");
const proxyAddress = proxyServer.address();
assert.ok(proxyAddress && typeof proxyAddress !== "string");
const base = new URL(`http://127.0.0.1:${proxyAddress.port}/`);
async function closeProxy() {
  await new Promise(resolve => proxyServer.close(resolve));
}
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function wait(name, fn, timeout = 20000) {
  const end = Date.now() + timeout;
  do {
    const value = await fn();
    if (value) return value;
    await sleep(100);
  } while (Date.now() < end);
  throw new Error("Timed out: " + name);
}
const browsers=[];
async function createBrowser() {
  const listener=net.createServer();
  listener.listen(0,"127.0.0.1");
  await once(listener,"listening");
  const port=listener.address().port;
  await new Promise((resolve,reject)=>listener.close(e=>e?reject(e):resolve()));
  // Each account has an independent browser process and persistent profile.
  const profileRoot=await mkdtemp(join(homedir(),"hypercord-browser-e2e-"));
  const driver=spawn(process.env.GECKODRIVER||"geckodriver",[
    "--host","127.0.0.1","--port",String(port),"--websocket-port","0",
    "--profile-root",profileRoot,"--log","warn",
  ],{stdio:["ignore","pipe","pipe"],detached:process.platform!=="win32"});
  const request=createDriverRequest("http://127.0.0.1:"+port,runSignal);
  const browser={profileRoot,driver,request,session:null,browserId:randomBytes(16).toString("hex")};
  browsers.push(browser);
  let spawnError, startupLog="";
  driver.on("error",err=>{spawnError=err;});
  for(const stream of [driver.stdout,driver.stderr]) stream.on("data",chunk=>{
    if(!browser.session) startupLog=(startupLog+chunk.toString()).slice(-2048);
  });
  try {
    await wait("WebDriver startup",async()=>{
      if(spawnError||driver.exitCode!==null||driver.signalCode!==null) throw new Error("geckodriver failed to start");
      try{return (await request("/status"))?.ready===true;}catch{return false;}
    });
    const result=await request("/session","POST",{capabilities:{alwaysMatch:{browserName:"firefox","moz:firefoxOptions":{args:["-headless"]}}}});
    browser.session=result.sessionId;
    assert.ok(browser.session,"missing browser session");
    const cmd=(path,method,data)=>request("/session/"+browser.session+path,method,data);
    await cmd("/timeouts","POST",{script:10000,pageLoad:30000,implicit:0});
    await cmd("/window/rect","POST",{width:1440,height:1000});
    await cmd("/url","POST",{url:base.href});
    await cmd("/execute/sync","POST",{script:"document.cookie = 'hc_e2e_browser=' + arguments[0] + '; Path=/; SameSite=Strict'; return true;",args:[browser.browserId]});
    return browser;
  } catch(error) {
    if(!browser.session&&startupLog.trim()) console.error("Driver startup diagnostics:\n"+startupLog.trim());
    throw error;
  }
}
async function closeBrowser({driver,request,session,profileRoot}) {
  const exited=()=>driver.exitCode!==null||driver.signalCode!==null;
  const stop=signal=>{
    if(!driver.pid) return;
    try {
      if(process.platform==="win32") driver.kill(signal);
      else process.kill(-driver.pid,signal);
    } catch(error) {if(error.code!=="ESRCH") throw error;}
  };
  try {
    if(session) await request("/session/"+session,"DELETE",undefined,false,true).catch(()=>{});
    stop("SIGTERM");
    if(!exited()&&driver.pid) await Promise.race([once(driver,"exit"),sleep(3000)]);
    if(process.platform!=="win32"||!exited()) stop("SIGKILL");
    if(!exited()&&driver.pid) await Promise.race([once(driver,"exit"),sleep(3000)]);
  } finally {await rm(profileRoot,{recursive:true,force:true});}
}
let activeBrowser;
const command=(path,method,data,missing)=>activeBrowser.request("/session/"+activeBrowser.session+path,method,data,missing);
async function find(selector) {
  return wait("element " + selector, async () => {
    const element = await command("/element", "POST", {using:"css selector",value:selector}, true);
    return element?.["element-6066-11e4-a52e-4f735466cecf"];
  });
}
async function click(selector) {
  await evaluate("const element=document.querySelector(arguments[0]);element?.scrollIntoView({block:'center',inline:'center'});return Boolean(element)",[selector]);
  await command("/element/" + await find(selector) + "/click", "POST", {});
}
async function type(selector, value) { await command("/element/" + await find(selector) + "/value", "POST", {text:value}); }
async function evaluate(script, args = []) { return command("/execute/sync", "POST", {script,args}); }
async function clickText(label) {
  const id = await wait("button " + label, async () => {
    const element = await command("/element", "POST", {using:"xpath",value:"//button[normalize-space(.)='"+label+"']"},true);
    return element?.["element-6066-11e4-a52e-4f735466cecf"];
  });
  await command("/element/" + id + "/click", "POST", {});
}
function totp(secret, offset = 0) {
  let bits=0, value=0; const bytes=[];
  for(const char of secret.toUpperCase().replace(/=+$/,"")) {
    const n="ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(char);
    assert.ok(n>=0,"invalid synthetic TOTP secret");
    value=(value<<5)|n; bits+=5;
    if(bits>=8){bytes.push((value >>> (bits-8)) & 255);bits-=8;}
  }
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000) + offset));
  const digest=createHmac("sha1",Buffer.from(bytes)).update(counter).digest();
  return String((digest.readUInt32BE(digest.at(-1)&15)&0x7fffffff)%1000000).padStart(6,"0");
}
const codeSelector = 'input[autocomplete="one-time-code"]';
const usedTotpCodes = new Map();
async function freshTotp(secret) {
  const previous = usedTotpCodes.get(secret);
  const deadline = Date.now() + 35_000;
  while (Date.now() < deadline) {
    const code = totp(secret);
    if (code !== previous) {
      usedTotpCodes.set(secret, code);
      return code;
    }
    await sleep(200);
  }
  throw new Error("Timed out waiting for a fresh TOTP step");
}
const api = (path, token) => fetch(new URL(path,base),{headers:token?{authorization:"Bearer "+token}:{},signal:AbortSignal.timeout(5000)});
async function sessionFor(browser) {
  const response = await fetch(new URL(`/__hc_test/session?browser_id=${encodeURIComponent(browser.browserId)}`, base), {
    headers: { "x-hc-test-key": testProxyKey }, signal: AbortSignal.timeout(5000),
  });
  if (response.status === 404) return null;
  assert.equal(response.status, 200, "test proxy session lookup failed");
  return response.json();
}
async function loginWithPassword(browser, username, password, secret) {
  activeBrowser = browser;
  await find(".hc-auth-card");
  await type('input[autocomplete="username"]', username);
  await type('input[autocomplete="current-password"]', password);
  await type(codeSelector, await freshTotp(secret));
  await click(".hc-auth-primary");
  await wait("authenticated workspace ready", () => evaluate("const element=document.querySelector('[aria-label=\"My profile\"]');if(!element)return false;const rect=element.getBoundingClientRect();const style=getComputedStyle(element);return rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility!=='hidden'"));
  return wait("authenticated browser session", async () => (await sessionFor(browser))?.token || null);
}
const checks=[];
const widgetId="community.tamagotchi";
const widgetLabel="Тамагочи";
const widgetCard='[data-catalog-plugin="'+widgetId+'"]';
const widgetButton='.rail-footer [data-managed-widget="'+widgetId+'"]';
const installer='[data-testid="signed-widget-installer"]';
const activation='[data-testid="signed-widget-activation"]';
const webOut=fileURLToPath(new URL("../../out/",import.meta.url));
async function buildSnapshot(dir=webOut,prefix="") {
  const files=[];
  for(const entry of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))){
    const path=join(dir,entry.name), relative=prefix+entry.name;
    if(entry.isDirectory()) files.push(...await buildSnapshot(path,relative+"/"));
    else {
      assert.ok(entry.isFile(),"unexpected non-file in static export");
      const bytes=await readFile(path);
      files.push([relative,bytes.length,createHash("sha256").update(bytes).digest("hex")]);
    }
  }
  return files;
}
async function liveSignedWidgetFlow(username, encryptionPassword, totpSecret){
  const before=await buildSnapshot();
  assert.ok(before.some(([name])=>name==="index.html"),"static export not found");
  // The actual web export is already built and served. Build and sign a
  // separate package now, outside the served tree, with a fresh test key.
  const builder=process.env.HC_TEST_WIDGET_PACKAGE_MODULE ||
    fileURLToPath(new URL("../../../plugins/packages/tamagotchi/package.mjs",import.meta.url));
  const {buildSignedTamagotchiPackage}=await import(pathToFileURL(builder).href);
  const {publicKey,privateKey}=generateKeyPairSync("ed25519");
  const pin=Buffer.from(publicKey.export({format:"jwk"}).x,"base64url").toString("hex");
  const raw=buildSignedTamagotchiPackage(privateKey);
  const pkg=join(activeBrowser.profileRoot,"signed-widget.json");
  await writeFile(pkg,raw,{mode:0o600});
  const review=installer+' [data-testid="signed-widget-review"]';
  const activationReview=activation+' [data-testid="signed-widget-activation-review"]';
  const state=async()=>{
    const session=await sessionFor(activeBrowser);
    if(!session) return null;
    return evaluate("return JSON.parse(localStorage.getItem('hc_local_client_plugins_v1:'+arguments[0])||'[]').find(m=>m.module_id===arguments[1])||null",[session.userId,widgetId]);
  };
  const openCatalog=async()=>{
    if(await evaluate("return document.querySelector('#plugins-dialog')?.open===true")) return;
    try {
      await wait("catalog control visible",()=>evaluate("const e=document.querySelector('[aria-label=\"Plugins and modules\"]');if(!e)return false;const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&!e.disabled"));
      await click('[aria-label="Plugins and modules"]');
    } catch (error) {
      const details=await evaluate("const e=document.querySelector('[aria-label=\"Plugins and modules\"]');const r=e?.getBoundingClientRect();const top=r?document.elementFromPoint(r.left+r.width/2,r.top+r.height/2):null;return {exists:!!e,rect:r?[r.x,r.y,r.width,r.height]:null,disabled:!!e?.disabled,display:e?getComputedStyle(e).display:null,visibility:e?getComputedStyle(e).visibility:null,top:top?.outerHTML?.slice(0,240)||null,auth:!!document.querySelector('.hc-auth-card')}");
      console.error("Catalog control diagnostics:", JSON.stringify(details));
      throw error;
    }
    await wait("catalog open",()=>evaluate("return document.querySelector('#plugins-dialog')?.open===true"));
  };
  const closeCatalog=async()=>{
    await click('#plugins-dialog [aria-label="Close plugins"]');
    await wait("catalog closed",()=>evaluate("return document.querySelector('#plugins-dialog')?.open===false"));
  };
  const activate=async()=>{
    await click(widgetCard+' [aria-label="Launch '+widgetLabel+'"]');
    await type(activation+' input:not([type="checkbox"])',pin);
    await clickText("Verify key and permissions");
    await find(activationReview);
    const activationButton=activation+' button.primary';
    assert.equal(await evaluate("return document.querySelector(arguments[0])?.disabled",[activationButton]),true,
      "activation must remain disabled until required display consent is explicit");
    // ModuleState.enabled is not signed-widget activation; the managed Shell projection is the security boundary.
    assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false,"widget must remain hidden before activation consent");
    await click(activationReview+' input[type="checkbox"]:nth-of-type(1)');
    assert.equal(await evaluate("return document.querySelector(arguments[0])?.disabled",[activationButton]),false,
      "required display consent enables activation");
    assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false,"consent acknowledgement alone must not activate the widget");
    // Opening the optional action remains an independent, optional permission.
    await click(activationReview+' label.choice:nth-of-type(2) input');
    assert.equal(await evaluate("return document.querySelector(arguments[0])?.disabled",[activationButton]),false,
      "optional action permission does not change the required-consent gate");
    assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false,
      "optional action permission alone must not activate the widget");
    await clickText("Run for 5 minutes");
    await wait("approved widget in actual Shell",()=>evaluate("return Boolean(document.querySelector(arguments[0]+' svg'))",[widgetButton]));
  };
  // No compiled pet or externally installed widget before explicit install.
  const monitor='.rail-footer [data-testid="legacy-monitor-button"]';
  const monitorModal='[data-testid="server-monitor-modal"]';
  const openMonitor=async()=>{
    const rect=await evaluate("const b=document.querySelector(arguments[0])?.getBoundingClientRect();return b?[b.width,b.height]:null",[monitor]);
    assert.deepEqual(rect,[36,36],"monitoring control geometry");
    assert.equal(await evaluate("return document.querySelector(arguments[0])?.dataset.monitorOwner",[monitor]),
      process.env.HC_TEST_MONITOR_ID||"builtin.tamagotchi","actual discovered monitor owner");
    await click(monitor);
    await find(monitorModal+' [data-testid="monitor-ram-usage"]');
    await click(monitorModal+' button[aria-label="Close monitoring"]');
    await wait("monitor closed",()=>evaluate("return !document.querySelector(arguments[0])",[monitorModal]));
  };
  assert.equal(await evaluate("return Boolean(document.querySelector('[data-testid=tamagotchi-pet]'))"),false);
  assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false);
  // Inspect production export, not just an inactive DOM branch.
  for(const [name] of before.filter(([name])=>name.endsWith(".js"))){
    const text=await readFile(join(webOut,name),"utf8");
    assert.ok(!text.includes("tamagotchi-pet")&&!text.includes("M10 13 C10 5.5, 30 5.5, 30 13 Z"),
      "compiled legacy pet drawing present in "+name);
  }
  await openMonitor();
  // Simulate an existing old-client preference before a real reload. The
  // current client must honor the same persisted value for either identity.
  const prefKey="hc_client_disabled_modules_v1";
  const rawPref=JSON.stringify(["builtin.tamagotchi","community.unrelated-disabled"]);
  await evaluate("localStorage.setItem(arguments[0],arguments[1]);return true",[prefKey,rawPref]);
  await command("/refresh","POST",{});
  await find(".hc-auth-card");
  await loginWithPassword(activeBrowser, username, encryptionPassword, totpSecret);
  await find('[aria-label="Plugins and modules"]');
  await click('[aria-label="Plugins and modules"]');
  await find('[data-catalog-plugin="builtin.kanban"]');
  const hiddenMonitorCards='[data-catalog-plugin="builtin.tamagotchi"],[data-catalog-plugin="builtin.server-monitor"]';
  assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[hiddenMonitorCards]),false,"disabled monitor catalog entry leaked");
  assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[monitor]),false,"old monitor disable preference ignored");
  assert.equal(await evaluate("return localStorage.getItem(arguments[0])",[prefKey]),rawPref,"read-only preference modified");
  await evaluate("localStorage.removeItem(arguments[0]);return true",[prefKey]);
  await closeCatalog();
  checks.push("compiled pet absent; existing monitor accessible before installation");
  checks.push("actual discovered monitor owner honors legacy disable preference after reload and re-authentication");
  const install=async()=>{
    await clickText("Install signed package");
    await type(installer+' input[type="file"]',pkg);
    await type(installer+' input:not([type="file"]):not([type="checkbox"])',pin);
    await clickText("Verify signature");
    await find(review);
    assert.equal(await evaluate("return document.querySelector(arguments[0])?.textContent.includes(arguments[1])",[review,widgetId]),true);
    assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false);
    assert.equal(await state(),null);
    await click(review+' input[type="checkbox"]');
    await clickText("Install disabled");
    await wait("signed row persisted disabled",async()=>{
    const row=await state();
    return row?.widget_package?.envelope===raw && row.enabled===false;
    });
    await find(widgetCard);
    assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false);
  };
  await openCatalog();
  assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[hiddenMonitorCards]),false,"active monitor catalog entry leaked");
  await install();
  const firstGeneration=(await state()).widget_package.generation;
  await activate();
  await closeCatalog();
  await click(widgetButton);
  await wait("bound information dialog",()=>evaluate("return document.querySelector('#signed-widget-details')?.open && document.querySelector('#signed-widget-details')?.textContent.includes(arguments[0])",[widgetId]));
  assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[monitorModal]),false,
    "signed own-module action opened the legacy monitor");
  await click('#signed-widget-details [aria-label="Close details"]');
  checks.push("built app installs and activates independently signed widget");
  await openCatalog();
  await click(widgetCard+' [aria-label="Revoke permissions for '+widgetLabel+'"]');
  await wait("revoked widget absent",()=>evaluate("return !document.querySelector(arguments[0])",[widgetButton]));
  await activate();
  await closeCatalog();
  await command("/refresh","POST",{});
  await find(".hc-auth-card");
  await loginWithPassword(activeBrowser, username, encryptionPassword, totpSecret);
  await wait("signed installation restored",async()=>Boolean((await state())?.widget_package?.envelope===raw));
  assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false,"reload restored volatile widget approval");
  await openCatalog();
  await find(widgetCard);
  await activate();
  await closeCatalog();
  checks.push("built app preserves signed installation but requires fresh approval after reload");
  // Removal must not remove the independently owned legacy monitor.
  await openCatalog();
  await click(widgetCard+' [aria-label="Remove '+widgetLabel+'"]');
  await wait("signed package removed",async()=>!(await state())&&await evaluate("return !document.querySelector(arguments[0])",[widgetButton]));
  await closeCatalog();
  await openCatalog();
  await install();
  assert.notEqual((await state()).widget_package.generation,firstGeneration,"reinstall reused generation");
  await activate();
  await closeCatalog();
  checks.push("signed pet removal and reinstall preserve separate monitor and require fresh approval");
  checks.push("trusted host navigation remains outside catalog while signed packages remain installable");
  const after=await buildSnapshot();
  assert.deepEqual(after,before,"static web export changed during independent package install");
  checks.push("all "+before.length+" static export files unchanged by signed package installation");
}
try {
  const encryptionPassword = "browser-e2e-encryption-password";
  const primary=await createBrowser();
  activeBrowser=primary;
  console.log("Primary Firefox session ready");
  assert.deepEqual(await evaluate("return {lang:document.documentElement.lang,dir:document.documentElement.dir}"),{lang:"en",dir:"ltr"},"expected English zero-pack HTML root attributes");
  assert.equal((await api("/api/users/me/permissions")).status,401,"unauthenticated request must fail");
  checks.push("unauthenticated API denied");
  await clickText("Setup");
  await type('input[placeholder="Initial setup secret token"]',setupToken);
  await type('input[autocomplete="username"]',"browser-e2e");
  await type('input[autocomplete="new-password"]',encryptionPassword);
  await type('label.hc-auth-field:nth-of-type(4) input',encryptionPassword);
  await click(".hc-auth-primary");
  const secret=await wait("TOTP enrollment",()=>evaluate("return document.querySelector('.hc-auth-body code')?.textContent?.trim() || null"));
  const nearbyCodes = new Set([-2,-1,0,1,2].map(offset=>totp(secret,offset)));
  let invalidCode = 0;
  while(nearbyCodes.has(String(invalidCode).padStart(6,"0"))) invalidCode++;
  await type(codeSelector,String(invalidCode).padStart(6,"0"));
  await click(".hc-auth-primary");
  await wait("invalid TOTP rejected",()=>evaluate("return Boolean(document.querySelector('.hc-auth-error[role=alert]')?.textContent?.trim())"));
  assert.equal(await sessionFor(primary),null,"invalid TOTP created session");
  checks.push("invalid TOTP denied without session");
  await command("/element/" + await find(codeSelector) + "/clear","POST",{});
  await type(codeSelector,await freshTotp(secret));
  await click(".hc-auth-primary");
  await find('[aria-label="My profile"]');
  let token=await wait("authenticated session",async()=>(await sessionFor(primary))?.token||null);
  assert.equal((await api("/api/users/me/permissions",token)).status,200,"authenticated API denied");
  assert.equal(await evaluate("return localStorage.getItem('hc_web_session')===null && sessionStorage.getItem('hc_web_session')===null"),true,"browser persisted a bearer session token");
  checks.push("real setup and TOTP login with memory-only bearer session");
  const text="browser-e2e-message";
  await find("#draft");
  await type("#draft",text);
  await click('button[aria-label="Send"]');
  await wait("message in history",()=>evaluate("return document.querySelector('#messages')?.innerText.includes(arguments[0]) || false",[text]));
  async function storedEncryptedMessages(count) {
    const res=await api("/api/messages?channel_id=general",token);
    assert.equal(res.status,200,"history API failed");
    const {messages}=await res.json();
    if (messages.length!==count) return false;
    assert.ok(!JSON.stringify(messages).includes(text),"history exposes synthetic plaintext");
    for (const message of messages) {
      assert.equal(typeof message.ciphertext,"string","missing ciphertext");
      assert.ok(message.ciphertext.length>0,"empty ciphertext");
      assert.equal(typeof message.nonce,"string","missing nonce");
      const nonce=Buffer.from(message.nonce,"base64url");
      // The current normal Web writer is legacy XChaCha20-Poly1305.
      // Change this expectation only with an explicitly reviewed profile migration.
      assert.equal(nonce.length,24,"unexpected active Web message nonce format");
      assert.equal(nonce.toString("base64url"),message.nonce,"noncanonical nonce encoding");
      assert.ok(Number.isSafeInteger(message.key_epoch) && message.key_epoch>0,"invalid key epoch");
    }
    return messages;
  }
  await wait("server persisted ciphertext",()=>storedEncryptedMessages(1));
  checks.push("message sent and stored as ciphertext");
  checks.push("active Web writer uses legacy 24-byte nonce profile");
  // Send the same public synthetic content as a second logical message.
  await type("#draft",text);
  await click('button[aria-label="Send"]');
  const messages=await wait("second encrypted message persisted",()=>storedEncryptedMessages(2));
  assert.notEqual(messages[0].message_id,messages[1].message_id,"duplicate message identity");
  assert.equal(messages[0].key_epoch,messages[1].key_epoch,"unexpected epoch change in stable room");
  assert.notEqual(messages[0].nonce,messages[1].nonce,"distinct sends reused a nonce");
  assert.notEqual(messages[0].ciphertext,messages[1].ciphertext,"distinct sends reused ciphertext");
  checks.push("distinct same-content sends use distinct wire envelopes");
  await wait("both encrypted messages remain visible",()=>evaluate("return (document.querySelector('#messages')?.innerText || '').split(arguments[0]).length === 3",[text]));
  checks.push("both encrypted messages remain available in the active session");
  // The merged upstream regression requires both independent sends to survive
  // a real page reload. Memory-only sessions now require explicit re-login.
  await command("/refresh","POST",{});
  await find(".hc-auth-card");
  await loginWithPassword(primary,"browser-e2e",encryptionPassword,secret);
  token=(await sessionFor(primary)).token;
  await wait("both decrypted messages after reload",()=>evaluate("return (document.querySelector('#messages')?.innerText || '').split(arguments[0]).length === 3",[text]));
  checks.push("reload and re-authentication restore both encrypted messages");
  await liveSignedWidgetFlow("browser-e2e",encryptionPassword,secret);
  token=(await sessionFor(primary)).token;

  const initialAccountRecordResponse=await api("/api/users/me/key-record",token);
  assert.equal(initialAccountRecordResponse.status,200,"initial signed account key record unavailable");
  const initialAccountRecord=await initialAccountRecordResponse.json();
  assert.equal(initialAccountRecord.key_generation,1,"new account did not start at key-record generation 1");
  activeBrowser=primary;
  await click('[data-testid="workspace-profile-btn"]');
  await click('[data-testid="profile-open-security-btn"]');
  await wait("security panel ready",()=>evaluate("return Boolean(document.querySelector('[data-testid=\"security-v2-panel\"]'))"));
  assert.equal(await evaluate("return typeof navigator.locks?.request==='function'"),true,"browser lacks the cross-tab lock required for safe TOFU pinning");
  await click('[data-testid="register-pqc-key-btn"]');
  await wait("signed generation-2 ML-KEM registration",async()=>{
    const response=await api("/api/users/me/pqc-key",token);
    if(!response.ok) return false;
    const status=await response.json();
    return status.registered===true && status.key_generation===2 && typeof status.key_record_signature==="string" && status.key_record_signature.length>0;
  });
  assert.equal((await sessionFor(primary))?.pqcResponseDropped, true, "test proxy did not drop the committed PQC registration response");
  const pqcStatusResponse=await api("/api/users/me/pqc-key",token);
  assert.equal(pqcStatusResponse.status,200);
  const pqcStatus=await pqcStatusResponse.json();
  const generation2RecordResponse=await api("/api/users/me/key-record",token);
  assert.equal(generation2RecordResponse.status,200);
  const generation2Record=await generation2RecordResponse.json();
  assert.equal(generation2Record.key_generation,2,"ML-KEM enrollment did not atomically advance the account record");
  assert.equal(generation2Record.key_record_signature,pqcStatus.key_record_signature,"PQC status and signed account record diverged");
  assert.equal(generation2Record.pqc_kem_pubkey,pqcStatus.pqc_kem_pubkey,"registered ML-KEM public key differs from the signed account record");
  assert.equal(generation2Record.key_record_signer_user_id,(await sessionFor(primary)).userId,"generation-2 record is not self-signed by the account owner");
  const localPins=await evaluate("const pins=JSON.parse(localStorage.getItem('hc_trusted_account_key_pins_v1')||'{}');return pins[arguments[0]]||null",[generation2Record.user_id]);
  assert.equal(localPins?.key_generation,2,"browser did not persist the generation-2 TOFU pin");
  assert.equal(localPins?.pqc_kem_pubkey,generation2Record.pqc_kem_pubkey,"browser TOFU pin does not match the registered ML-KEM key");
  assert.equal(await evaluate("return document.querySelector('[data-testid=\"security-v2-panel\"]')?.innerText.includes('registered')===true"),true,"PQC registration UI did not report success");
  await click('[data-testid="settings-dialog-close-btn"]');
  checks.push("Firefox client reconciles a committed PQC enrollment after its HTTP response is dropped, then pins the signed generation-2 record");
  // Capture the primary baseline before creating or redeeming the peer invite.
  const primaryBundleWriteCountBeforeJoin = Number((await sessionFor(primary))?.bundleWriteCount || 0);
  const inviteResponse=await fetch(new URL("/api/invites",base),{
    method:"POST",headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(5000),
  });
  assert.equal(inviteResponse.status,201,"synthetic invite creation failed");
  const invite=(await inviteResponse.json()).invite_code;
  assert.ok(typeof invite==="string"&&invite.length>0,"missing synthetic invite");
  const peer=await createBrowser();
  activeBrowser=peer;
  assert.equal(await sessionFor(peer),null,"peer profile inherited primary session");
  // The new profile starts with zero writes. Capture before signup/first auth,
  // so its own initial writes cannot be mistaken for post-join room-key sync.
  const peerBundleWriteCountBeforeJoin = Number((await sessionFor(peer))?.bundleWriteCount || 0);
  await clickText("Invite");
  await type('input[placeholder="HC-XXXX-XXXX"]',invite);
  await type('input[autocomplete="username"]',"browser-e2e-peer");
  await type('input[autocomplete="new-password"]',encryptionPassword);
  await type('label.hc-auth-field:nth-of-type(4) input',encryptionPassword);
  await click(".hc-auth-primary");
  const peerSecret=await wait("peer TOTP enrollment",()=>evaluate("return document.querySelector('.hc-auth-body code')?.textContent?.trim() || null"));
  const enrollmentCode=await freshTotp(peerSecret);
  await type(codeSelector,enrollmentCode);
  await click(".hc-auth-primary");
  await find('[aria-label="My profile"]');
  let peerToken=await wait("peer authenticated session",async()=>(await sessionFor(peer))?.token||null);
  assert.ok(peerToken!==token,"peer token equals primary token");
  assert.equal((await api("/api/users/me/permissions",peerToken)).status,200,"peer session not accepted");
  checks.push("independent invited Firefox account enrolled and authenticated");
  const latestEpoch=async()=>{
    const session=await sessionFor(activeBrowser);
    if(!session) return 0;
    const response=await api("/api/room/keys",session.token);
    if(!response.ok) return 0;
    const payload=await response.json();
    const epochs=(Array.isArray(payload.keys)?payload.keys:[]).map(key=>Number(key.epoch)).filter(Number.isSafeInteger);
    return epochs.length?Math.max(...epochs):0;
  };
  const priorEpoch=messages[0].key_epoch;
  const peerEpoch=await wait("peer received new epoch",async()=>{const epoch=await latestEpoch();return epoch>priorEpoch?epoch:false;}).catch(async error=>{
    const peerLocal=await latestEpoch();
    const peerSyncRequests=await evaluate("return performance.getEntriesByType('resource').filter(e=>['/api/room/keys','/api/ws-ticket'].includes(new URL(e.name).pathname)).map(e=>({path:new URL(e.name).pathname,start:Math.round(e.startTime),end:Math.round(e.responseEnd)}))");
    console.log(JSON.stringify({peerSyncRequests}));
    activeBrowser=primary;
    const primaryLocal=await latestEpoch();
    const grants=async tok=>{const res=await api("/api/room/keys",tok);return {status:res.status,epochs:res.ok?(await res.json()).keys.map(k=>k.epoch):[]};};
    console.log(JSON.stringify({priorEpoch,peerLocal,primaryLocal,peerGrants:await grants(peerToken),primaryGrants:await grants(token)}));
    throw error;
  });
  activeBrowser=primary;
  await wait("primary advanced to peer epoch",async()=>await latestEpoch()===peerEpoch);
  checks.push("both accounts observe the same new epoch after join");
  await wait("primary completed the new room-key bundle CAS write", async () =>
    Number((await sessionFor(primary))?.bundleWriteCount || 0) > primaryBundleWriteCountBeforeJoin);
  await wait("peer completed the new room-key bundle CAS write", async () =>
    Number((await sessionFor(peer))?.bundleWriteCount || 0) > peerBundleWriteCountBeforeJoin);
  await wait("primary reconciled a committed bundle write after its response was dropped", async () => {
    const state = await sessionFor(primary);
    return state?.bundleResponseDropped === true && state.bundleRecoveryReadDropped === true && Number(state.bundleRecoveryCount || 0) > 0;
  });
  await wait("peer reconciled a committed bundle write after its response was dropped", async () => {
    const state = await sessionFor(peer);
    return state?.bundleResponseDropped === true && state.bundleRecoveryReadDropped === true && Number(state.bundleRecoveryCount || 0) > 0;
  });
  checks.push("both clients recovered a committed bundle write after both the PUT response and first authenticated reconciliation GET response were dropped");
  // The server grant becomes visible before the browser finishes the bundle PUT
  // and React commits the resulting in-memory room key. Wait for both successful
  // CAS responses and two render frames before exercising new-epoch sends.
  for (const browser of [primary, peer]) {
    activeBrowser = browser;
    await evaluate("return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  }
  checks.push("both clients persisted and installed the new room key before sending");
  const fromPrimary="browser-e2e-primary-to-peer";
  const fromPeer="browser-e2e-peer-to-primary";
  const send=async value=>{await type("#draft",value);await click('button[aria-label="Send"]');};
  const visible=value=>evaluate("return document.querySelector('#messages')?.innerText.includes(arguments[0])||false",[value]);
  await send(fromPrimary);
  activeBrowser=peer;
  await wait("peer decrypts primary live message",()=>visible(fromPrimary));
  await send(fromPeer);
  activeBrowser=primary;
  await wait("primary decrypts peer live message",()=>visible(fromPeer));
  checks.push("bidirectional live message decryption across isolated accounts");
  const afterJoin=await wait("post-join messages persisted",()=>storedEncryptedMessages(4));
  const newMessages=afterJoin.filter(m=>m.key_epoch===peerEpoch);
  assert.equal(newMessages.length,2,"new sends not persisted under agreed epoch");
  assert.ok(!JSON.stringify(afterJoin).includes(fromPrimary)&&!JSON.stringify(afterJoin).includes(fromPeer),"history exposes synthetic peer plaintext");
  checks.push("both post-join messages persisted under the same new epoch");
  for(const browser of [primary,peer]) {
    activeBrowser=browser;
    await wait("both post-join messages remain decrypted",async()=>await visible(fromPrimary)&&await visible(fromPeer));
  }
  checks.push("both independent accounts decrypt post-join history in the active session");
  // Preserve main's explicit history reload coverage under the memory-only session contract.
  for (const browser of [primary,peer]) {
    activeBrowser=browser;
    await command("/refresh","POST",{});
    await find(".hc-auth-card");
    const renewed=await loginWithPassword(browser,browser===primary?"browser-e2e":"browser-e2e-peer",encryptionPassword,browser===primary?secret:peerSecret);
    if (browser===primary) token=renewed; else peerToken=renewed;
    await wait("both post-join messages restored after re-authentication",async()=>await visible(fromPrimary)&&await visible(fromPeer));
  }
  checks.push("both independent accounts recover post-join history after reload and re-authentication");
  // Preserve the existing legacy history-grant behavior, not a new policy.
  activeBrowser=peer;
  await wait("legacy authorized history after re-authentication",()=>evaluate("return (document.querySelector('#messages')?.innerText || '').split(arguments[0]).length === 3",[text]));
  checks.push("peer recovers authorized legacy history after reload and re-authentication");

  // A fresh device must authenticate independently, not clone a browser profile
  // or copy an authenticated session. Wait for a genuinely fresh TOTP step.
  const deviceIdentity=async()=>{
    const session=await sessionFor(activeBrowser);
    return session?{userId:session.userId,deviceId:session.deviceId}:null;
  };
  const peerIdentity=await deviceIdentity();
  const secondDevice=await createBrowser();
  activeBrowser=secondDevice;
  assert.equal(await deviceIdentity(),null,"second profile inherited an authenticated session");
  await type('input[autocomplete="username"]',"browser-e2e-peer");
  await type('input[autocomplete="current-password"]',encryptionPassword);
  await type(codeSelector,await freshTotp(peerSecret));
  await click(".hc-auth-primary");
  await find('[aria-label="My profile"]');
  let secondToken=await wait("second device authenticated",async()=>(await sessionFor(secondDevice))?.token||null);
  assert.ok(secondToken!==peerToken&&secondToken!==token,"second device reused an existing session");
  const secondIdentity=await deviceIdentity();
  assert.equal(secondIdentity.userId,peerIdentity.userId,"second device signed into the wrong account");
  assert.ok(secondIdentity.deviceId&&secondIdentity.deviceId!==peerIdentity.deviceId,"second device identity not independent");
  assert.equal((await api("/api/users/me/permissions",secondToken)).status,200);
  assert.equal((await api("/api/users/me/permissions",peerToken)).status,200);
  checks.push("same account independently authenticates two device identities");
  await wait("new device restores authorized encrypted history",async()=>await latestEpoch()===peerEpoch&&await visible(fromPrimary)&&await visible(fromPeer));
  await wait("new device restores legacy history",()=>evaluate("return (document.querySelector('#messages')?.innerText || '').split(arguments[0]).length === 3",[text]));
  checks.push("second device recovers current and legacy authorized history");

  // Exercise an ordinary administrator-initiated room-key reissue through UI.
  activeBrowser=primary;
  await click('[aria-label="Settings"]');
  await click('#settings-tab-security');
  await clickText("Reissue key");
  await wait("admin reissue advances epoch",async()=>await latestEpoch()===peerEpoch+1);
  await click('#settings-dialog [aria-label="Close settings"]');
  for(const browser of [peer,secondDevice]) {
    activeBrowser=browser;
    await wait("device receives rotated epoch",async()=>await latestEpoch()===peerEpoch+1);
  }
  checks.push("administrator reissue converges on both devices without reload");
  const fromDeviceOne="browser-e2e-device-one-after-rotation";
  const fromDeviceTwo="browser-e2e-device-two-after-rotation";
  activeBrowser=peer;
  await send(fromDeviceOne);
  activeBrowser=secondDevice;
  await wait("second device decrypts first device message",()=>visible(fromDeviceOne));
  await send(fromDeviceTwo);
  activeBrowser=peer;
  await wait("first device decrypts second device message",()=>visible(fromDeviceTwo));
  activeBrowser=primary;
  await wait("admin decrypts both rotated messages",async()=>await visible(fromDeviceOne)&&await visible(fromDeviceTwo));
  checks.push("both devices and admin decrypt rotated live messages");
  const rotated=await wait("rotated messages persisted",()=>storedEncryptedMessages(6));
  const newEpochMessages=rotated.filter(m=>m.key_epoch===peerEpoch+1);
  assert.equal(newEpochMessages.length,2,"rotated messages not stored under agreed epoch");
  assert.deepEqual(newEpochMessages.map(m=>m.sender_device_id).sort(),[peerIdentity.deviceId,secondIdentity.deviceId].sort(),"rotated messages did not originate from distinct devices");
  assert.ok(!JSON.stringify(rotated).includes(fromDeviceOne)&&!JSON.stringify(rotated).includes(fromDeviceTwo),"server history exposes synthetic plaintext");
  checks.push("rotated messages persist as ciphertext from distinct devices");
  for(const browser of [peer,secondDevice]) {
    activeBrowser=browser;
    await wait("device retains pre- and post-rotation history",async()=>await visible(fromPrimary)&&await visible(fromPeer)&&await visible(fromDeviceOne)&&await visible(fromDeviceTwo));
  }
  checks.push("both devices retain history spanning key rotation");
  for (const browser of [peer,secondDevice]) {
    activeBrowser=browser;
    await command("/refresh","POST",{});
    await find(".hc-auth-card");
    const renewed=await loginWithPassword(browser,"browser-e2e-peer",encryptionPassword,peerSecret);
    if (browser===peer) peerToken=renewed; else secondToken=renewed;
    assert.deepEqual(await deviceIdentity(),browser===peer?peerIdentity:secondIdentity,"device identity changed after reload");
    await wait("device restores pre- and post-rotation history after re-authentication",async()=>await visible(fromPrimary)&&await visible(fromPeer)&&await visible(fromDeviceOne)&&await visible(fromDeviceTwo));
  }
  checks.push("both devices recover history spanning rotation after reload and re-authentication");

  // Leave the application without logging out. The server-side session remains
  // valid, but the browser's in-memory token is discarded by a top-level navigation.
  const deviceOnline=async id=>{
    const response=await api("/api/room/members",token);
    assert.equal(response.status,200,"member presence read failed");
    const {members}=await response.json();
    return members.some(member=>(member.online_device_ids||[]).includes(id));
  };
  await wait("second device connected before disconnect",()=>deviceOnline(secondIdentity.deviceId));
  activeBrowser=secondDevice;
  await command("/url","POST",{url:"about:blank"});
  await wait("second device disconnected",async()=>!(await deviceOnline(secondIdentity.deviceId)));
  assert.equal((await api("/api/users/me/permissions",secondToken)).status,200,"offline device session unexpectedly revoked");
  checks.push("one device disconnects while the server-side session remains authorized");
  activeBrowser=primary;
  await click('[aria-label="Settings"]');
  await click('#settings-tab-security');
  await clickText("Reissue key");
  await wait("admin advances epoch during offline interval",async()=>await latestEpoch()===peerEpoch+2);
  await click('#settings-dialog [aria-label="Close settings"]');
  activeBrowser=peer;
  await wait("online device receives offline-interval rotation",async()=>await latestEpoch()===peerEpoch+2);
  const whileOffline="browser-e2e-message-during-offline-rotation";
  await send(whileOffline);
  activeBrowser=primary;
  await wait("admin decrypts message sent during offline interval",()=>visible(whileOffline));
  const offlineMessages=await wait("offline-interval ciphertext persisted",()=>storedEncryptedMessages(7));
  assert.equal(offlineMessages.filter(m=>m.key_epoch===peerEpoch+2).length,1,"offline-interval message has wrong epoch");
  assert.ok(!JSON.stringify(offlineMessages).includes(whileOffline),"offline-interval plaintext persisted");
  assert.equal(await deviceOnline(secondIdentity.deviceId),false,"second device reconnected before offline-interval send");
  checks.push("online clients rotate and exchange ciphertext while second device is absent");
  activeBrowser=secondDevice;
  await command("/url","POST",{url:base.href});
  await find(".hc-auth-card");
  secondToken=await loginWithPassword(secondDevice,"browser-e2e-peer",encryptionPassword,peerSecret);
  await wait("returning device restores current epoch",async()=>await latestEpoch()===peerEpoch+2);
  assert.deepEqual(await deviceIdentity(),secondIdentity,"returning device identity changed");
  await wait("returning device registered again",()=>deviceOnline(secondIdentity.deviceId));
  await wait("returning device decrypts missed history",async()=>await visible(whileOffline)&&await visible(fromDeviceTwo)&&await visible(fromPrimary));
  checks.push("returning device re-authenticates and restores the current epoch plus missed history");
  const afterReturn="browser-e2e-message-after-offline-recovery";
  await send(afterReturn);
  for(const browser of [primary,peer]) {
    activeBrowser=browser;
    await wait("online client decrypts recovered device message",()=>visible(afterReturn));
  }
  const recoveredMessages=await wait("recovered device ciphertext persisted",()=>storedEncryptedMessages(8));
  assert.equal(recoveredMessages.filter(m=>m.key_epoch===peerEpoch+2&&m.sender_device_id===secondIdentity.deviceId).length,1,"recovered device did not write in current epoch");
  assert.ok(!JSON.stringify(recoveredMessages).includes(afterReturn),"recovered device plaintext persisted");
  checks.push("returning device writes current-epoch ciphertext decryptable by both clients");
  activeBrowser=secondDevice;
  await click('[aria-label="My profile"]');
  await clickText("Sign out");
  await find(".hc-auth-card");
  await wait("second device session revoked",async()=>(await api("/api/users/me/permissions",secondToken)).status===401);
  assert.equal(await evaluate("return localStorage.getItem('hc_web_session') === null"),true,"legacy persisted-session key unexpectedly present after logout");
  activeBrowser=peer;
  assert.equal((await api("/api/users/me/permissions",peerToken)).status,200,"second device logout revoked first device");
  assert.equal(await visible(fromDeviceTwo),true,"remaining device lost history after independent logout");
  checks.push("same-account device logout preserves other device session");
  activeBrowser=primary;
  await click('[aria-label="My profile"]');
  await clickText("Sign out");
  await find(".hc-auth-card");
  assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false,"signed widget retained after logout");
  await wait("revoked session",async()=>(await api("/api/users/me/permissions",token)).status===401);
  assert.equal(await evaluate("return localStorage.getItem('hc_web_session') === null"),true,"legacy persisted-session key unexpectedly present after logout");
  await command("/refresh","POST",{});
  await find(".hc-auth-card");
  assert.equal(await evaluate("return Boolean(document.querySelector('#messages'))"),false,"authenticated workspace after logout");
  checks.push("logout revokes session and survives reload");
  activeBrowser=peer;
  assert.equal((await api("/api/users/me/permissions",peerToken)).status,200,"primary logout revoked independent peer session");
  assert.equal(await visible(fromPeer),true,"peer workspace disappeared after primary logout");
  await click('[aria-label="My profile"]');
  await clickText("Sign out");
  await find(".hc-auth-card");
  await wait("revoked peer session",async()=>(await api("/api/users/me/permissions",peerToken)).status===401);
  checks.push("independent account sessions revoke separately");
  console.log(JSON.stringify({browser:"Firefox",checks,ok:true}));
} finally {
  const cleanup=await Promise.allSettled(browsers.map(closeBrowser));
  try {
    for(const result of cleanup) if(result.status==="rejected") throw result.reason;
  } finally {
    await closeProxy();
  }
}
