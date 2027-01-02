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
import { LEGAL_VERSION } from "@/utils/legal";

type SessionUser = { sub: string; email: string };

type StartResponse = { state: string; auth_url: string };

type PollResponse = {
  status: "pending" | "ok" | "error" | "expired" | "totp_required";
  token?: string;
  challenge?: string;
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
    getCurrentUser()
      .then(setUser)
      .catch(() => setUser(null));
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
    if (res.status === "totp_required" && res.challenge) {
      throw Object.assign(new Error("totp_required"), { challenge: res.challenge as string });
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
export async function getGoogleAuthUrl(opts?: { data?: { mode?: string } }): Promise<string> {
  const start = await request<StartResponse>("/v1/auth/google/start", {
    method: "POST",
    body: JSON.stringify({
      legal_version: opts?.data?.mode === "signup" ? LEGAL_VERSION : undefined,
    }),
  });

  const { Browser } = await import("@capacitor/browser");
  await Browser.open({ url: start.auth_url, presentationStyle: "popover" });

  let token: string;
  try {
    token = await pollForToken(start.state);
  } catch (e: unknown) {
    const challengeValue = (e as { challenge?: unknown })?.challenge;
    const challenge = typeof challengeValue === "string" ? challengeValue : undefined;
    if (e instanceof Error && e.message === "totp_required" && challenge) {
      try {
        localStorage.setItem("fitmentor.totpChallenge", challenge);
      } catch {
        // storage unavailable — code step will be unavailable
      }
      return "/signin?totp=google";
    }
    throw e;
  }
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
  | { ok: true; requiresEmailVerification: true }
  | { ok: false; error: string };

async function apiJson(
  path: string,
  init: { method?: string; body?: unknown; authed?: boolean; timeoutMs?: number } = {},
): Promise<{
  ok: boolean;
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- API JSON boundary; callers narrow fields before use
  data: any;
}> {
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
      signal: AbortSignal.timeout(init.timeoutMs ?? 10000),
    });
    const data = await res.json().catch(() => null);
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: null };
  }
}

function apiErrorMessage(data: unknown, fallback: string): string {
  const record = data as { error?: { message?: unknown } } | null;
  const message = record?.error?.message;
  return typeof message === "string" && message ? message : fallback;
}

function toEmailUser(user: unknown): EmailUser {
  const record = (user ?? {}) as {
    sub?: unknown;
    email?: unknown;
    name?: unknown;
    emailVerified?: unknown;
  };
  return {
    sub: String(record.sub ?? ""),
    email: String(record.email ?? ""),
    name: String(record.name ?? ""),
    emailVerified: Boolean(record.emailVerified),
  };
}

