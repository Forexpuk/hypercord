import React, { useState } from "react";
import { createRoot } from "react-dom/client";
import { OnboardingView } from "../../src/components/OnboardingView";
import { TotpResetSetupModal } from "../../src/components/auth/TotpResetSetupModal";
import { isTotpResetPromptForSession } from "../../src/lib/totp-reset";

type TestApiFetch = (path: string, opts?: RequestInit, token?: string) => Promise<Record<string, unknown>>;

function SessionBoundPromptHarness({ onDone, apiFetch }: { onDone: () => void; apiFetch: TestApiFetch }) {
  const [session, setSession] = useState({ token: "account-A-token", userId: "account-A" });
  const [prompt, setPrompt] = useState({ sessionToken: "account-A-token", userId: "account-A" });
  const matchesSession = isTotpResetPromptForSession(prompt, session);

  return (
    <div>
      <button type="button" data-testid="switch-session" onClick={() => setSession({ token: "account-B-token", userId: "account-B" })}>
        Switch account
      </button>
      <button
        type="button"
        data-testid="show-account-b-prompt"
        onClick={() => setPrompt({ sessionToken: "account-B-token", userId: "account-B" })}
      >
        Show account B prompt
      </button>
      {matchesSession && (
        <TotpResetSetupModal
          key={`${session.userId}:${session.token}`}
          apiFetch={apiFetch}
          token={session.token}
          onDone={onDone}
        />
      )}
    </div>
  );
}

