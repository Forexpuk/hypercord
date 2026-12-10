import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { b64uEncode, type UserKeyBundle } from "./crypto";
import { decryptMessageAny, generateMLKEM1024Keypair, unsealRoomKeyAny, unsealRoomKeyHybridV2 } from "./pqc-crypto";

// The same public synthetic fixture is read by the Go and TypeScript suites.
interface WireMessage { ciphertext: string; nonce: string }
interface WireFixture { seal_v2: string; message_v1: WireMessage; message_v3: WireMessage }
const fixtures = JSON.parse(readFileSync(new URL("../../../server/internal/e2ee/testdata/pqc-wire-interop.json", import.meta.url), "utf8")) as Record<string, WireFixture>;
const room = Uint8Array.from({ length: 32 }, (_, i) => i);
const identity = Uint8Array.from({ length: 32 }, (_, i) => 0x20 + i);
const seed = Uint8Array.from({ length: 64 }, (_, i) => 0x10 + i);
const bundle: UserKeyBundle = { v: 2, auth_seed: "", identity_seed: b64uEncode(identity), mlkem_seed: b64uEncode(seed), room_keys: {} };
const expected = {
  text: "HyperCord: 日本語 · 🔐 " + "a".repeat(260),
  sequence: 7,
  tags: ["compatibility", "fixture"],
  detail: { ok: true },
};

describe("PQC wire interoperability fixtures", () => {
  it("includes exactly the Go and Web producers", () => {
    expect(Object.keys(fixtures).sort()).toEqual(["go", "web"]);
  });
  for (const producer of ["go", "web"] as const) {
    it(`reads ${producer} hybrid room-key envelopes using seed, expanded key and dispatch`, async () => {
      const fixture = fixtures[producer];
      expect(await unsealRoomKeyHybridV2(fixture.seal_v2, identity, seed)).toEqual(room);
      expect(await unsealRoomKeyHybridV2(fixture.seal_v2, identity, generateMLKEM1024Keypair(seed).secretKey)).toEqual(room);
      expect(await unsealRoomKeyAny(fixture.seal_v2, bundle)).toEqual(room);
    });
    for (const version of ["message_v1", "message_v3"] as const) {
      it(`reads ${producer} ${version} with the complete original Unicode payload`, async () => {
        const { ciphertext, nonce } = fixtures[producer][version];
        expect(await decryptMessageAny(room, "wire-fixture", `device-${producer}`, 7, ciphertext, nonce)).toEqual(expected);
      });
    }
  }
});
