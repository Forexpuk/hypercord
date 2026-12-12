import { describe, expect, it } from "vitest";
import { b64uEncode } from "@/lib/crypto";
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

  it("fails closed on a mismatched RP ID, missing allow list, invalid credential ID or unsupported algorithm", () => {
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "evil.example", allowCredentials: [{ type: "public-key", id: credentialId }] }, "hc.nexxrt.com")).toThrow(/RP ID/);
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "hc.nexxrt.com", allowCredentials: [] }, "hc.nexxrt.com")).toThrow(/allowCredentials/);
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "hc.nexxrt.com", allowCredentials: [{ type: "public-key", id: "%%%" }] }, "hc.nexxrt.com")).toThrow(/кодирование/);
    expect(() => parsePasskeyRequestOptions({ challenge, rpId: "hc.nexxrt.com", allowCredentials: [{ type: "public-key", id: `${credentialId}=` }] }, "hc.nexxrt.com")).toThrow(/кодирование/);
    expect(() => parsePasskeyCreationOptions(creationOptions({ rp: { id: "evil.example", name: "Evil" } }), "hc.nexxrt.com")).toThrow(/RP ID/);
    expect(() => parsePasskeyCreationOptions(creationOptions({ pubKeyCredParams: [{ type: "public-key", alg: -257 }] }), "hc.nexxrt.com")).toThrow(/неподдерживаемый алгоритм/);
  });
});
