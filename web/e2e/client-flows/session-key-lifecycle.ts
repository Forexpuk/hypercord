import type { useAuthSession } from "../../src/hooks/useAuthSession";
import type { SessionData } from "../../src/lib/app-types";
import { b64uEncode, generateBundle, identityPublicKey, randomBytes, sealRoomKey } from "../../src/lib/crypto";

type Auth = ReturnType<typeof useAuthSession>;
type Activate = (session: SessionData | null) => Promise<void>;
type Wait = (check: () => boolean | Promise<boolean>, label: string) => Promise<void>;

function requireCase(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

const fixturePath = "/__fixture/key-lifecycle/";

async function state() {
  const res = await fetch(fixturePath + "state");
  requireCase(res.ok, "fixture state unavailable");
  return await res.json() as { keys: number; bundles: number; pendingKeys: boolean; pendingBundle: boolean };
}

async function release(action: "keys" | "bundle", body: object) {
  const res = await fetch(fixturePath + action, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  requireCase(res.ok, "fixture release failed: " + action);
}

function fixtureSession(id: string): SessionData {
  return {
    token: "fixture-keys-" + id, userId: id, username: id, role: "member",
    deviceId: "fixture-device-" + id, kekB64: b64uEncode(randomBytes(32)), bundleVersion: 1,
    bundle: generateBundle(),
  };
}

export async function runSessionKeyLifecycle(
  getAuth: () => Auth,
  activate: Activate,
  until: Wait,
): Promise<string[]> {
  const checks: string[] = [];
  const a = fixtureSession("keys-a");
  const b = fixtureSession("keys-b");
  const key = randomBytes(32);
  const grant = { keys: [{ epoch: 1, granted_by: a.userId, encrypted_room_key: sealRoomKey(key, identityPublicKey(a.bundle)) }] };
  const seed = randomBytes(64);
  const persisted = () => JSON.parse(localStorage.getItem("hc_web_session") || "null") as SessionData | null;
  const assertSession = (expected: SessionData | null, label: string) => {
    requireCase(getAuth().sessionRef.current === expected, label + ": session reference changed");
    requireCase(JSON.stringify(persisted()) === JSON.stringify(expected), label + ": persisted session changed");
  };

  // A real key grant, decrypted by the production hook, must not resurrect
  // a session after a local logout.
  await activate(a);
  let oldSyncDone = false;
  const oldSync = getAuth().syncRoomKeys(a).finally(() => { oldSyncDone = true; });
  await until(async () => (await state()).pendingKeys, "room-key request");
  const before = (await state()).bundles;
  await activate(null);
  await release("keys", grant);
  // If the original hook sends a stale bundle update, release its response
  // so the test fails at the state assertion rather than hanging.
  await until(async () => {
    if ((await state()).pendingBundle) await release("bundle", {});
    return oldSyncDone;
  }, "stale key sync completion");
  await oldSync;
  assertSession(null, "room-key sync after logout");
  requireCase((await state()).bundles === before, "stale room-key bundle was sent");
  checks.push("stale-room-keys-logout");

  await activate(a);
  const replacedSync = getAuth().syncRoomKeys(a);
  await until(async () => (await state()).pendingKeys, "replacement room-key request");
  await activate(b);
  await release("keys", grant);
  await replacedSync;
  assertSession(b, "room-key sync after replacement");
  requireCase((await state()).bundles === before, "replacement room-key bundle was sent");
  checks.push("stale-room-keys-replacement");

  await activate(a);
  const reusedSync = getAuth().syncRoomKeys(a);
  await until(async () => (await state()).pendingKeys, "previous-generation room-key request");
  await activate(null);
  await activate(a);
  await release("keys", grant);
  await reusedSync;
  assertSession(a, "room-key sync after same-token login");
  requireCase((await state()).bundles === before, "previous-generation room-key bundle was sent");
  checks.push("stale-room-keys-reused-token");

  await activate(b);
  const staleAdmission = (await state()).keys;
  await getAuth().syncRoomKeys(a);
  requireCase((await state()).keys === staleAdmission, "stale room-key sync started network request");
  checks.push("stale-room-keys-admission");

  await activate(a);
  const goodSync = getAuth().syncRoomKeys(a);
  await until(async () => (await state()).pendingKeys, "current room-key request");
  await release("keys", grant);
  await until(async () => (await state()).pendingBundle, "current room-key bundle write");
  await release("bundle", {});
  await goodSync;
  const withKey = getAuth().sessionRef.current!;
  requireCase(withKey.bundle.room_keys["1"] === b64uEncode(key), "current room key missing");
  assertSession(withKey, "current room-key sync");
  checks.push("current-room-keys-persist");

  const save = () => getAuth().handleSavePqcSeed(seed).then(
    () => "ok",
    (error: unknown) => error instanceof Error ? error.message : "unexpected rejection",
  );
  const staleError = "Сессия изменилась во время сохранения PQC-ключа.";
  let saving = save();
  await until(async () => (await state()).pendingBundle, "PQC bundle write");
  await activate(null);
  await release("bundle", {});
  requireCase(await saving === staleError, "stale PQC save reported success");
  assertSession(null, "PQC save after logout");
  checks.push("stale-pqc-save-logout");

  await activate(a);
  saving = save();
  await until(async () => (await state()).pendingBundle, "replacement PQC bundle write");
  await activate(b);
  await release("bundle", {});
  requireCase(await saving === staleError, "replaced PQC save reported success");
  assertSession(b, "PQC save after replacement");
  checks.push("stale-pqc-save-replacement");

  saving = save();
  await until(async () => (await state()).pendingBundle, "reused authority PQC write");
  await activate(null);
  await activate(b);
  await release("bundle", {});
  requireCase(await saving === staleError, "previous-generation PQC save reported success");
  assertSession(b, "PQC save after same-token login");
  checks.push("stale-pqc-save-reused-token");

  saving = save();
  await until(async () => (await state()).pendingBundle, "current PQC bundle write");
  await release("bundle", {});
  requireCase(await saving === "ok", "current PQC save failed");
  const saved = getAuth().sessionRef.current!;
  requireCase(saved.bundle.mlkem_seed === b64uEncode(seed), "current PQC seed missing");
  assertSession(saved, "current PQC save");
  checks.push("current-pqc-save-persists");
  await activate(null);
  return checks;
}
