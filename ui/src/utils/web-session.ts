import { getCookie, setResponseHeader } from "@tanstack/react-start/server";
import { getEnv } from "@/utils/env";
import { SESSION_COOKIE } from "@/utils/session-token";

// The API issues and signs the session JWT. The web server only stores it in
// an HttpOnly cookie; the cookie lifetime matches the historical 7-day web
// session even though the API token itself may be valid longer.
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;
const COOKIE_FLAGS = `Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}`;

export function setSessionCookie(token: string) {
  setResponseHeader("Set-Cookie", `${SESSION_COOKIE}=${token}; ${COOKIE_FLAGS}`);
}

export function clearSessionCookie() {
  setResponseHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
  );
}

export function getSessionToken(): string | null {
  const value = getCookie(SESSION_COOKIE);
  return value && value.trim() ? value : null;
}

export function apiBaseUrl(): string {
  return getEnv("API_URL").replace(/\/+$/, "");
}

export function bearerHeaders(
  token: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "X-Platform": "web",
    ...extra,
  };
}

export type WebSessionUser = {
  sub: string;
  email: string;
  name?: string;
  emailVerified?: boolean;
};

/**
 * Ask the API who owns this token. The API checks signature, expiry, account
 * existence and token version, so revoked/deleted/password-changed sessions
 * fail closed here just like they do on mobile.
 */
export async function fetchCurrentUser(
  token: string | null = getSessionToken(),
): Promise<WebSessionUser | null> {
  if (!token) return null;
  const base = apiBaseUrl();
  if (!base) return null;
  try {
    const res = await fetch(`${base}/v1/auth/me`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as {
      user?: { sub?: unknown; email?: unknown; name?: unknown; emailVerified?: unknown };
    } | null;
    const user = data?.user;
    if (typeof user?.sub !== "string" || typeof user?.email !== "string") return null;
    return {
      sub: user.sub,
      email: user.email,
      name: typeof user.name === "string" ? user.name : undefined,
      emailVerified: Boolean(user.emailVerified),
    };
  } catch {
    return null;
  }
}
