import { describe, expect, it } from "vitest";
import { ed25519 } from "@noble/curves/ed25519.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { authPublicKey, b64uDecode, b64uEncode, generateBundle, signPasskeyRegistrationProof } from "@/lib/crypto";
import { parsePasskeyCreationOptions, parsePasskeyRequestOptions } from "./webauthn";

const challenge = b64uEncode(new Uint8Array(32).fill(7));
const credentialId = b64uEncode(new Uint8Array([1, 2, 3, 4]));
const userId = b64uEncode(new Uint8Array(16).fill(9));

function creationOptions(overrides: Record<string, unknown> = {}) {
  return {
    challenge,
    rp: { id: "hc.nexxrt.com", name: "HyperCord" },
    user: { id: userId, name: "alice", displayName: "Alice" },
    pubKeyCredParams: [
      { type: "public-key", alg: -7 },
      { type: "public-key", alg: -8 },
    ],
    excludeCredentials: [],
    authenticatorSelection: { userVerification: "required" },
    attestation: "none",
    timeout: 120000,
    ...overrides,
  };
}

describe("WebAuthn server option contract", () => {
  it("converts standard registration JSON into browser credential options", () => {
    const options = parsePasskeyCreationOptions(creationOptions(), "hc.nexxrt.com");
    expect(options.rp).toEqual({ id: "hc.nexxrt.com", name: "HyperCord" });
    expect(options.user.name).toBe("alice");
    expect(options.user.id).toBeInstanceOf(Uint8Array);
    expect(options.challenge).toBeInstanceOf(Uint8Array);
    expect(options.pubKeyCredParams.map((item) => item.alg)).toEqual([-7, -8]);
    expect(options.excludeCredentials).toEqual([]);
    expect(options.authenticatorSelection?.userVerification).toBe("required");
    expect(options.authenticatorSelection?.residentKey).toBe("discouraged");
    expect(options.attestation).toBe("none");
  });

  it("decodes and validates the standard excludeCredentials descriptor shape", () => {
    const options = parsePasskeyCreationOptions(
      creationOptions({
        excludeCredentials: [{ type: "public-key", id: credentialId, transports: ["usb", "unknown"] }],
      }),
      "hc.nexxrt.com",
    );
    expect(options.excludeCredentials).toHaveLength(1);
    expect(options.excludeCredentials?.[0].type).toBe("public-key");
    expect(options.excludeCredentials?.[0].id).toBeInstanceOf(Uint8Array);
    expect(options.excludeCredentials?.[0].transports).toEqual(["usb"]);
  });

  it("converts standard authentication JSON and requires a non-empty allowCredentials list", () => {
    const options = parsePasskeyRequestOptions(
      {
        challenge,
        rpId: "hc.nexxrt.com",
        allowCredentials: [{ type: "public-key", id: credentialId }],
        userVerification: "required",
        timeout: 120000,
      },
      "hc.nexxrt.com",
    );
    expect(options.rpId).toBe("hc.nexxrt.com");
    expect(options.allowCredentials).toHaveLength(1);
    expect(options.allowCredentials?.[0].id).toBeInstanceOf(Uint8Array);
    expect(options.userVerification).toBe("required");
  });

  it("accepts the previous server's snake_case passkey option fields during rolling upgrades", () => {
    const creation = parsePasskeyCreationOptions(
      creationOptions({
        excludeCredentials: undefined,
        exclude_credentials: [credentialId],
      }),
      "hc.nexxrt.com",
    );
    expect(creation.excludeCredentials).toHaveLength(1);
    expect(creation.excludeCredentials?.[0].id).toBeInstanceOf(Uint8Array);

    const request = parsePasskeyRequestOptions(
      { challenge, rp_id: "hc.nexxrt.com", allow_credentials: [credentialId] },
      "hc.nexxrt.com",
    );
    expect(request.rpId).toBe("hc.nexxrt.com");
    expect(request.allowCredentials).toHaveLength(1);
    expect(request.allowCredentials?.[0].id).toBeInstanceOf(Uint8Array);
  });

  it("normalizes legacy padded and non-canonical credential IDs and deduplicates byte aliases", () => {
    const legacyNonCanonical = parsePasskeyRequestOptions(
      { challenge, rpId: "hc.nexxrt.com", allowCredentials: ["AB"] },
      "hc.nexxrt.com",
    );
    expect(Array.from(legacyNonCanonical.allowCredentials?.[0].id as Uint8Array)).toEqual([0]);

    const legacyPadded = parsePasskeyRequestOptions(
      { challenge, rpId: "hc.nexxrt.com", allowCredentials: ["AA=="] },
      "hc.nexxrt.com",
    );
    expect(Array.from(legacyPadded.allowCredentials?.[0].id as Uint8Array)).toEqual([0]);

    const legacyStandardBase64 = parsePasskeyRequestOptions(
      { challenge, rpId: "hc.nexxrt.com", allowCredentials: ["+/8="] },
      "hc.nexxrt.com",
    );
    expect(Array.from(legacyStandardBase64.allowCredentials?.[0].id as Uint8Array)).toEqual([251, 255]);

    const aliasesWithHealthyCredential = parsePasskeyRequestOptions(
      { challenge, rpId: "hc.nexxrt.com", allowCredentials: ["AA", "AB", "AQ"] },
      "hc.nexxrt.com",
    );
    expect(aliasesWithHealthyCredential.allowCredentials).toHaveLength(2);
    expect(Array.from(aliasesWithHealthyCredential.allowCredentials?.[0].id as Uint8Array)).toEqual([0]);
    expect(Array.from(aliasesWithHealthyCredential.allowCredentials?.[1].id as Uint8Array)).toEqual([1]);

    const creationWithAliasesAndInvalidLegacyRow = parsePasskeyCreationOptions(
      creationOptions({ excludeCredentials: ["not a credential id", "AA", "AB", "AQ"] }),
      "hc.nexxrt.com",
    );
    expect(creationWithAliasesAndInvalidLegacyRow.excludeCredentials).toHaveLength(2);

    const requestWithInvalidLegacyRow = parsePasskeyRequestOptions(
      { challenge, rpId: "hc.nexxrt.com", allowCredentials: ["not a credential id", "AQ"] },
      "hc.nexxrt.com",
    );
    expect(requestWithInvalidLegacyRow.allowCredentials).toHaveLength(1);
    expect(Array.from(requestWithInvalidLegacyRow.allowCredentials?.[0].id as Uint8Array)).toEqual([1]);
    expect(() => parsePasskeyRequestOptions(
      { challenge, rpId: "hc.nexxrt.com", allowCredentials: ["not a credential id"] },
      "hc.nexxrt.com",
    )).toThrow(/кодирование/);
  });

  it("signs passkey enrollment with a device-bound, domain-separated account-key proof", () => {
    const bundle = generateBundle();
    const credentialId = new Uint8Array([1, 2, 3, 4]);
    const clientDataJSON = new TextEncoder().encode('{"type":"webauthn.create"}');
    const registrationPayload = new Uint8Array([0xa1, 0x01, 0x02]);
    const signature = b64uDecode(signPasskeyRegistrationProof(
      bundle, "user-1", "device-a", challenge, credentialId, clientDataJSON, registrationPayload,
    ));
    const credentialHash = b64uEncode(sha256(credentialId));
    const clientDataHash = b64uEncode(sha256(clientDataJSON));
    const payloadHash = b64uEncode(sha256(registrationPayload));
    const messageText =
      `hypercord:passkey-registration-step-up:v2\u0000user-1\u0000device-a\u0000${challenge}\u0000${credentialHash}\u0000${clientDataHash}\u0000${payloadHash}`;
    expect(messageText).toBe(
      "hypercord:passkey-registration-step-up:v2\u0000user-1\u0000device-a\u0000BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc\u0000n2SnR-G5fxMfq7a0Rylsm28CAeefs8U1bmx36JtqgGo\u00001dFvW2SW2PTc6-fNdKkTYevWE_MtD4M3C-_5RAZeo1w\u00006LEarzy5abiYf8sQ_bRzpvCWnHsLK_FmtHmI8TXNK04",
    );
    const message = new TextEncoder().encode(messageText);
    expect(ed25519.verify(signature, message, authPublicKey(bundle))).toBe(true);
    const wrongDeviceMessage = new TextEncoder().encode(
      `hypercord:passkey-registration-step-up:v2\u0000user-1\u0000device-b\u0000${challenge}\u0000${credentialHash}\u0000${clientDataHash}\u0000${payloadHash}`,
    );
    expect(ed25519.verify(signature, wrongDeviceMessage, authPublicKey(bundle))).toBe(false);
    const wrongCredentialHash = b64uEncode(sha256(new Uint8Array([9])));
    const substitutedCredentialMessage = new TextEncoder().encode(
      `hypercord:passkey-registration-step-up:v2\u0000user-1\u0000device-a\u0000${challenge}\u0000${wrongCredentialHash}\u0000${clientDataHash}\u0000${payloadHash}`,
    );
    expect(ed25519.verify(signature, substitutedCredentialMessage, authPublicKey(bundle))).toBe(false);
    const wrongPayloadHash = b64uEncode(sha256(new Uint8Array([0xff])));
    const substitutedPayloadMessage = new TextEncoder().encode(
      `hypercord:passkey-registration-step-up:v2\u0000user-1\u0000device-a\u0000${challenge}\u0000${credentialHash}\u0000${clientDataHash}\u0000${wrongPayloadHash}`,
    );
    expect(ed25519.verify(signature, substitutedPayloadMessage, authPublicKey(bundle))).toBe(false);
  });

  it("accepts every server-stored credential descriptor beyond the old arbitrary 128-key cap", () => {
    const allowCredentials = Array.from({ length: 129 }, (_, index) => ({
      type: "public-key",
      id: b64uEncode(new Uint8Array([index + 1])),
    }));
    const options = parsePasskeyRequestOptions(
      { challenge, rpId: "hc.nexxrt.com", allowCredentials },
      "hc.nexxrt.com",
    );
    expect(options.allowCredentials).toHaveLength(129);
  });

  it("fails closed on a mismatched RP ID, missing allow list, invalid credential ID or unsupported algorithm", () => {
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "evil.example", allowCredentials: [{ type: "public-key", id: credentialId }] }, "hc.nexxrt.com")).toThrow(/RP ID/);
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "hc.nexxrt.com", allowCredentials: [] }, "hc.nexxrt.com")).toThrow(/allowCredentials/);
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "hc.nexxrt.com", allowCredentials: [{ type: "public-key", id: "%%%" }] }, "hc.nexxrt.com")).toThrow(/кодирование/);
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "hc.nexxrt.com", allowCredentials: [{ type: "public-key", id: `${credentialId}=` }] }, "hc.nexxrt.com")).toThrow(/дополнение/);
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "hc.nexxrt.com", allowCredentials: [{ type: "public-key", id: "A".repeat(1365) }] }, "hc.nexxrt.com")).toThrow(/кодирование/);
    expect(() => parsePasskeyCreationOptions(creationOptions({ rp: { id: "evil.example", name: "Evil" } }), "hc.nexxrt.com")).toThrow(/RP ID/);
    expect(() => parsePasskeyCreationOptions(creationOptions({ pubKeyCredParams: [{ type: "public-key", alg: -257 }] }), "hc.nexxrt.com")).toThrow(/неподдерживаемый алгоритм/);
  });
});
