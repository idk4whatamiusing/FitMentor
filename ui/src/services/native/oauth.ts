// Native replacement for `@/utils/oauth`.
//
// The web flow redirects the page through Google and sets an HttpOnly
// cookie. Google blocks embedded WebViews, so the native flow opens the
// system browser and polls the API until the token lands — no deep link
// and no extra OAuth client.
import { useEffect, useState } from "react";
import {
  API_URL,
  decodeToken,
  getToken,
  markSessionVerified,
  request,
  sessionWasVerified,
  setToken,
} from "./http";

type SessionUser = { sub: string; email: string };

type StartResponse = { state: string; auth_url: string };

type PollResponse = {
  status: "pending" | "ok" | "error" | "expired";
  token?: string;
  user?: { name?: string };
  message?: string;
};

const POLL_INTERVAL_MS = 1500;
const POLL_TIMEOUT_MS = 3 * 60 * 1000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function currentUserFromToken(token: string | null): SessionUser | null {
  const claims = decodeToken(token);
  if (!claims?.sub) return null;
  if (claims.exp && claims.exp * 1000 < Date.now()) return null;
  return { sub: claims.sub, email: claims.email ?? "" };
}

/** True when a stored token is still accepted by the API. */
export async function checkSession(): Promise<{ ok: boolean }> {
  const token = await getToken();
  if (!currentUserFromToken(token)) return { ok: false };
  try {
    await request("/v1/auth/me");
    return { ok: true };
  } catch {
    return { ok: false };
  }
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const token = await getToken();
  const user = currentUserFromToken(token);
  if (!user) return null;
  try {
    await request("/v1/auth/me");
    return user;
  } catch {
    return null;
  }
}

export function useAuth() {
  const [user, setUser] = useState<SessionUser | null>(null);
  useEffect(() => {
    getCurrentUser().then(setUser).catch(() => setUser(null));
  }, []);
  return user;
}

async function pollForToken(state: string): Promise<string> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    let res: PollResponse;
    try {
      res = await request<PollResponse>("/v1/auth/google/poll", {
        method: "POST",
        body: JSON.stringify({ state }),
      });
    } catch {
      continue; // transient network failure — keep polling
    }
    if (res.status === "ok" && res.token) return res.token;
    if (res.status === "error") throw new Error(res.message || "Sign-in failed");
    if (res.status === "expired") throw new Error("Sign-in link expired. Try again.");
  }
  throw new Error("Sign-in timed out. Try again.");
}

/**
 * Opens Google in the system browser and waits for the callback.
 *
 * Returns the path to navigate to, so `window.location.href = url` works
 * unchanged in the shared auth screen.
 */
export async function getGoogleAuthUrl(_opts?: {
  data?: { mode?: string };
}): Promise<string> {
  const start = await request<StartResponse>("/v1/auth/google/start", {
    method: "POST",
    body: JSON.stringify({}),
  });

  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url: start.auth_url, presentationStyle: "popover" });

  const token = await pollForToken(start.state);
  await setToken(token);
  return "/home";
}

// ── Email + password auth (native) ─────────────────────────────────────────
// Same server-function names/shapes as the web flow in `@/utils/oauth`
// (aliased to this file in mobile builds); stores the API JWT directly.

export type EmailUser = { sub: string; email: string; name: string; emailVerified: boolean };
export type EmailAuthResult =
  | { ok: true; user: EmailUser }
  | { ok: true; requiresTotp: true; challenge: string }
  | { ok: false; error: string };

