import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  authPublicKey,
  b64uDecode,
  b64uEncode,
  identityPublicKey,
  signAccountKeyRecord,
  signBotAccountKeyRecord,
  verifyAccountKeyRecord,
  verifyBotAccountKeyRecord,
  type UserKeyBundle,
} from "./crypto";

interface AccountKeyRecordInteropFixture {
  auth_seed: string;
  auth_pubkey: string;
  account_user_id: string;
  account_identity_seed: string;
  account_identity_pubkey: string;
  account_generation: number;
  account_signature: string;
  account_generation2_generation: number;
  account_generation2_pqc_pubkey: string;
  account_generation2_signature: string;
  bot_owner_user_id: string;
  bot_user_id: string;
  bot_identity_seed: string;
  bot_identity_pubkey: string;
  bot_generation: number;
  bot_signature: string;
}

const fixture = JSON.parse(readFileSync(
  new URL("../../../server/internal/e2ee/testdata/account-key-record-interop.json", import.meta.url),
  "utf8",
)) as AccountKeyRecordInteropFixture;

describe("Go/TypeScript account-key-record interoperability", () => {
  it("reproduces and verifies the Go human account signature byte-for-byte", () => {
    const bundle: UserKeyBundle = {
      v: 2,
      auth_seed: fixture.auth_seed,
      identity_seed: fixture.account_identity_seed,
      mlkem_seed: "",
      room_keys: {},
    };
    const authPub = authPublicKey(bundle);
    const identityPub = identityPublicKey(bundle);
    expect(b64uEncode(authPub)).toBe(fixture.auth_pubkey);
    expect(b64uEncode(identityPub)).toBe(fixture.account_identity_pubkey);
    expect(signAccountKeyRecord(bundle, fixture.account_user_id, fixture.account_generation, identityPub))
      .toBe(fixture.account_signature);
    expect(verifyAccountKeyRecord(
      fixture.account_user_id,
      fixture.account_generation,
      identityPub,
      undefined,
      fixture.account_signature,
      authPub,
    )).toBe(true);
    const generation2PqcPub = b64uDecode(fixture.account_generation2_pqc_pubkey);
    expect(signAccountKeyRecord(bundle, fixture.account_user_id, fixture.account_generation2_generation, identityPub, generation2PqcPub))
      .toBe(fixture.account_generation2_signature);
    expect(verifyAccountKeyRecord(
      fixture.account_user_id,
      fixture.account_generation2_generation,
      identityPub,
      generation2PqcPub,
      fixture.account_generation2_signature,
      authPub,
    )).toBe(true);
  });

  it("reproduces and verifies the Go owner-signed bot attestation byte-for-byte", () => {
    const ownerBundle: UserKeyBundle = {
      v: 2,
      auth_seed: fixture.auth_seed,
      identity_seed: fixture.account_identity_seed,
      mlkem_seed: "",
      room_keys: {},
    };
    const botIdentityPub = b64uDecode(fixture.bot_identity_pubkey);
    expect(b64uEncode(identityPublicKey({ ...ownerBundle, identity_seed: fixture.bot_identity_seed })))
      .toBe(fixture.bot_identity_pubkey);
    expect(signBotAccountKeyRecord(
      ownerBundle,
      fixture.bot_user_id,
      fixture.bot_owner_user_id,
      fixture.bot_generation,
      botIdentityPub,
    )).toBe(fixture.bot_signature);
    expect(verifyBotAccountKeyRecord(
      fixture.bot_user_id,
      fixture.bot_owner_user_id,
      fixture.bot_generation,
      botIdentityPub,
      undefined,
      fixture.bot_signature,
      authPublicKey(ownerBundle),
    )).toBe(true);
  });
});
