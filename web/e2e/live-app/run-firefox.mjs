import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import net from "node:net";

const base = new URL(process.env.HC_TEST_URL);
assert.equal(base.protocol, "http:");
assert.equal(base.hostname, "127.0.0.1");
const setupToken = process.env.HC_TEST_SETUP_TOKEN;
assert.ok(setupToken, "test setup token required");
const listener = net.createServer();
listener.listen(0, "127.0.0.1");
await once(listener, "listening");
const port = listener.address().port;
await new Promise((resolve, reject) => listener.close(e => e ? reject(e) : resolve()));
const driver = spawn(process.env.GECKODRIVER || "geckodriver", ["--host", "127.0.0.1", "--port", String(port)], {stdio:"ignore"});
const driverUrl = "http://127.0.0.1:" + port;
let session;
let spawnError;
driver.on("error", err => { spawnError = err; });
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
async function request(path, method = "GET", data, allowMissing = false) {
  const res = await fetch(driverUrl + path, {method, headers:{"content-type":"application/json"}, body:data === undefined ? undefined : JSON.stringify(data), signal:AbortSignal.timeout(10000)});
  const result = await res.json();
  if (allowMissing && result.value?.error === "no such element") return null;
  if (!res.ok || result.value?.error) throw new Error("WebDriver " + method + " " + path.replace(/\/session\/[^/]+/, "/session/<id>") + " failed: " + (result.value?.error || res.status));
  return result.value;
}
const command = (path, method, data, missing) => request("/session/" + session + path, method, data, missing);
async function find(selector) {
  return wait("element " + selector, async () => {
    const element = await command("/element", "POST", {using:"css selector",value:selector}, true);
    return element?.["element-6066-11e4-a52e-4f735466cecf"];
  });
}
async function click(selector) { await command("/element/" + await find(selector) + "/click", "POST", {}); }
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
const api = (path, token) => fetch(new URL(path,base),{headers:token?{authorization:"Bearer "+token}:{},signal:AbortSignal.timeout(5000)});
const checks=[];
try {
  await wait("WebDriver startup",async()=>{
    if(spawnError || driver.exitCode!==null) throw new Error("geckodriver failed to start");
    try{return await request("/status");}catch{return false;}
  });
  const result=await request("/session","POST",{capabilities:{alwaysMatch:{browserName:"firefox","moz:firefoxOptions":{args:["-headless"]}}}});
  session=result.sessionId;assert.ok(session,"missing browser session");
  await command("/timeouts","POST",{script:10000,pageLoad:30000,implicit:0});
  await command("/window/rect","POST",{width:1440,height:1000});
  await command("/url","POST",{url:base.href});
  assert.equal((await api("/api/users/me/permissions")).status,401,"unauthenticated request must fail");
  checks.push("unauthenticated API denied");
  await clickText("Создать");
  await type('input[placeholder="Секретный токен первичной настройки"]',setupToken);
  await type('input[autocomplete="username"]',"browser-e2e");
  await click(".hc-auth-primary");
  const secret=await wait("TOTP enrollment",()=>evaluate("return document.querySelector('.hc-auth-body code')?.textContent?.trim() || null"));
  const codeSelector = 'input[autocomplete="one-time-code"]';
  const nearbyCodes = new Set([-2,-1,0,1,2].map(offset=>totp(secret,offset)));
  let invalidCode = 0;
  while(nearbyCodes.has(String(invalidCode).padStart(6,"0"))) invalidCode++;
  await type(codeSelector,String(invalidCode).padStart(6,"0"));
  await click(".hc-auth-primary");
  await wait("invalid TOTP rejected",()=>evaluate("return Boolean(document.querySelector('.hc-auth-error[role=alert]')?.textContent?.trim())"));
  assert.equal(await evaluate("return localStorage.getItem('hc_web_session') === null"),true,"invalid TOTP created session");
  checks.push("invalid TOTP denied without session");
  await command("/element/" + await find(codeSelector) + "/clear","POST",{});
  await type(codeSelector,totp(secret));
  await click(".hc-auth-primary");
  await find('[aria-label="Мой профиль"]');
  const token=await wait("authenticated session",()=>evaluate("return JSON.parse(localStorage.getItem('hc_web_session') || 'null')?.token || null"));
  assert.equal((await api("/api/users/me/permissions",token)).status,200,"authenticated API denied");
  checks.push("real setup and TOTP login");
  const text="browser-e2e-message";
  await find("#draft");
  await type("#draft",text);
  await click('button[aria-label="Отправить"]');
  await wait("message in history",()=>evaluate("return document.querySelector('#messages')?.innerText.includes(arguments[0]) || false",[text]));
  await wait("server persisted ciphertext",async()=>{
    const res=await api("/api/messages?channel_id=general",token);
    assert.equal(res.status,200,"history API failed");
    const {messages}=await res.json();
    return messages.length===1 && typeof messages[0].ciphertext==="string" && messages[0].ciphertext.length>0 && !JSON.stringify(messages).includes(text);
  });
  checks.push("message sent and stored as ciphertext");
  await command("/refresh","POST",{});
  await wait("decrypted history after reload",()=>evaluate("return document.querySelector('#messages')?.innerText.includes(arguments[0]) || false",[text]));
  checks.push("reload restores history");
  await click('[aria-label="Мой профиль"]');
  await clickText("Выйти");
  await find(".hc-auth-card");
  await wait("revoked session",async()=>(await api("/api/users/me/permissions",token)).status===401);
  assert.equal(await evaluate("return localStorage.getItem('hc_web_session') === null"),true,"session persistence not cleared");
  await command("/refresh","POST",{});
  await find(".hc-auth-card");
  assert.equal(await evaluate("return Boolean(document.querySelector('#messages'))"),false,"authenticated workspace after logout");
  checks.push("logout revokes session and survives reload");
  console.log(JSON.stringify({browser:"Firefox",checks,ok:true}));
} finally {
  if(session) await request("/session/"+session,"DELETE").catch(()=>{});
  if(driver.exitCode===null){driver.kill("SIGTERM");await Promise.race([once(driver,"exit"),sleep(3000)]);if(driver.exitCode===null)driver.kill("SIGKILL");}
}