async function apiJson(
  path: string,
  init: { method?: string; body?: unknown; authed?: boolean } = {},
): Promise<{ ok: boolean; status: number; data: any }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (init.authed) {
    const token = await getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
  }
  try {
    const res = await fetch(`${API_URL}${path}`, {
      method: init.method ?? "POST",
      headers,
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(10000),
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function apiErrorMessage(data: any, fallback: string): string {
  const message = data?.error?.message;
  return typeof message === "string" && message ? message : fallback;
}

function toEmailUser(user: any): EmailUser {
  return {
    sub: String(user?.sub ?? ""),
    email: String(user?.email ?? ""),
    name: String(user?.name ?? ""),
    emailVerified: Boolean(user?.emailVerified),
  };
}

async function emailLoginOrSignup(path: string, payload: unknown): Promise<EmailAuthResult> {
  const res = await apiJson(path, { body: payload });
  if (res.data?.requiresTotp && res.data?.challenge) {
    return { ok: true, requiresTotp: true, challenge: String(res.data.challenge) };
  }
  const token = res.data?.token;
  if (!res.ok || !token || !res.data?.user?.sub) {
    return { ok: false, error: apiErrorMessage(res.data, "Something went wrong. Please try again.") };
  }
  await setToken(String(token));
  markSessionVerified(true);
  return { ok: true, user: toEmailUser(res.data.user) };
}

export async function verifyEmailTotp(input: {
  data: { code?: string; recoveryCode?: string; challenge: string };
}): Promise<EmailAuthResult> {
  const res = await apiJson("/v1/auth/email/verify-totp", { body: input.data });
  const token = res.data?.token;
  if (!res.ok || !token || !res.data?.user?.sub) {
    return { ok: false, error: apiErrorMessage(res.data, "Invalid code") };
  }
  await setToken(String(token));
  markSessionVerified(true);
  return { ok: true, user: toEmailUser(res.data.user) };
}

export async function checkAdminSession() {
  let token: string | null = null;
  try {
    token = localStorage.getItem("fitmentor.adminToken");
  } catch {
    return { valid: false };
  }
  if (!token) return { valid: false };
  const res = await apiJson("/v1/admin/unlock/status", {
    authed: true,
    body: {},
  });
  return { valid: Boolean(res.data?.valid) };
}

export async function fetchTotpStatus() {
  const res = await apiJson("/v1/user/me", { method: "GET", authed: true });
  if (!res.ok) return { enabled: false };
  return { enabled: Boolean(res.data?.data?.user?.totpEnabled) };
}

export async function setupTotp() {
  const res = await apiJson("/v1/user/2fa/setup", { authed: true, body: {} });
  if (!res.ok) {
    return {
      ok: false as const,
      error: apiErrorMessage(res.data, "Could not start 2FA setup"),
    };
  }
  return {
    ok: true as const,
    secret: String(res.data?.secret ?? ""),
    otpauthUrl: String(res.data?.otpauthUrl ?? ""),
  };
}

export async function enableTotp(input: { data: { code: string } }) {
  const res = await apiJson("/v1/user/2fa/enable", {
    authed: true,
    body: { code: input.data.code },
  });
  if (!res.ok) {
    return { ok: false as const, error: apiErrorMessage(res.data, "Invalid code") };
  }
  return { ok: true as const, recoveryCodes: (res.data?.recoveryCodes ?? []) as string[] };
}

export async function disableTotp(input: {
  data: { code?: string; recoveryCode?: string };
}) {
  const res = await apiJson("/v1/user/2fa/disable", { authed: true, body: input.data });
  if (!res.ok) {
    return { ok: false as const, error: apiErrorMessage(res.data, "Invalid code") };
  }
  return { ok: true as const };
}

export async function signInWithEmail(input: {
  data: { email: string; password: string };
}): Promise<EmailAuthResult> {
  return emailLoginOrSignup("/v1/auth/email/login", input.data);
}

export async function signUpWithEmail(input: {
  data: { email: string; password: string; name: string };
}): Promise<EmailAuthResult> {
  return emailLoginOrSignup("/v1/auth/email/signup", input.data);
}

export async function verifyEmailToken(input: { data: { token: string } }): Promise<EmailAuthResult> {
  const res = await apiJson("/v1/auth/email/verify", { body: { token: input.data.token } });
  if (!res.ok || !res.data?.sub) {
    return { ok: false, error: apiErrorMessage(res.data, "This verification link is invalid or expired.") };
  }
  if (res.data.token) {
    await setToken(String(res.data.token));
    markSessionVerified(true);
  }
  return {
    ok: true,
    user: {
      sub: String(res.data.sub),
      email: String(res.data.email ?? ""),
      name: String(res.data.name ?? ""),
      emailVerified: true,
    },
  };
}

export async function requestPasswordReset(input: { data: { email: string } }) {
  const res = await apiJson("/v1/auth/email/request-reset", { body: { email: input.data.email } });
  if (!res.ok && res.status !== 200) {
    return { ok: false as const, error: "Could not send the email right now. Please try again." };
  }
  return { ok: true as const };
}

export async function resetEmailPassword(input: {
  data: { token: string; newPassword: string };
}) {
  const res = await apiJson("/v1/auth/email/reset", { body: input.data });
  if (!res.ok) {
    return { ok: false as const, error: apiErrorMessage(res.data, "This reset link is invalid or expired.") };
  }
  return { ok: true as const };
}

export async function setUserPassword(input: {
  data: { currentPassword?: string; newPassword: string };
}) {
  const res = await apiJson("/v1/user/password", { method: "PUT", authed: true, body: input.data });
  if (!res.ok) {
    return { ok: false as const, error: apiErrorMessage(res.data, "Could not save the password.") };
  }
  return { ok: true as const };
}

export async function resendVerification() {
  const res = await apiJson("/v1/auth/email/resend-verification", { authed: true, body: {} });
  if (!res.ok) {
    return { ok: false as const, error: apiErrorMessage(res.data, "Could not resend the email.") };
  }
  return { ok: true as const };
}

export async function fetchEmailStatus() {
  const res = await apiJson("/v1/auth/me", { method: "GET", authed: true });
  if (!res.ok) return { ok: false as const, verified: true };
  return { ok: true as const, verified: Boolean(res.data?.user?.emailVerified) };
}

/** Verifies the token once per app run; used by route guards. */
export async function ensureSession(): Promise<boolean> {
  if (sessionWasVerified()) return true;
  const { ok } = await checkSession();
  if (ok) markSessionVerified(true);
  return ok;
}

/** Unused on native: the start/poll flow replaces the code exchange. */
export async function exchangeGoogleCode(_data?: unknown): Promise<never> {
  throw new Error("Code exchange is not used in the native app");
}

export async function clearSession(): Promise<{ ok: true }> {
  await setToken(null);
  return { ok: true };
}

export async function forgetDevice(): Promise<{ ok: true }> {
  await setToken(null);
  return { ok: true };
}

export function logout() {
  try {
    localStorage.removeItem("fitmentor.habits.v1");
  } catch {
    // ignore
  }
  void setToken(null);
  window.location.href = "/signin";
}
