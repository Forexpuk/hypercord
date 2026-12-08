import type { useAuthSession } from "../../src/hooks/useAuthSession";
import type { SessionData } from "../../src/lib/app-types";
import { b64uEncode, randomBytes } from "../../src/lib/crypto";

type Auth = ReturnType<typeof useAuthSession>;

function check(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

const path = "/__fixture/logout/";

async function state() {
  const response = await fetch(path + "state");
  check(response.ok, "logout fixture state unavailable");
  return await response.json() as { count: number; pending: boolean; authorization: string };
}

async function release(status: "200" | "401" | "503" | "disconnect") {
  const response = await fetch(path + "release/" + status, { method: "POST" });
  check(response.status === 204, "logout fixture release failed");
}

export async function runSessionLogout(
  getAuth: () => Auth,
  activate: (session: SessionData | null) => Promise<void>,
  until: (check: () => boolean | Promise<boolean>, label: string) => Promise<void>,
  cleanupCount: () => number,
  a: SessionData,
  b: SessionData,
): Promise<string[]> {
  const checks: string[] = [];
  const stored = () => JSON.parse(localStorage.getItem("hc_web_session") || "null");
  const assertSession = (expected: SessionData | null, label: string) => {
    check(getAuth().sessionRef.current === expected, label + ": reference");
    check(JSON.stringify(stored()) === JSON.stringify(expected), label + ": storage");
  };
  const withKey = { ...a, bundle: { ...a.bundle, room_keys: { "1": b64uEncode(randomBytes(32)) } } };

  await activate(withKey);
  check(getAuth().currentRoomKeyRef.current?.epoch === 1, "room-key fixture missing");
  const before = cleanupCount();
  const requests = (await state()).count;
  const logout = getAuth().handleLogout();
  assertSession(null, "immediate logout");
  check(getAuth().currentRoomKeyRef.current === null, "room-key reference survived logout");
  check(cleanupCount() === before + 1, "cleanup did not run synchronously");
  await until(async () => (await state()).pending, "logout request arrived");
  check((await state()).authorization === "Bearer " + a.token, "logout used the wrong credential");
  await until(() => document.querySelector("[data-testid=session-authority]")?.textContent === "none", "local logout render");
  await getAuth().handleLogout();
  check((await state()).count === requests + 1, "duplicate logout request");
  check(cleanupCount() === before + 1, "duplicate logout cleanup");
  await activate(b);
  await release("200");
  await logout;
  assertSession(b, "late successful logout");
  check(cleanupCount() === before + 1, "late logout repeated cleanup");
  checks.push("logout-immediate-and-idempotent", "late-logout-success-preserves-replacement");

  for (const status of ["401", "503", "disconnect"] as const) {
    await activate(a);
    const count = cleanupCount();
    let finished = false;
    const revocation = getAuth().handleLogout().finally(() => { finished = true; });
    assertSession(null, "local logout " + status);
    await until(async () => (await state()).pending, "logout request " + status);
    // Reuse the synthetic token in a new local generation for the 401
    // case; the real server's device-wide revocation semantics are separate.
    const replacement = status === "401" ? a : b;
    await activate(replacement);
    await release(status);
    await until(() => finished, "logout transport completion " + status);
    await revocation;
    assertSession(replacement, "late logout " + status);
    check(cleanupCount() === count + 1, "late logout repeated cleanup " + status);
    checks.push("late-logout-" + status + "-preserves-replacement");
  }
  await activate(null);
  return checks;
}
