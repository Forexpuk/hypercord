import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";

export async function runSecurityV2LocalizationFlow(): Promise<string[]> {
  const { SecurityV2Panel } = await import("../../src/components/SecurityV2Panel");
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const originalFetch = window.fetch;
  const codes = ["SYNTHETIC-CODE-A", "SYNTHETIC-CODE-B"];
  const date = new Date("2026-12-09T12:34:56Z");
  const name = "Fixture {count} key";
  let localeChange: (locale: string) => void = () => {};
  let roleChange: (role: string) => void = () => {};
  let loads = 0;
  let generations = 0;
  let deletions = 0;
  let auditLoads = 0;
  const catalogs = {ja: {
    "settings.securityV2.recovery.title": "復旧コード",
    "settings.securityV2.recovery.count": "{total} 件中 {remaining} 件",
    "settings.securityV2.recovery.http": "復旧コードを生成できません (HTTP {status})",
    "settings.securityV2.passkey.delete": "削除: {name}",
    "settings.securityV2.passkey.deleteHttp": "パスキーを削除できません (HTTP {status})",
    "settings.securityV2.audit.hide": "監査ログを隠す",
  }};
  function Fixture() {
    const [locale, setLocale] = useState("en");
    const [role, setRole] = useState("member");
    localeChange = setLocale;
    roleChange = setRole;
    return <CoreMessageProvider value={createCoreMessageLookup(locale, catalogs)}>
      <SecurityV2Panel token="synthetic-local-fixture" role={role} />
    </CoreMessageProvider>;
  }
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    }
    throw new Error("SecurityV2 locale fixture: " + label);
  };
  const panel = () => host.querySelector<HTMLElement>('[data-testid="security-v2-panel"]');
  const contains = (text: string) => Boolean(panel()?.textContent?.includes(text));
  const renderedCodes = () => Array.from(panel()?.querySelectorAll("code") ?? []).map(code => code.textContent);
  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status});
  try {
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname;
      const method = init?.method ?? "GET";
      if (url === "/api/users/me/totp/recovery-codes" && method === "GET") {
        loads++;
        return response({remaining: 1, total: 8});
      }
      if (url === "/api/auth/passkeys" && method === "GET") {
        loads++;
        return response({credentials: [{cred_id:"fixture-id", name, alg:-8, sign_count:3, created_at:1}]});
      }
      if (url === "/api/users/me/pqc-key" && method === "GET") {
        return response({registered:false});
      }
      if (url === "/api/users/me/totp/recovery-codes" && method === "POST") {
        generations++;
        return generations === 1 ? response({error:"opaque fixture failure"}, 503) : response({codes, remaining:2, total:2});
      }
      if (url === "/api/auth/passkeys/fixture-id" && method === "DELETE") {
        deletions++;
        return response({error:"opaque fixture failure"}, 409);
      }
      if (url === "/api/admin/audit-logs?limit=50" && method === "GET") {
        auditLoads++;
        return response({entries:[{audit_id:1, created_at:date.getTime()/1000, actor_user_id:"fixture", actor_role:"admin", ip:"127.0.0.1", action:"fixture.action", target:"fixture", outcome:"ok", detail:"literal {count} audit detail"}]});
      }
      throw new Error("Unexpected request in isolated SecurityV2 fixture");
    };
    root.render(<Fixture />);
    await wait(() => contains("Unused codes: 1 of 8") && contains("Algorithm: Ed25519 • Uses: 3"), "English baseline");
    const initial = panel()!;
    const registerPasskey = initial.querySelector<HTMLButtonElement>('[data-testid="register-passkey-btn"]');
    if (!registerPasskey?.disabled) throw new Error("Passkey enrollment must stay disabled when the account-key signer is unavailable");
    if (!contains("TOTP recovery codes") || !contains("Activate PQC") || !contains(name) || /[А-Яа-яЁё]/u.test(initial.textContent ?? "") || initial.querySelector('[data-testid="toggle-audit-logs-btn"]')) throw new Error("English baseline or member audit gate");
    const generate = initial.querySelector<HTMLButtonElement>('[data-testid="generate-recovery-codes-btn"]')!;
    generate.click();
    await wait(() => contains("Unable to generate recovery codes (HTTP 503)"), "Recovery HTTP failure");
    localeChange("ja");
    await wait(() => contains("復旧コードを生成できません (HTTP 503)"), "Live recovery error translation");
    if (!contains("8 件中 1 件") || !contains("Activate PQC") || contains("opaque fixture failure") || panel() !== initial || loads !== 2 || generations !== 1) throw new Error("Recovery error fallback, state or request count changed");
    generate.click();
    await wait(() => renderedCodes().length === codes.length && contains("2 件中 2 件"), "Synthetic recovery code generation");
    if (JSON.stringify(renderedCodes()) !== JSON.stringify(codes) || contains("HTTP 503")) throw new Error("Recovery code values or error recovery changed");
    const remove = initial.querySelector<HTMLButtonElement>('button[aria-label="削除: Fixture {count} key"]')!;
    if (!remove) throw new Error("Missing localized passkey delete accessible name");
    remove.click();
    await wait(() => contains("パスキーを削除できません (HTTP 409)"), "Passkey deletion failure");
    localeChange("en");
    await wait(() => contains("Unable to delete passkey (HTTP 409)"), "English passkey error restored");
    if (remove.getAttribute("aria-label") !== "Delete passkey: " + name || JSON.stringify(renderedCodes()) !== JSON.stringify(codes) || !contains(name) || contains("opaque fixture failure") || loads !== 2 || Number(generations) !== 2 || deletions !== 1) throw new Error("Passkey identity, recovery codes or network state changed");
    roleChange("admin");
    await wait(() => Boolean(initial.querySelector('[data-testid="toggle-audit-logs-btn"]')), "Admin audit gate");
    const audit = initial.querySelector<HTMLButtonElement>('[data-testid="toggle-audit-logs-btn"]')!;
    audit.click();
    await wait(() => contains("fixture.action") && contains(date.toLocaleString("en")), "English audit date");
    localeChange("ja");
    await wait(() => contains(date.toLocaleString("ja")) && contains("監査ログを隠す"), "Japanese audit date");
    if (!contains("[ok]") || !contains("fixture.action") || !contains("literal {count} audit detail") || auditLoads !== 1 || loads !== 2 || panel() !== initial || JSON.stringify(renderedCodes()) !== JSON.stringify(codes)) throw new Error("Audit data, state or request count changed");
    roleChange("member");
    await wait(() => !initial.querySelector('[data-testid="toggle-audit-logs-btn"]') && !contains("fixture.action"), "Audit hidden for member");
    return ["security-v2-recovery-live-errors-and-codes", "security-v2-passkey-literal-name-and-error", "security-v2-audit-locale-and-role-gate"];
  } finally {
    root.unmount();
    host.remove();
    window.fetch = originalFetch;
  }
}