async function emailLoginOrSignup(
  path: string,
  payload: unknown,
  isSignup = false,
): Promise<EmailAuthResult> {
  const res = await apiJson(path, { body: payload });
  if (res.data?.requiresTotp && res.data?.challenge) {
    return { ok: true, requiresTotp: true, challenge: String(res.data.challenge) };
  }
  if (isSignup && res.ok && res.data?.requiresEmailVerification === true) {
    return { ok: true, requiresEmailVerification: true };
  }
  const token = res.data?.token;
  if (!res.ok || !token || !res.data?.user?.sub) {
    return {
      ok: false,
      error: apiErrorMessage(res.data, "Something went wrong. Please try again."),
    };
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
  try {
    const body = await request<{ valid?: boolean }>("/v1/admin/unlock/status", {
      method: "POST",
      body: JSON.stringify({}),
      headers: { "X-Admin-Token": token },
      keepSessionOn401: true,
    });
    if (!body?.valid) {
      try {
        localStorage.removeItem("fitmentor.adminToken");
      } catch {
        // ignore
      }
    }
    return { valid: Boolean(body?.valid) };
  } catch (e) {
    if ((e as { status?: unknown })?.status === 401) {
      try {
        localStorage.removeItem("fitmentor.adminToken");
      } catch {
        // ignore
      }
    }
    return { valid: false };
  }
}

export interface PasskeyMeta {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export async function fetchPasskeys() {
  const res = await apiJson("/v1/user/passkeys", { method: "GET", authed: true });
  if (!res.ok) return { passkeys: [] as PasskeyMeta[] };
  return { passkeys: (res.data?.passkeys ?? []) as PasskeyMeta[] };
}

export async function beginPasskeyRegistration() {
  const res = await apiJson("/v1/user/passkeys/register/begin", { authed: true, body: {} });
  if (!res.ok) {
    return {
      ok: false as const,
      error: apiErrorMessage(res.data, "Could not start passkey setup"),
    };
  }
  return {
    ok: true as const,
    pendingId: String(res.data?.pendingId ?? ""),
    options: res.data?.options,
  };
}

export async function finishPasskeyRegistration(input: {
  data: { pendingId: string; credential: unknown };
}) {
  const res = await apiJson("/v1/user/passkeys/register/finish", {
    authed: true,
    body: input.data,
  });
  if (!res.ok) {
    return {
      ok: false as const,
      error: apiErrorMessage(res.data, "Passkey could not be saved"),
    };
  }
  return { ok: true as const, passkeys: (res.data?.passkeys ?? []) as PasskeyMeta[] };
}

export async function deletePasskey(input: { data: { id: string } }) {
  const res = await apiJson(`/v1/user/passkeys/${encodeURIComponent(input.data.id)}`, {
    method: "DELETE",
    authed: true,
  });
  if (!res.ok) {
    return {
      ok: false as const,
      error: apiErrorMessage(res.data, "Could not remove passkey"),
    };
  }
  return { ok: true as const, passkeys: (res.data?.passkeys ?? []) as PasskeyMeta[] };
}

export async function beginPasskeyLogin(input: { data: { email?: string } }) {
  const res = await apiJson("/v1/auth/passkey/begin", {
    body: { email: input.data.email },
  });
  if (!res.ok) {
    return {
      ok: false as const,
      error: apiErrorMessage(res.data, "Passkey sign-in unavailable"),
    };
  }
  return {
    ok: true as const,
    pendingId: String(res.data?.pendingId ?? ""),
    options: res.data?.options,
    hasPasskeys: Boolean(res.data?.hasPasskeys),
  };
}

export async function finishPasskeyLogin(input: {
  data: { pendingId: string; credential: unknown; challenge?: string };
}): Promise<EmailAuthResult> {
  const res = await apiJson("/v1/auth/passkey/finish", { body: input.data });
  if (res.data?.requiresTotp && res.data?.challenge) {
    return { ok: true, requiresTotp: true, challenge: String(res.data.challenge) };
  }
  const token = res.data?.token;
  if (!res.ok || !token || !res.data?.user?.sub) {
    return { ok: false, error: apiErrorMessage(res.data, "Passkey could not be verified") };
  }
  await setToken(String(token));
  markSessionVerified(true);
  return { ok: true, user: toEmailUser(res.data.user) };
}

export async function recordAttribution(input: { data: { source?: string; refCode?: string } }) {
  const res = await apiJson("/v1/me/attribution", { authed: true, body: input.data });
  return { ok: res.ok };
}

// Web-only Google second-factor pending flow (native uses the poll-based
// totp_required hand-off instead) — stubs so shared routes bundle natively.
export async function getSecondFactorContext(_input: { data: { pendingId: string } }) {
  return null;
}

export async function verifySecondFactorCode(_input: {
  data: { pendingId: string; code?: string; recoveryCode?: string };
}) {
  return { ok: false as const, error: "Not available in the app" };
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

export async function disableTotp(input: { data: { code?: string; recoveryCode?: string } }) {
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
  data: { email: string; password: string; name: string; legalVersion?: string };
}): Promise<EmailAuthResult> {
  const { legalVersion, ...rest } = input.data;
  return emailLoginOrSignup(
    "/v1/auth/email/signup",
    { ...rest, ...(legalVersion === LEGAL_VERSION ? { legal_version: LEGAL_VERSION } : {}) },
    true,
  );
}

export async function verifyEmailToken(input: {
  data: { token: string };
}): Promise<EmailAuthResult> {
  const res = await apiJson("/v1/auth/email/verify", { body: { token: input.data.token } });
  if (!res.ok || !res.data?.sub) {
    return {
      ok: false,
      error: apiErrorMessage(res.data, "This verification link is invalid or expired."),
    };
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

export async function resetEmailPassword(input: { data: { token: string; newPassword: string } }) {
  const res = await apiJson("/v1/auth/email/reset", { body: input.data });
  if (!res.ok) {
    return {
      ok: false as const,
      error: apiErrorMessage(res.data, "This reset link is invalid or expired."),
    };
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
  // Password change bumps the token version; keep this device signed in with
  // the replacement token returned by the API.
  if (res.data?.token) {
    await setToken(String(res.data.token));
    markSessionVerified(true);
  }
  return { ok: true as const };
}

export async function exportAccountData(): Promise<
  { ok: true; data: unknown } | { ok: false; error: string }
> {
  const res = await apiJson("/v1/user/export", {
    method: "GET",
    authed: true,
    timeoutMs: 30_000,
  });
  if (!res.ok) {
    return {
      ok: false,
      error: apiErrorMessage(res.data, "Could not export your data. Please try again."),
    };
  }
  return { ok: true, data: res.data?.data ?? res.data };
}

export async function deleteAccount(input?: {
  data?: { confirm?: string };
}): Promise<{ ok: true } | { ok: false; error: string }> {
  if (input?.data?.confirm !== "DELETE") {
    return { ok: false, error: "Type DELETE to confirm account deletion." };
  }
  const res = await apiJson("/v1/user", {
    method: "DELETE",
    authed: true,
    body: { confirm: "DELETE" },
    timeoutMs: 30_000,
  });
  if (!res.ok) {
    return {
      ok: false,
      error: apiErrorMessage(res.data, "Could not delete your account. Please try again."),
    };
  }
  await setToken(null);
  try {
    localStorage.removeItem("fitmentor.adminToken");
  } catch {
    // storage unavailable
  }
  return { ok: true };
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

async function revokeServerSession(): Promise<void> {
  try {
    await apiJson("/v1/auth/logout", { authed: true, body: {} });
  } catch {
    // best effort — local session is still cleared below
  }
}

export async function clearSession(): Promise<{ ok: true }> {
  await revokeServerSession();
  await setToken(null);
  try {
    localStorage.removeItem("fitmentor.adminToken");
  } catch {
    // ignore
  }
  return { ok: true };
}

export async function forgetDevice(): Promise<{ ok: true }> {
  await revokeServerSession();
  await setToken(null);
  return { ok: true };
}

export function logout() {
  try {
    localStorage.removeItem("fitmentor.habits.v1");
  } catch {
    // ignore
  }
  void clearSession().finally(() => {
    window.location.href = "/signin";
  });
}