export async function runTotpResetUxFlow(): Promise<string[]> {
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const originalFetch = window.fetch;
  let setupAttempts = 0;
  let confirmCalls = 0;
  let confirmBody: Record<string, unknown> | null = null;
  const setupAuthorizationHistory: string[] = [];
  let resolveAccountASetup: (() => void) | null = null;
  let completed = 0;
  const counters = () => ({ setupAttempts, confirmCalls, confirmBody });
  const apiFetch: TestApiFetch = async (path, opts = {}, token) => {
    const headers = new Headers(opts.headers);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    const response = await window.fetch(path, { ...opts, headers });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw Object.assign(new Error(String(data.error ?? `HTTP ${response.status}`)), { status: response.status, data });
    return data as Record<string, unknown>;
  };

  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    throw new Error(`TOTP reset UX: ${label}`);
  };
  const inputValue = (element: HTMLInputElement, value: string) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };

  window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const headers = new Headers(init?.headers);
    if (url === "/api/users/me/totp/setup") {
      setupAttempts++;
      const authorization = headers.get("Authorization") ?? "";
      setupAuthorizationHistory.push(authorization);
      if (authorization === "Bearer account-A-token") {
        // Deliberately ignore AbortSignal: the component must also reject a
        // late response after its owning session has been replaced.
        return new Promise<Response>((resolve) => {
          resolveAccountASetup = () => resolve(new Response(JSON.stringify({
            totp_secret: "ACCOUNTASECRET1234",
            otpauth_uri: "otpauth://totp/HyperCord:account-A?secret=ACCOUNTASECRET1234&issuer=HyperCord",
          }), { status: 200, headers: { "content-type": "application/json" } }));
        });
      }
      if (authorization === "Bearer account-B-token") {
        return new Response(JSON.stringify({
          totp_secret: "ACCOUNTBSECRET5678",
          otpauth_uri: "otpauth://totp/HyperCord:account-B?secret=ACCOUNTBSECRET5678&issuer=HyperCord",
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (setupAttempts === 1) {
        return new Response(JSON.stringify({ error: "temporarily unavailable" }), {
          status: 503,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({
        totp_secret: "JBSWY3DPEHPK3PXP",
        otpauth_uri: "otpauth://totp/HyperCord:totp-reset-fixture?secret=JBSWY3DPEHPK3PXP&issuer=HyperCord",
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url === "/api/users/me/totp/confirm") {
      confirmCalls++;
      confirmBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    }
    return originalFetch(input, init);
  }) as typeof fetch;

  try {
    root.render(
      <>
        <OnboardingView
          error={null}
          pendingTotp={null}
          onLogin={async () => {}}
          onStartRegister={async () => {}}
          onStartSetup={async () => {}}
          onVerifyTotp={async () => {}}
          onCompleteCaptcha={async () => "synthetic-grant"}
          onCancelTotp={() => {}}
        />
        <TotpResetSetupModal
          apiFetch={apiFetch}
          token="synthetic-session-token"
          onDone={() => { completed++; }}
        />
      </>,
    );

    await wait(() => host.querySelector(".hc-auth-body")?.textContent?.includes("temporary administrator code") === true, "sign-in guidance rendered");
    const signInText = host.querySelector(".hc-auth-body")?.textContent ?? "";
    const signInCode = host.querySelector<HTMLInputElement>('.hc-auth-field input[autocomplete="one-time-code"]');
    if (!signInText.includes("temporary administrator code") || signInCode?.placeholder !== "6 digits, 8 digits, or recovery code") {
      throw new Error("Ordinary sign-in does not explain the eight-digit administrator reset code");
    }

    const modal = () => host.querySelector<HTMLElement>('[data-testid="totp-reset-modal"]')!;
    const retry = () => Array.from(modal().querySelectorAll<HTMLButtonElement>("button")).find((button) => button.textContent?.trim() === "Retry");
    await wait(() => !!retry(), "setup failure is visible with retry action");
    const firstAttempt = counters();
    if (firstAttempt.setupAttempts !== 1 || setupAuthorizationHistory[0] !== "Bearer synthetic-session-token") {
      throw new Error("Reset setup request did not use the authenticated session");
    }
    retry()!.click();
    await wait(() => modal().textContent?.includes("JBSWY3DPEHPK3PXP") === true, "retry loads replacement authenticator secret");
    if (!modal().textContent?.includes("Secret key") || !modal().querySelector('[title="Copy key"]')) {
      throw new Error("Loaded replacement authenticator labels are not localized in embedded English");
    }
    const code = modal().querySelector<HTMLInputElement>('[data-testid="totp-reset-confirm-input"]')!;
    inputValue(code, "123456");
    const confirm = modal().querySelector<HTMLButtonElement>('[data-testid="totp-reset-confirm-btn"]')!;
    await wait(() => !confirm.disabled, "confirm enabled after setup and six-digit code");
    confirm.click();
    await wait(() => completed === 1, "replacement authenticator confirmation completes");
    const finalAttempt = counters();
    if (finalAttempt.setupAttempts !== 2 || finalAttempt.confirmCalls !== 1 || finalAttempt.confirmBody?.totp_secret !== "JBSWY3DPEHPK3PXP" || finalAttempt.confirmBody?.code !== "123456") {
      throw new Error("Replacement TOTP confirmation payload or retry count changed");
    }

    root.render(<SessionBoundPromptHarness apiFetch={apiFetch} onDone={() => { completed++; }} />);
    await wait(() => resolveAccountASetup !== null, "account A reset setup request started");
    host.querySelector<HTMLButtonElement>('[data-testid="switch-session"]')!.click();
    await wait(() => !host.querySelector('[data-testid="totp-reset-modal"]'), "account A prompt hidden after session switch");
    resolveAccountASetup!();
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    if (host.textContent?.includes("ACCOUNTASECRET1234")) {
      throw new Error("Late account A setup response leaked into the replacement session");
    }
    host.querySelector<HTMLButtonElement>('[data-testid="show-account-b-prompt"]')!.click();
    await wait(() => host.textContent?.includes("ACCOUNTBSECRET5678") === true, "account B prompt loads its own authenticator secret");
    if (setupAuthorizationHistory[setupAuthorizationHistory.length - 1] !== "Bearer account-B-token" || host.textContent?.includes("ACCOUNTASECRET1234")) {
      throw new Error("TOTP setup state crossed authenticated session boundaries");
    }
    return [
      "totp-reset-eight-digit-sign-in-guidance",
      "totp-reset-setup-retry-after-transient-failure",
      "totp-reset-authenticated-setup-and-confirmation",
      "totp-reset-prompt-session-binding",
    ];
  } finally {
    root.unmount();
    host.remove();
    window.fetch = originalFetch;
  }
}
