import React from "react";
import { createRoot } from "react-dom/client";
import { CoreMessageProvider } from "../../src/lib/localization/core-message-context";
import { createCoreMessageLookup } from "../../src/lib/localization/core-messages";
import { b64uEncode } from "../../src/lib/crypto";

export async function runPasskeyRegistrationFlow(): Promise<string[]> {
  const { SecurityV2Panel } = await import("../../src/components/SecurityV2Panel");
  const host = document.createElement("section");
  document.body.appendChild(host);
  const root = createRoot(host);
  const originalFetch = window.fetch;
  const credentialsDescriptor = Object.getOwnPropertyDescriptor(navigator, "credentials");
  const publicKeyCredentialDescriptor = Object.getOwnPropertyDescriptor(window, "PublicKeyCredential");
  const challengeBytes = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
  const challenge = b64uEncode(challengeBytes);
  const credentialId = new Uint8Array([1, 2, 3, 4]);
  const clientDataJSON = new TextEncoder().encode(JSON.stringify({
    type: "webauthn.create",
    challenge,
    origin: window.location.origin,
  }));
  const attestationObject = new Uint8Array([0xa1, 0x01, 0x02]);
  let registrationProofRequired = true;
  let registrationBeginStatus = 200;
  let beginCalls = 0;
  let createCalls = 0;
  let finishCalls = 0;
  let signCalls = 0;
  let finishBody: Record<string, unknown> | null = null;
  let signedInputs: {challenge: string; credentialId: number[]; clientDataJSON: number[]; attestationObject: number[]} | null = null;
  let creationOptions: PublicKeyCredentialCreationOptions | null = null;

  const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status});
  const wait = async (condition: () => boolean, label: string) => {
    const deadline = performance.now() + 5000;
    while (performance.now() < deadline) {
      if (condition()) return;
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
    throw new Error(`Passkey registration E2E: ${label}`);
  };
  const button = () => host.querySelector<HTMLButtonElement>('[data-testid="register-passkey-btn"]');
  const text = () => host.querySelector('[data-testid="security-v2-panel"]')?.textContent ?? "";
  const counts = () => ({beginCalls, createCalls, finishCalls, signCalls});
  const currentCreationOptions = () => creationOptions as PublicKeyCredentialCreationOptions | null;
  const currentSignedInputs = () => signedInputs as typeof signedInputs;
  const currentFinishBody = () => finishBody as Record<string, unknown> | null;

  try {
    Object.defineProperty(navigator, "credentials", {
      configurable: true,
      value: {
        get: async () => null,
        create: async (options: CredentialCreationOptions) => {
          createCalls++;
          creationOptions = options.publicKey as PublicKeyCredentialCreationOptions;
          return {
            rawId: credentialId.slice().buffer,
            response: {
              clientDataJSON: clientDataJSON.slice().buffer,
              attestationObject: attestationObject.slice().buffer,
            },
          } as unknown as PublicKeyCredential;
        },
      },
    });
    if (typeof window.PublicKeyCredential === "undefined") {
      Object.defineProperty(window, "PublicKeyCredential", {configurable: true, value: class {}});
    }
    window.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.pathname : new URL(input.url).pathname;
      const method = init?.method ?? "GET";
      if (url === "/api/users/me/totp/recovery-codes" && method === "GET") return response({remaining: 0, total: 0});
      if (url === "/api/auth/passkeys" && method === "GET") return response({credentials: []});
      if (url === "/api/users/me/pqc-key" && method === "GET") return response({registered: false});
      if (url === "/api/auth/passkeys/register/begin" && method === "POST") {
        beginCalls++;
        const beginBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        if (beginBody.registration_proof_version !== 2) {
          throw new Error("Passkey registration must negotiate account-key proof before invoking the authenticator");
        }
        return response({
          challenge,
          rp: {id: window.location.hostname, name: "HyperCord"},
          user: {id: b64uEncode(new Uint8Array([9, 8, 7])), name: "fixture", displayName: "Fixture"},
          pubKeyCredParams: [{type: "public-key", alg: -7}, {type: "public-key", alg: -8}],
          excludeCredentials: [],
          registration_proof_required: registrationProofRequired,
          timeout: 120000,
        }, registrationBeginStatus);
      }
      if (url === "/api/auth/passkeys/register/finish" && method === "POST") {
        finishCalls++;
        finishBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return response({ok: true}, 201);
      }
      throw new Error(`Unexpected request in passkey registration E2E: ${method} ${url}`);
    };

    root.render(
      <CoreMessageProvider value={createCoreMessageLookup("en")}>
        <SecurityV2Panel
          token="synthetic-passkey-session"
          role="member"
          onSignPasskeyRegistrationChallenge={(proofChallenge, proofCredentialId, proofClientDataJSON, proofAttestationObject) => {
            signCalls++;
            signedInputs = {
              challenge: proofChallenge,
              credentialId: Array.from(proofCredentialId),
              clientDataJSON: Array.from(proofClientDataJSON),
              attestationObject: Array.from(proofAttestationObject),
            };
            return "synthetic-account-key-signature";
          }}
        />
      </CoreMessageProvider>,
    );

    await wait(() => button() !== null && button()!.disabled === false, "passkey button becomes enabled after support detection");
    button()!.click();
    await wait(() => text().includes("Passkey added"), "successful registration confirmation");
    const firstCounts = counts();
    if (firstCounts.beginCalls !== 1 || firstCounts.createCalls !== 1 || firstCounts.finishCalls !== 1 || firstCounts.signCalls !== 1) {
      throw new Error(`Unexpected registration call counts: begin=${firstCounts.beginCalls}, create=${firstCounts.createCalls}, finish=${firstCounts.finishCalls}, sign=${firstCounts.signCalls}`);
    }
    const actualCreationOptions = currentCreationOptions();
    if (!actualCreationOptions || actualCreationOptions.rp.id !== window.location.hostname || actualCreationOptions.user.name !== "fixture") {
      throw new Error("Validated WebAuthn creation options were not passed to the authenticator");
    }
    const actualSignedInputs = currentSignedInputs();
    if (
      !actualSignedInputs || actualSignedInputs.challenge !== challenge ||
      JSON.stringify(actualSignedInputs.credentialId) !== JSON.stringify(Array.from(credentialId)) ||
      JSON.stringify(actualSignedInputs.clientDataJSON) !== JSON.stringify(Array.from(clientDataJSON)) ||
      JSON.stringify(actualSignedInputs.attestationObject) !== JSON.stringify(Array.from(attestationObject))
    ) {
      throw new Error("The account-key signer did not receive the exact browser credential response");
    }
    const actualFinishBody = currentFinishBody();
    if (
      !actualFinishBody || actualFinishBody.auth_signature !== "synthetic-account-key-signature" ||
      actualFinishBody.cred_id !== b64uEncode(credentialId) ||
      actualFinishBody.client_data_json !== b64uEncode(clientDataJSON) ||
      actualFinishBody.attestation_object !== b64uEncode(attestationObject)
    ) {
      throw new Error("The registration request did not bind the exact signed credential response");
    }

    registrationProofRequired = false;
    await wait(() => button() !== null && button()!.disabled === false, "passkey button re-enables after successful registration");
    button()!.click();
    await wait(() => text().includes("Passkey enrollment is disabled until the server is updated"), "old server fail-closed message");
    const finalCounts = counts();
    if (finalCounts.beginCalls !== 2 || finalCounts.createCalls !== 1 || finalCounts.finishCalls !== 1 || finalCounts.signCalls !== 1) {
      throw new Error("The client invoked the authenticator or signer against a server without step-up support");
    }

    registrationBeginStatus = 426;
    await wait(() => button() !== null && button()!.disabled === false, "passkey button re-enables before stale-client negotiation test");
    button()!.click();
    await wait(() => text().includes("Update HyperCord before registering a Passkey"), "server rejects stale client before issuing a challenge");
    const upgradeCounts = counts();
    if (upgradeCounts.beginCalls !== 3 || upgradeCounts.createCalls !== 1 || upgradeCounts.finishCalls !== 1 || upgradeCounts.signCalls !== 1) {
      throw new Error("The client invoked the authenticator after the server rejected its proof-version negotiation");
    }

    return ["passkey-registration-account-proof-binds-exact-credential", "passkey-registration-old-server-fail-closed", "passkey-registration-stale-client-rejected-before-authenticator"];
  } finally {
    root.unmount();
    host.remove();
    window.fetch = originalFetch;
    if (credentialsDescriptor) Object.defineProperty(navigator, "credentials", credentialsDescriptor);
    else delete (navigator as unknown as {credentials?: CredentialsContainer}).credentials;
    if (publicKeyCredentialDescriptor) Object.defineProperty(window, "PublicKeyCredential", publicKeyCredentialDescriptor);
    else delete (window as unknown as {PublicKeyCredential?: typeof PublicKeyCredential}).PublicKeyCredential;
  }
}
