import { x25519 } from "@noble/curves/ed25519.js";
import { b64uDecode, b64uEncode, encryptMessage } from "../../src/lib/crypto";
import { decryptMessageAny, encryptMessageV3, generateMLKEM1024Keypair, sealRoomKeyHybridV2, unsealRoomKeyHybridV2 } from "../../src/lib/pqc-crypto";

interface WireMessage { ciphertext: string; nonce: string }
export interface WireFixture { seal_v2: string; message_v1: WireMessage; message_v3: WireMessage }

// This runs in Firefox with native Web Crypto, not in the Node test runtime.
export async function runCryptoWireExchange(): Promise<{ checks: string[]; response: WireFixture }> {
  const room = Uint8Array.from({ length: 32 }, (_, i) => i);
  const identity = Uint8Array.from({ length: 32 }, (_, i) => 0x20 + i);
  const seed = Uint8Array.from({ length: 64 }, (_, i) => 0x10 + i);
  const expected = { text: "HyperCord: 日本語 · 🔐 " + "a".repeat(260), sequence: 7, tags: ["compatibility", "fixture"], detail: { ok: true } };
  const res = await fetch("/crypto-wire-go.json", { cache: "no-store" });
  if (!res.ok) throw new Error("Go crypto fixture missing");
  const fixture = await res.json() as WireFixture;
  const recovered = await unsealRoomKeyHybridV2(fixture.seal_v2, identity, seed);
  if (b64uEncode(recovered) !== b64uEncode(room)) throw new Error("Go hybrid envelope did not recover the original key");
  const checks = ["crypto-wire-go-hybrid-browser-read"];
  for (const version of ["message_v1", "message_v3"] as const) {
    const { ciphertext, nonce } = fixture[version];
    if (b64uDecode(nonce).length !== (version === "message_v1" ? 24 : 12)) throw new Error("Unexpected Go message format");
    const body = await decryptMessageAny(recovered, "wire-fixture", "device-go", 7, ciphertext, nonce);
    if (Object.keys(body).length !== 4 || body.text !== expected.text || body.sequence !== 7
      || JSON.stringify(body.tags) !== JSON.stringify(expected.tags) || JSON.stringify(body.detail) !== JSON.stringify(expected.detail)) {
      throw new Error(`Go ${version} did not recover the exact message body`);
    }
    checks.push(`crypto-wire-go-${version}-browser-read`);
  }
  const response = {
    seal_v2: await sealRoomKeyHybridV2(recovered, x25519.getPublicKey(identity), generateMLKEM1024Keypair(seed).publicKey),
    message_v1: encryptMessage(recovered, "wire-fixture", "device-browser", 7, expected),
    message_v3: await encryptMessageV3(recovered, "wire-fixture", "device-browser", 7, expected),
  };
  return { checks, response };
}
