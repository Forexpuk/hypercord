import { useEffect, useRef } from "react";
import { useAuthSession } from "../../src/hooks/useAuthSession";
import type { SessionData } from "../../src/lib/app-types";
import { runSessionKeyLifecycle } from "./session-key-lifecycle";
import { runSessionLogout } from "./session-logout";

function fixtureSession(id: string): SessionData {
  return {
    token: "fixture-token-" + id, userId: id, username: id, role: "member",
    deviceId: "fixture-device-" + id, kekB64: "", bundleVersion: 1,
    bundle: { v: 1, auth_seed: "", identity_seed: "", room_keys: {} },
  };
}

async function until(check: () => boolean | Promise<boolean>, label: string) {
  const end = Date.now() + 5000;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  throw new Error("Timed out: " + label);
}

function requireCase(condition: unknown, label: string): asserts condition {
  if (!condition) throw new Error(label);
}

export function SessionAuthorityFixture({ register }: {
  register: (run: () => Promise<string[]>) => void;
}) {
  const cleanups = useRef(0);
  const auth = useAuthSession({
    onChannelFromBroadcast: () => {},
    onInitialChannelRestored: () => {},
    onLogoutCleanup: () => { cleanups.current++; },
  });
  const authRef = useRef(auth);
  authRef.current = auth;

  useEffect(() => {
    register(async () => {
      const checks: string[] = [];
      const a = fixtureSession("fixture-a");
      const b = fixtureSession("fixture-b");
      const persisted = () => JSON.parse(localStorage.getItem("hc_web_session") || "null")?.userId ?? null;
      const rendered = () => document.querySelector("[data-testid=session-authority]")?.textContent ?? "";
      const activate = async (value: SessionData | null) => {
        authRef.current.persistSession(value);
        await until(() => rendered() === (value?.userId ?? "none"), "session render");
      };
      const held = async (id: string, token?: string) => {
        const path = "/__fixture/session/" + id;
        const outcome = authRef.current.apiFetch(path + "/hold", {}, token).then(
          () => { throw new Error("expected HTTP 401"); },
          (error: unknown) => error as { status?: number },
        );
        await until(async () => {
          const res = await fetch(path + "/pending");
          return res.ok && (await res.json()).pending === true;
        }, "HTTP request received");
        return async () => {
          const res = await fetch(path + "/release", { method: "POST" });
          requireCase(res.ok, "fixture release failed");
          requireCase((await outcome).status === 401, "HTTP error must reach original caller");
        };
      };
      const unchanged = (expected: SessionData, before: number, label: string) => {
        requireCase(authRef.current.sessionRef.current?.token === expected.token, label + ": active token changed");
        requireCase(persisted() === expected.userId, label + ": persisted session changed");
        requireCase(cleanups.current === before, label + ": cleanup ran");
      };

      await activate(a);
      let release = await held("stale");
      await activate(b);
      let before = cleanups.current;
      await release();
      unchanged(b, before, "stale 401 after replacement");
      checks.push("stale-401-preserves-replacement");

      release = await held("anonymous", "");
      before = cleanups.current;
      await release();
      unchanged(b, before, "anonymous 401");
      checks.push("anonymous-401-preserves-session");

      release = await held("foreign", a.token);
      before = cleanups.current;
      await release();
      unchanged(b, before, "foreign-token 401");
      checks.push("foreign-401-preserves-session");

      release = await held("reused");
      await activate(null);
      await activate(b);
      before = cleanups.current;
      await release();
      unchanged(b, before, "prior generation with reused token");
      checks.push("prior-generation-401-preserves-session");

      release = await held("current");
      // A bundle/profile-only update must not suppress a current session 401.
      await activate({ ...b, username: "updated-fixture" });
      before = cleanups.current;
      await release();
      await until(() => rendered() === "none", "current 401 logged out");
      requireCase(authRef.current.sessionRef.current === null && persisted() === null, "current 401 did not clear session");
      requireCase(cleanups.current === before + 1, "current 401 cleanup count");
      checks.push("current-401-clears-session");
      checks.push(...await runSessionKeyLifecycle(() => authRef.current, activate, until));
      checks.push(...await runSessionLogout(() => authRef.current, activate, until, () => cleanups.current, a, b));
      return checks;
    });
  }, [register]);

  return <output data-testid="session-authority">{auth.session?.userId ?? "none"}</output>;
}
