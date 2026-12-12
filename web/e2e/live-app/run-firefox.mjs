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
// Only an explicit test-runner argument selects the focused call scenario.
assert.ok(process.argv.length === 2 || (process.argv.length === 3 && ["--rc9-call","--rc9-sfu","--rc9-sfu-new-leader","--rc9-sfu-clock-skew"].includes(process.argv[2])), "unknown live browser test mode");
const callOnly = process.argv[2] === "--rc9-call";
const sfuOnly = ["--rc9-sfu","--rc9-sfu-new-leader","--rc9-sfu-clock-skew"].includes(process.argv[2]);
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
      if (!captureSession) {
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
            if (browserId && typeof payload.session_token === "string" && typeof payload.user_id === "string") {
              browserSessions.set(browserId, {
                token: payload.session_token,
                userId: payload.user_id,
                username: String(payload.username || ""),
                deviceId: String(payload.device_id || ""),
              });
            }
          } catch {
            // Authentication response parsing is test instrumentation only.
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
    const options = {args:["-headless"]};
    // Only the isolated call test uses synthetic media devices. Normal
    // authentication/history coverage keeps its existing browser settings.
    if (callOnly || sfuOnly) options.prefs = {
      "media.navigator.permission.disabled": true,
      "media.navigator.streams.fake": true,
      "media.peerconnection.enabled": true,
      "media.autoplay.default": 0,
    };
    const result=await request("/session","POST",{capabilities:{alwaysMatch:{browserName:"firefox","moz:firefoxOptions":options}}});
    browser.session=result.sessionId;
    assert.ok(browser.session,"missing browser session");
    const cmd=(path,method,data)=>request("/session/"+browser.session+path,method,data);
    await cmd("/timeouts","POST",{script:10000,pageLoad:30000,implicit:0});
    await cmd("/window/rect","POST",{width:1440,height:1000});
    await cmd("/url","POST",{url:base.href});
    await cmd("/execute/sync","POST",{script:"document.cookie = 'hc_e2e_browser=' + arguments[0] + '; Path=/; SameSite=Strict'; return true;",args:[browser.browserId]});
    if (sfuOnly) await cmd("/execute/sync","POST",{script:`
      // Diagnostic metadata only, in the isolated local browser. Do not retain
      // any payload, account/device identifiers, signatures or sealed keys.
      const Native = window.WebSocket;
      const events = window.__rc9VoiceControl = [];
      function observe(direction, raw) {
        if(typeof raw !== "string") return;
        try {
          const {t, payload:p} = JSON.parse(raw);
          if(!p) return;
          let event;
          if(t==="voice.key_dist" && Number.isSafeInteger(p.epoch)) {
            event={direction,kind:t,epoch:p.epoch,revoke:p.revoke_old_keys===true,
              clockEpoch:Math.floor(window.Date.now()/1000)};
          } else if(t==="voice.room_update" && Array.isArray(p.participants)) {
            event={direction,kind:t,count:p.participants.length,
              floor:Number.isSafeInteger(p.media_key_epoch_floor)?p.media_key_epoch_floor:null};
          } else if(t==="voice.key_request" || t==="voice.join" || t==="voice.leave") {
            event={direction,kind:t};
          }
          if(event) {
            events.push({...event,time:Math.round(performance.now())});
            if(events.length>120) events.shift();
          }
        } catch { /* Never change native delivery. */ }
      }
      window.WebSocket=class extends Native {
        constructor(...args) {
          super(...args);
          this.addEventListener("message",e=>observe("in",e.data));
        }
        send(data) {
          super.send(data);
          observe("out",data);
        }
      };
      return true;
    `,args:[]});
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
const accountSelector = '.rail-footer [data-testid="workspace-profile-btn"][data-open-settings]';
async function waitWorkspace() {
  await wait("authenticated workspace ready", () => evaluate("const element=document.querySelector(arguments[0]);if(!element)return false;const rect=element.getBoundingClientRect();const style=getComputedStyle(element);return rect.width>0&&rect.height>0&&style.display!=='none'&&style.visibility!=='hidden'", [accountSelector]));
}
async function openAccountSettings() {
  await click(accountSelector);
  await wait("unified profile visible", () => evaluate("return document.querySelector('#settings-dialog')?.open===true && document.querySelector('#settings-tab-profile')?.getAttribute('aria-selected')==='true' && document.querySelector('#settings-panel-profile')?.hidden===false && !document.querySelector('#profile-dialog') && Boolean(document.querySelector('#settings-panel-profile #profile-form'))"));
}
async function logoutFromProfile() {
  await openAccountSettings();
  // Select only the actual visible profile action, never a hidden tab.
  const logout = await wait("profile logout button", async()=>{
    const el=await command("/element","POST",{using:"xpath",value:"//section[@id='settings-panel-profile']//form[@id='profile-form']//button[normalize-space(.)='Выйти']"},true);
    return el?.["element-6066-11e4-a52e-4f735466cecf"];
  });
  await command("/element/"+logout+"/click","POST",{});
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
  await waitWorkspace();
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
      await wait("catalog control visible",()=>evaluate("const e=document.querySelector('[aria-label=\"Плагины и модули\"]');if(!e)return false;const r=e.getBoundingClientRect();const s=getComputedStyle(e);return r.width>0&&r.height>0&&s.display!=='none'&&s.visibility!=='hidden'&&!e.disabled"));
      await click('[aria-label="Плагины и модули"]');
    } catch (error) {
      const details=await evaluate("const e=document.querySelector('[aria-label=\"Плагины и модули\"]');const r=e?.getBoundingClientRect();const top=r?document.elementFromPoint(r.left+r.width/2,r.top+r.height/2):null;return {exists:!!e,rect:r?[r.x,r.y,r.width,r.height]:null,disabled:!!e?.disabled,display:e?getComputedStyle(e).display:null,visibility:e?getComputedStyle(e).visibility:null,top:top?.outerHTML?.slice(0,240)||null,auth:!!document.querySelector('.hc-auth-card')}");
      console.error("Catalog control diagnostics:", JSON.stringify(details));
      throw error;
    }
    await wait("catalog open",()=>evaluate("return document.querySelector('#plugins-dialog')?.open===true"));
  };
  const closeCatalog=async()=>{
    await click('#plugins-dialog [aria-label="Закрыть плагины"]');
    await wait("catalog closed",()=>evaluate("return document.querySelector('#plugins-dialog')?.open===false"));
  };
  const activate=async()=>{
    await click(widgetCard+' [aria-label="Запустить '+widgetLabel+'"]');
    await type(activation+' input:not([type="checkbox"])',pin);
    await clickText("Проверить ключ и права");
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
    await clickText("Запустить на 5 минут");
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
    await click(monitorModal+' button[aria-label="Закрыть мониторинг"]');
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
  await find('[aria-label="Плагины и модули"]');
  await click('[aria-label="Плагины и модули"]');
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
    await clickText("Установить подписанный пакет");
    await type(installer+' input[type="file"]',pkg);
    await type(installer+' input:not([type="file"]):not([type="checkbox"])',pin);
    await clickText("Проверить подпись");
    await find(review);
    assert.equal(await evaluate("return document.querySelector(arguments[0])?.textContent.includes(arguments[1])",[review,widgetId]),true);
    assert.equal(await evaluate("return Boolean(document.querySelector(arguments[0]))",[widgetButton]),false);
    assert.equal(await state(),null);
    await click(review+' input[type="checkbox"]');
    await clickText("Установить отключённым");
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
  await click('#signed-widget-details [aria-label="Закрыть сведения"]');
  checks.push("built app installs and activates independently signed widget");
  await openCatalog();
  await click(widgetCard+' [aria-label="Отозвать разрешения '+widgetLabel+'"]');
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
  await click(widgetCard+' [aria-label="Удалить '+widgetLabel+'"]');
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
async function enrollPeer(token, encryptionPassword, username = "browser-e2e-peer") {
  const inviteResponse=await fetch(new URL("/api/invites",base),{
    method:"POST",headers:{authorization:"Bearer "+token},signal:AbortSignal.timeout(5000),
  });
  assert.equal(inviteResponse.status,201,"synthetic invite creation failed");
  const invite=(await inviteResponse.json()).invite_code;
  assert.ok(typeof invite==="string"&&invite.length>0,"missing synthetic invite");
  const peer=await createBrowser();
  activeBrowser=peer;
  assert.equal(await sessionFor(peer),null,"peer profile inherited primary session");
  await clickText("Инвайт");
  await type('input[placeholder="HC-XXXX-XXXX"]',invite);
  await type('input[autocomplete="username"]',username);
  await type('input[autocomplete="new-password"]',encryptionPassword);
  await type('label.hc-auth-field:nth-of-type(4) input',encryptionPassword);
  await click(".hc-auth-primary");
  const peerSecret=await wait("peer TOTP enrollment",()=>evaluate("return document.querySelector('.hc-auth-body code')?.textContent?.trim() || null"));
  const enrollmentCode=await freshTotp(peerSecret);
  await type(codeSelector,enrollmentCode);
  await click(".hc-auth-primary");
  await waitWorkspace();
  const peerToken=await wait("peer authenticated session",async()=>(await sessionFor(peer))?.token||null);
  assert.ok(peerToken!==token,"peer token equals primary token");
  assert.equal((await api("/api/users/me/permissions",peerToken)).status,200,"peer session not accepted");
  checks.push("independent invited Firefox account enrolled and authenticated");
  return {peer, peerSecret, peerToken};
}
// Real built application, two independent authenticated clients, real WS
// signaling and real browser RTP. Restrict ICE to local host candidates so
// the synthetic test never relies on public STUN/TURN infrastructure.
async function observeNativeMedia() {
    // Keep actual peer connections and all native methods. Only configuration
    // of ICE servers is constrained; the observer records actual RTP stats.
    await evaluate(`
      const Native = window.RTCPeerConnection;
      window.__rc9CallPeers = [];
      window.__rc9CallTracks = new Set();
      window.__rc9MediaWorker = {keyReady:0,encodeOK:0,decodeOK:0,ringSize:0,fatal:0,events:[]};
      const NativeWorker = window.Worker;
      window.Worker = class extends NativeWorker {
        constructor(url, options) {
          super(url, options);
          if (new URL(url, location.href).pathname !== "/e2ee-worker.js") return;
          // Observe only non-secret worker lifecycle/counter messages. Never
          // inspect outgoing keys, ciphertext or encoded media bytes.
          this.addEventListener("message", ({data})=>{
            const state=window.__rc9MediaWorker;
            if(data?.kind==="keyReady") state.keyReady++;
            if(data?.kind==="stats") {
              state.encodeOK=Number(data.encodeOK||0);
              state.decodeOK=Number(data.decodeOK||0);
              state.ringSize=Number(data.ringSize||0);
            }
            if(data?.kind==="transformError"&&data.fatal) state.fatal++;
            if(["keyReady","transformError","keySyncNeeded","firstFrameTransformed"].includes(data?.kind)) {
              state.events.push({time:Math.round(performance.now()),kind:data.kind,operation:data.operation,
                code:data.code,fatal:Boolean(data.fatal)});
              if(state.events.length>40) state.events.shift();
            }
          });
        }
      };
      window.RTCPeerConnection = class extends Native {
        constructor(options) {
          super({...options,iceServers:[],iceCandidatePoolSize:0});
          window.__rc9CallPeers.push(this);
        }
      };
      return true;
    `);
}
async function nativeMediaStats() {
  const statsScript = `
    const done = arguments[arguments.length-1];
    (async()=>{
      const pcs = window.__rc9CallPeers.filter(pc=>pc.connectionState!=="closed");
      const counts={inAudio:0,outAudio:0,inVideo:0,outVideo:0,connected:false,
        video: false,audio:false,enabledAudio: false,localTracks:0,
        activePeers:pcs.length,transformedSenders:0,transformedReceivers:0,inAudioStreams:[],playingAudioStreams:0,
        playingReceivers:[],worker:{...window.__rc9MediaWorker}};
      for(const pc of pcs) {
        counts.connected ||= pc.connectionState==="connected";
        for(const report of (await pc.getStats()).values()){
          const kind=report.kind||report.mediaType;
          if(report.type==="inbound-rtp"&&kind==="audio") {counts.inAudio+=report.packetsReceived||0; counts.inAudioStreams.push(report.packetsReceived||0);}
          if(report.type==="outbound-rtp"&&kind==="audio") counts.outAudio+=report.packetsSent||0;
          if(report.type==="inbound-rtp"&&kind==="video") counts.inVideo+=report.framesDecoded||0;
          if(report.type==="outbound-rtp"&&kind==="video") counts.outVideo+=report.framesEncoded||0;
        }
        for(const sender of pc.getSenders()){
          if(sender.track?.readyState==="live") {
            counts.localTracks++;
            window.__rc9CallTracks.add(sender.track);
            if(sender.transform instanceof RTCRtpScriptTransform) counts.transformedSenders++;
          }
          if(sender.track?.kind==="audio"&&sender.track.enabled) counts.enabledAudio=true;
        }
        const inbound=new Set(pc.getReceivers().map(receiver=>receiver.track));
        for(const receiver of pc.getReceivers()) {
          if(receiver.track?.readyState==="live" && receiver.transform instanceof RTCRtpScriptTransform)
            counts.transformedReceivers++;
        }
        counts.video ||= Array.from(document.querySelectorAll("video")).some(el=>
          el.videoWidth>0&&el.videoHeight>0&&!el.paused&&el.srcObject?.getVideoTracks().some(track=>inbound.has(track)));
        const playing=Array.from(document.querySelectorAll("audio[data-remote-audio]")).filter(el=>
          !el.paused&&!el.muted&&el.srcObject?.getAudioTracks().some(track=>inbound.has(track)));
        counts.playingAudioStreams += playing.length;
        for(const receiver of pc.getReceivers()){
          if(receiver.track?.kind!=="audio"||!playing.some(el=>el.srcObject.getAudioTracks().includes(receiver.track))) continue;
          for(const report of (await receiver.getStats()).values()){
            if(report.type==="inbound-rtp"&&(report.kind||report.mediaType)==="audio"){
              counts.playingReceivers.push({track:receiver.track.id,packets:report.packetsReceived||0,
                samples:report.totalSamplesReceived??null,energy:report.totalAudioEnergy??null,
                transformed:receiver.transform instanceof RTCRtpScriptTransform});
            }
          }
        }
        counts.audio ||= counts.playingAudioStreams>0;
      }
      done(counts);
    })().catch(error=>done({error:String(error)}));
  `;
  return command("/execute/async","POST",{script:statsScript,args:[]});
}
async function liveCallFlow(primary, peer, token, peerToken) {
  const identities = await Promise.all([sessionFor(primary), sessionFor(peer)]);
  const epochs = async bearer => {
    const response = await api("/api/room/keys", bearer);
    if (!response.ok) return [];
    return (await response.json()).keys.map(key => Number(key.epoch));
  };
  await wait("both call accounts have the same room key epoch", async () => {
    const [a,b] = await Promise.all([epochs(token), epochs(peerToken)]);
    return a.length && b.length && Math.max(...a) === Math.max(...b);
  });
  for (const [index,browser] of [primary,peer].entries()) {
    activeBrowser = browser;
    await observeNativeMedia();
    const dm = '[data-view="dm:' + identities[1-index].userId + '"]';
    await click(dm);
    await wait("DM selected", () => evaluate("return document.querySelector(arguments[0])?.getAttribute('aria-current')==='true' && Boolean(document.querySelector('.dm-call-actions button'))",[dm]));
  }
  activeBrowser = primary;
  await openAccountSettings();
  await click("#settings-tab-media");
  // This is the first checkbox in the media panel, the explicit E2EE option.
  const e2eeSelector = '#settings-panel-media label.pref:first-of-type input[type="checkbox"]';
  assert.equal(await evaluate("return document.querySelector(arguments[0])?.checked",[e2eeSelector]),false);
  await click(e2eeSelector);
  await wait("caller enables media E2EE",()=>evaluate("return document.querySelector(arguments[0])?.checked",[e2eeSelector]));
  await click('[data-testid="settings-dialog-close-btn"]');
  await click(".dm-call-actions button:nth-child(2)");
  activeBrowser = peer;
  const incoming = '[data-testid="incoming-call-island"]';
  await wait("actual incoming encrypted video call",()=>evaluate("return document.querySelector(arguments[0])?.dataset.expanded==='true' && document.querySelector('#call-incoming-protection')?.textContent.includes('Media E2EE v4') && document.querySelectorAll(arguments[0]+' .call-incoming-accept').length===2",[incoming]),30000);
  assert.equal(await evaluate("return document.querySelectorAll('audio[data-remote-audio]').length"),0,"callee receives media before acceptance");
  assert.equal(await evaluate("return window.__rc9CallPeers.length"),0,"callee opens peer connection before accepting");
  assert.equal(await evaluate("return document.querySelector(arguments[0]+' .call-incoming-accept:last-child').getAttribute('aria-label')",[incoming]),"С видео (E2EE)","callee must explicitly consent to encrypted video");
  await click(incoming+" .call-incoming-accept:last-child");
  const evidence=[];
  for(const browser of [primary,peer]) {
    activeBrowser=browser;
    let last;
    const state=await wait("connected UI with bidirectional audio and decoded video",async()=>{
      last=await nativeMediaStats();
      const shown=await evaluate("return document.querySelector('#call-inline')?.dataset.callState==='connected' && !document.querySelector('#call-inline').hidden && document.querySelector('#call-inline')?.textContent.includes('Media E2EE v4')");
      return shown&&last.connected&&last.activePeers===1&&last.localTracks===2&&
        last.transformedSenders===2&&last.transformedReceivers===2&&
        last.inAudio>10&&last.outAudio>10&&last.inVideo>=30&&last.outVideo>=30&&last.audio&&last.video?last:false;
    },45000).catch(async error=>{
      console.log(JSON.stringify({last,ui:await evaluate("return {notice:document.querySelector('#notice')?.textContent,call:document.querySelector('#call-inline')?.textContent?.slice(0,500),island:document.querySelector('#call-hidden-bar')?.textContent,peers:window.__rc9CallPeers.map(p=>({state:p.connectionState,ice:p.iceConnectionState,signaling:p.signalingState}))}")}));
      throw error;
    });
    evidence.push(state);
  }
  checks.push("two authenticated clients negotiate Media E2EE v4 with bidirectional real RTP and decoded remote video in the actual RC9 surface");
  activeBrowser=primary;
  const before=await nativeMediaStats();
  await click('[data-view="general"]');
  await wait("connected compact island without automatic PiP",()=>evaluate("return document.querySelector('#call-hidden-bar')?.dataset.connected==='true' && !document.querySelector('#demo-call-dialog')?.open && document.querySelector('#call-inline')?.hidden"));
  await wait("live media continues while island is visible",async()=>{
    const now=await nativeMediaStats();
    return now.connected&&now.audio&&now.inAudio>before.inAudio&&now.inVideo>before.inVideo;
  });
  await click("#call-hidden-bar .call-island-mic");
  await wait("island mutes the live microphone track",async()=>!(await nativeMediaStats()).enabledAudio&&await evaluate("return document.querySelector('#call-hidden-bar .call-island-mic')?.getAttribute('aria-pressed')==='true'"));
  await click("#call-hidden-bar .call-island-mic");
  await wait("island unmutes the live microphone track",async()=>(await nativeMediaStats()).enabledAudio);
  await click("#call-hidden-bar-jump");
  await wait("return to connected inline call",()=>evaluate("return !document.querySelector('#call-inline')?.hidden && !document.querySelector('#call-hidden-bar')"));
  checks.push("navigation preserves real media; compact island controls actual sender microphone and returns to call");
  await click("#call-finish");
  for(const browser of [primary,peer]) {
    activeBrowser=browser;
    await wait("call UI and peer connection cleaned up",()=>evaluate("return document.querySelector('#call-inline')?.hidden && !document.querySelector('#call-hidden-bar') && !document.querySelector('[data-testid=incoming-call-island]') && !document.querySelector('audio[data-remote-audio]') && window.__rc9CallPeers.length>0 && window.__rc9CallPeers.every(pc=>pc.connectionState==='closed') && window.__rc9CallTracks.size===2 && [...window.__rc9CallTracks].every(track=>track.readyState==='ended')"));
  }
  checks.push("actual hangup closes peer connections, stops capture tracks and clears both RC9 surfaces");
  console.log(JSON.stringify({mediaEvidence:evidence}));
}
async function liveSFUFlow(primary, peer, token, peerToken, encryptionPassword) {
  activeBrowser=primary;
  const {peer:third,peerToken:thirdToken}=await enrollPeer(token,encryptionPassword,"browser-e2e-third");
  const participants=[primary,peer,third];
  const tokens=[token,peerToken,thirdToken];
  // Exercise both legitimate membership orders deterministically. Device
  // identities are generated by normal enrollment, never changed by the test.
  const ordered=await Promise.all(participants.map(async browser=>({
    browser,device:(await sessionFor(browser)).deviceId
  })));
  ordered.sort((a,b)=>a.device<b.device?-1:a.device>b.device?1:0);
  assert.equal(new Set(ordered.map(entry=>entry.device)).size,3);
  const clockSkew=process.argv[2]==="--rc9-sfu-clock-skew";
  const newcomerLeader=process.argv[2]==="--rc9-sfu-new-leader" || clockSkew;
  const [first,second,late]=(newcomerLeader?[ordered[1],ordered[2],ordered[0]]:ordered).map(entry=>entry.browser);
  console.log("SFU membership order: "+(newcomerLeader?"late client becomes leader":"late client preserves leader"));
  await wait("all three accounts have the same room key epoch", async()=>{
    const epochs=await Promise.all(tokens.map(async bearer=>{
      const response=await api("/api/room/keys",bearer);
      if(!response.ok) return 0;
      return Math.max(0,...(await response.json()).keys.map(key=>Number(key.epoch)));
    }));
    return epochs[0]>0 && epochs.every(epoch=>epoch===epochs[0]);
  });
  const join='[data-voice-join="voice-general"]';
  const e2eeSelector='#settings-panel-media label.pref:first-of-type input[type="checkbox"]';
  for(const browser of participants) {
    activeBrowser=browser;
    await observeNativeMedia();
    await openAccountSettings();
    await click("#settings-tab-media");
    assert.equal(await evaluate("return document.querySelector(arguments[0])?.checked",[e2eeSelector]),false);
    await click(e2eeSelector);
    await wait("voice client enables media E2EE",()=>evaluate("return document.querySelector(arguments[0])?.checked",[e2eeSelector]));
    await click('[data-testid="settings-dialog-close-btn"]');
  }
  async function joinRoom(browser) {
    activeBrowser=browser;
    await click(join);
    await wait("voice room joined in actual UI",()=>evaluate("return document.querySelector(arguments[0])?.dataset.joined==='true' && !document.querySelector('#call-inline')?.hidden",[join]));
  }
  async function roomMedia(browser, count, previous) {
    activeBrowser=browser;
    let last;
    return wait("connected SFU room with "+count+" participants and actual remote audio",async()=>{
      last=await nativeMediaStats();
      const shown=await evaluate("return !document.querySelector('#call-inline')?.hidden && document.querySelector('#call-inline')?.textContent.includes('Go-SFU') && document.querySelector('#call-inline')?.textContent.includes('Media E2EE v4 активно') && document.querySelectorAll('#call-group-tiles .call-group-member').length===arguments[0]",[count]);
      const receivers=last.playingReceivers||[];
      const progressing=!previous || (last.outAudio>previous.outAudio &&
        last.worker.decodeOK>previous.worker.decodeOK && last.worker.encodeOK>previous.worker.encodeOK &&
        receivers.every(r=>{
          const old=previous.playingReceivers.find(p=>p.track===r.track);
          return old && r.packets>old.packets && r.samples>old.samples && r.energy>old.energy;
        }));
      return shown && last.connected && last.activePeers===1 && last.localTracks===1 &&
        last.enabledAudio && last.transformedSenders===1 && last.transformedReceivers>=count-1 &&
        receivers.length===count-1 && new Set(receivers.map(r=>r.track)).size===count-1 &&
        receivers.every(r=>r.transformed && r.packets>10 && r.samples>0 && r.energy>0) &&
        last.outAudio>10 && last.playingAudioStreams===count-1 &&
        last.worker.keyReady>=2 && last.worker.encodeOK>0 && last.worker.decodeOK>0 &&
        last.worker.fatal===0 && progressing ? last : false;
    },45000).catch(async error=>{
      console.log(JSON.stringify({last}));
      for(const [index,client] of participants.entries()) {
        activeBrowser=client;
        console.log(JSON.stringify({participant:index,role:client===late?"late":client===first?"first":"second",voiceControl:await evaluate("return window.__rc9VoiceControl"),stats:await nativeMediaStats(),ui:await evaluate("return {notice:document.querySelector('#notice')?.textContent,call:document.querySelector('#call-inline')?.textContent?.slice(0,600),peers:window.__rc9CallPeers.map(p=>({state:p.connectionState,ice:p.iceConnectionState,signaling:p.signalingState})),audio:[...document.querySelectorAll('audio[data-remote-audio]')].map(a=>({muted:a.muted,paused:a.paused,tracks:a.srcObject?.getAudioTracks().length}))}")}));
      }
      activeBrowser=browser;
      throw error;
    });
  }
  await joinRoom(first);
  await joinRoom(second);
  const two=[];
  for(const browser of [first,second]) two.push(await roomMedia(browser,2));
  checks.push("two authenticated clients join actual encrypted SFU voice room and play forwarded RTP");
  if(clockSkew) {
    // Model an ordinary local clock discrepancy in the isolated browser only.
    // Preserve native monotonic timers, OS clocks, and real server signaling.
    activeBrowser=late;
    await evaluate("const nativeNow=window.Date.now.bind(window.Date); window.Date.now=()=>nativeNow()-3000; return true");
    const delta=await evaluate("return new window.Date().getTime()-window.Date.now()");
    assert.ok(delta>=2900&&delta<=3100,"fixture must observe the requested page-realm clock discrepancy");
  }
  await joinRoom(late);
  const three=[];
  for(const browser of participants) three.push(await roomMedia(browser,3));
  checks.push("third client joins live SFU room; all three receive two forwarded remote audio streams");
  activeBrowser=first;
  const before=await nativeMediaStats();
  await click('[data-view="general"]');
  await wait("SFU compact island without automatic PiP",()=>evaluate("return document.querySelector('#call-hidden-bar')?.dataset.connected==='true' && !document.querySelector('#demo-call-dialog')?.open && document.querySelector('#call-inline')?.hidden"));
  await wait("SFU media progresses in compact island",async()=>{
    const state=await nativeMediaStats();
    return state.connected&&state.playingAudioStreams===2&&state.inAudio>before.inAudio&&state.outAudio>before.outAudio;
  });
  await click("#call-hidden-bar .call-island-mic");
  await wait("SFU island mutes microphone track",async()=>!(await nativeMediaStats()).enabledAudio&&await evaluate("return document.querySelector('#call-hidden-bar .call-island-mic')?.getAttribute('aria-pressed')==='true'"));
  await click("#call-hidden-bar .call-island-mic");
  await wait("SFU island restores microphone track",async()=>(await nativeMediaStats()).enabledAudio);
  await click("#call-hidden-bar-jump");
  await roomMedia(first,3);
  checks.push("SFU compact island preserves media and controls actual microphone");
  async function leaveRoom(browser) {
    activeBrowser=browser;
    await click("#call-finish");
    await wait("voice room leave closes PC and stops capture",()=>evaluate("return document.querySelector(arguments[0])?.dataset.joined==='false' && document.querySelector('#call-inline')?.hidden && !document.querySelector('#call-hidden-bar') && !document.querySelector('audio[data-remote-audio]') && window.__rc9CallPeers.length>0 && window.__rc9CallPeers.every(pc=>pc.connectionState==='closed') && window.__rc9CallTracks.size===1 && [...window.__rc9CallTracks].every(track=>track.readyState==='ended')",[join]));
  }
  const preLeave=[];
  for(const browser of [first,second]) {
    activeBrowser=browser;
    preLeave.push(await nativeMediaStats());
  }
  await leaveRoom(late);
  const remaining=[];
  for(const [index,browser] of [first,second].entries()){
    activeBrowser=browser;
    await wait("remaining SFU client installs a new key and retires old keys",async()=>{
      const state=await nativeMediaStats();
      return state.worker.keyReady>preLeave[index].worker.keyReady && state.worker.ringSize===1;
    },30000);
    const baseline=await roomMedia(browser,2);
    remaining.push(await roomMedia(browser,2,baseline));
  }
  checks.push("third client leaves; remaining clients install a new key, retire old keys and receive newly decoded remote audio");
  await leaveRoom(second);
  await leaveRoom(first);
  for(const browser of participants) {
    activeBrowser=browser;
    await wait("server voice roster empty on all clients",()=>evaluate("return document.querySelector(arguments[0])?.dataset.occupied==='false'",[join]));
  }
  checks.push("all clients leave, release capture and observe empty server voice roster");
  const summarize=states=>states.map(state=>({
    incomingAudio:state.playingReceivers.map(({packets,samples,energy,transformed})=>({packets,samples,energy,transformed})),
    outgoingAudio:state.outAudio,playingStreams:state.playingAudioStreams,
    keyReady:state.worker.keyReady,encodeOK:state.worker.encodeOK,decodeOK:state.worker.decodeOK,
    ringSize:state.worker.ringSize,fatal:state.worker.fatal
  }));
  const control=[];
  for(const [role,browser] of [["first",first],["second",second],["late",late]]) {
    activeBrowser=browser;
    control.push({role,events:await evaluate("return window.__rc9VoiceControl")});
  }
  console.log(JSON.stringify({voiceControlEvidence:control}));
  if(newcomerLeader) {
    const firstEvents=control[0].events, lateEvents=control[2].events;
    const firstPublished=firstEvents.find(e=>e.direction==="out"&&e.kind==="voice.key_dist");
    const handoff=lateEvents.find(e=>e.direction==="in"&&e.kind==="voice.room_update"&&e.count===3);
    const latePublished=lateEvents.find(e=>e.direction==="out"&&e.kind==="voice.key_dist");
    assert.ok(firstPublished&&handoff&&latePublished,"missing actual SFU epoch transition metadata");
    assert.ok(handoff.floor>=firstPublished.epoch,"new leader did not observe the admitted epoch floor");
    assert.ok(latePublished.epoch>firstPublished.epoch&&latePublished.epoch>handoff.floor,
      "new leader did not allocate a strictly newer epoch");
    if(clockSkew) assert.ok(latePublished.clockEpoch<=firstPublished.epoch,
      "clock-skew fixture did not exercise a lagging clock during key distribution");
  }
  console.log(JSON.stringify({sfuEvidence:{two:summarize(two),three:summarize(three),remaining:summarize(remaining)}}));
}
async function runLiveApp() {
  const encryptionPassword = "browser-e2e-encryption-password";
  const primary=await createBrowser();
  activeBrowser=primary;
  console.log("Primary Firefox session ready");
  assert.equal((await api("/api/users/me/permissions")).status,401,"unauthenticated request must fail");
  checks.push("unauthenticated API denied");
  await clickText("Создать");
  await type('input[placeholder="Секретный токен первичной настройки"]',setupToken);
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
  await waitWorkspace();
  let token=await wait("authenticated session",async()=>(await sessionFor(primary))?.token||null);
  assert.equal((await api("/api/users/me/permissions",token)).status,200,"authenticated API denied");
  assert.equal(await evaluate("return localStorage.getItem('hc_web_session')===null && sessionStorage.getItem('hc_web_session')===null"),true,"browser persisted a bearer session token");
  checks.push("real setup and TOTP login with memory-only bearer session");
  if (callOnly || sfuOnly) {
    const {peer, peerToken}=await enrollPeer(token,encryptionPassword);
    if (sfuOnly) await liveSFUFlow(primary,peer,token,peerToken,encryptionPassword);
    else await liveCallFlow(primary, peer, token, peerToken);
    console.log(JSON.stringify({browser:"Firefox",checks,ok:true}));
    return;
  }
  const text="browser-e2e-message";
  await find("#draft");
  await type("#draft",text);
  await click('button[aria-label="Отправить"]');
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
  await click('button[aria-label="Отправить"]');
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
  await openAccountSettings();
  const bio="Live RC9 profile persistence";
  await command("/element/"+await find("#profile-bio")+"/clear","POST",{});
  await type("#profile-bio",bio);
  await click('#profile-form button[type="submit"]');
  await wait("server-confirmed profile save",()=>evaluate("return document.querySelector('#settings-dialog')?.open===true && document.querySelector('#profile-form [role=status]')?.textContent==='Профиль сохранён.'"));
  const userId=(await sessionFor(primary)).userId;
  await wait("profile persisted by server",async()=>{
    const res=await api("/api/room/members",token);
    assert.equal(res.status,200);
    return (await res.json()).members.some(member=>member.user_id===userId&&member.bio===bio);
  });
  await click('[data-testid="settings-dialog-close-btn"]');
  await openAccountSettings();
  assert.equal(await evaluate("return document.querySelector('#profile-bio')?.value"),bio,"saved profile was not restored");
  checks.push("unified profile saves through real server and reopens with persisted values");
  await click('[data-testid="profile-open-security-btn"]');
  await wait("security panel ready",()=>evaluate("return document.querySelector('#settings-dialog')?.open===true && document.querySelector('#settings-tab-security')?.getAttribute('aria-selected')==='true' && document.querySelector('#settings-panel-security')?.hidden===false && Boolean(document.querySelector('[data-testid=\"security-v2-panel\"]'))"));
  assert.equal(await evaluate("return typeof navigator.locks?.request==='function'"),true,"browser lacks the cross-tab lock required for safe TOFU pinning");
  await click('[data-testid="register-pqc-key-btn"]');
  await wait("signed generation-2 ML-KEM registration",async()=>{
    const response=await api("/api/users/me/pqc-key",token);
    if(!response.ok) return false;
    const status=await response.json();
    return status.registered===true && status.key_generation===2 && typeof status.key_record_signature==="string" && status.key_record_signature.length>0;
  });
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
  assert.equal(await evaluate("return document.querySelector('[data-testid=\"security-v2-panel\"]')?.innerText.includes('зарегистрирован')===true"),true,"PQC registration UI did not report success");
  await click('[data-testid="settings-dialog-close-btn"]');
  checks.push("Firefox client atomically registers ML-KEM-1024 generation 2 and pins the signed record");
  const {peer, peerSecret, peerToken: initialPeerToken}=await enrollPeer(token,encryptionPassword);
  let peerToken=initialPeerToken;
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
  const fromPrimary="browser-e2e-primary-to-peer";
  const fromPeer="browser-e2e-peer-to-primary";
  const send=async value=>{await type("#draft",value);await click('button[aria-label="Отправить"]');};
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
  await waitWorkspace();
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
  await openAccountSettings();
  await click('#settings-tab-security');
  await clickText("Перевыпустить ключ");
  await wait("admin reissue advances epoch",async()=>await latestEpoch()===peerEpoch+1);
  await click('#settings-dialog [aria-label="Закрыть настройки"]');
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
  await openAccountSettings();
  await click('#settings-tab-security');
  await clickText("Перевыпустить ключ");
  await wait("admin advances epoch during offline interval",async()=>await latestEpoch()===peerEpoch+2);
  await click('#settings-dialog [aria-label="Закрыть настройки"]');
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
  await logoutFromProfile();
  await find(".hc-auth-card");
  await wait("second device session revoked",async()=>(await api("/api/users/me/permissions",secondToken)).status===401);
  assert.equal(await evaluate("return localStorage.getItem('hc_web_session') === null"),true,"legacy persisted-session key unexpectedly present after logout");
  activeBrowser=peer;
  assert.equal((await api("/api/users/me/permissions",peerToken)).status,200,"second device logout revoked first device");
  assert.equal(await visible(fromDeviceTwo),true,"remaining device lost history after independent logout");
  checks.push("same-account device logout preserves other device session");
  activeBrowser=primary;
  await logoutFromProfile();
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
  await logoutFromProfile();
  await find(".hc-auth-card");
  await wait("revoked peer session",async()=>(await api("/api/users/me/permissions",peerToken)).status===401);
  checks.push("independent account sessions revoke separately");
  console.log(JSON.stringify({browser:"Firefox",checks,ok:true}));
}
try {
  await runLiveApp();
} finally {
  const cleanup=await Promise.allSettled(browsers.map(closeBrowser));
  try {
    for(const result of cleanup) if(result.status==="rejected") throw result.reason;
  } finally {
    await closeProxy();
  }
}
