import type { SessionData } from "./app-types";

type Authority = Pick<SessionData, "token" | "userId" | "deviceId">;

/** Bundle/profile updates do not establish a new authentication authority. */
export function sameSessionAuthority(a: Authority | null, b: Authority | null): boolean {
  if (!a || !b) return a === b;
  return a.token === b.token && a.userId === b.userId && a.deviceId === b.deviceId;
}

/** An unauthorized response can invalidate only the authority that sent it. */
export function isCurrentSessionRequest(
  token: string | undefined,
  requestGeneration: number,
  current: Authority | null,
  currentGeneration: number,
): boolean {
  return Boolean(token && current?.token === token && requestGeneration === currentGeneration);
}
