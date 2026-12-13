// Match the driver and browser command budgets rather than cutting every
// request off after ten seconds. A cold GitHub-hosted runner can exceed the
// previous 75s Firefox/Marionette startup budget; allow 120s for session
// creation while the workflow's 10-minute step timeout still bounds the job.
export function driverTimeout(method, path) {
  if (method === "POST" && path === "/session") return 120_000;
  if (method === "POST" && /^\/session\/[^/]+\/(url|refresh)$/.test(path)) return 35_000;
  if (method === "GET" && path === "/status") return 2_000;
  return 15_000;
}

export function createDriverRequest(driverUrl, runSignal) {
  return async function request(path, method = "GET", data, allowMissing = false, cleanup = false) {
    const timeout = driverTimeout(method, path);
    const commandSignal = AbortSignal.timeout(timeout);
    const signal = cleanup ? commandSignal : AbortSignal.any([commandSignal, runSignal]);
    const label = "WebDriver " + method + " " + path.replace(/\/session\/[^/]+/, "/session/<id>");
    let res, result;
    try {
      res = await fetch(driverUrl + path, {
        method, headers:{"content-type":"application/json"},
        body:data === undefined ? undefined : JSON.stringify(data), signal,
      });
      result = await res.json();
    } catch (error) {
      // Do not dump request/response data: commands can carry credentials.
      const globalTimeout = !cleanup && runSignal.aborted &&
        signal.reason === runSignal.reason && runSignal.reason?.name === "TimeoutError";
      throw new Error(label + " failed: " + (globalTimeout ? "global browser run deadline exceeded" : error.name));
    }
    if (allowMissing && result.value?.error === "no such element") return null;
    if (!res.ok || result.value?.error) throw new Error(label + " failed: " + (result.value?.error || res.status));
    return result.value;
  };
}
