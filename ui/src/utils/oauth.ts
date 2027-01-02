import { createServerFn } from "@tanstack/react-start";
import { getCookie, setResponseHeader } from "@tanstack/react-start/server";
import {
  getSession,
  createSession,
  deleteSession,
  extractSessionId,
  resolveSessionFromToken,
  putPendingSecondFactor,
  getPendingSecondFactor,
  deletePendingSecondFactor,
  getPendingSecondFactorChallenge,
  putPendingSecondFactorChallenge,
  deletePendingSecondFactorChallenge,
  putOAuthState,
  consumeOAuthState,
  revokeUserSessions,
} from "@/utils/session";
import { getEnv } from "@/utils/env";
import { useState, useEffect } from "react";

type Provider = "google";

interface ProviderUser {
  id: string;
  name: string;
  email?: string;
}

interface ProviderConfig {
  clientIdEnv: string;
  clientSecretEnv: string;
  scope: string;
  callbackPath: string;
  authUrl: string;
  tokenUrl: string;
  subPrefix: string;
  emailFallback: string;
  exchangeToken: (
    code: string,
    redirectUri: string,
    clientId: string,
    clientSecret: string,
    codeVerifier: string,
  ) => Promise<{ accessToken: string; user: ProviderUser }>;
}

const SESSION_COOKIE = "fitmentor_session";
const SESSION_MAX_AGE = 60 * 60 * 24 * 7;
const COOKIE_FLAGS = `Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_MAX_AGE}`;

function setSessionCookie(sid: string) {
  setResponseHeader("Set-Cookie", `${SESSION_COOKIE}=${sid}; ${COOKIE_FLAGS}`);
}

function clearSessionCookie() {
  setResponseHeader("Set-Cookie", `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);
}

function getAppUrl(): string {
  return getEnv("APP_URL") || "https://app.fitmentor.gt.tc";
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64UrlEncodeBytes(new Uint8Array(digest));
}

async function verifyGoogleIdToken(
  idToken: string,
  clientId: string,
): Promise<ProviderUser & { email: string; emailVerified: boolean }> {
  const tokeninfoUrl =
    getEnv("GOOGLE_TOKENINFO_URL") || "https://oauth2.googleapis.com/tokeninfo";
  const res = await fetch(`${tokeninfoUrl}?id_token=${encodeURIComponent(idToken)}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error("id_token_invalid");
  const claims = (await res.json()) as Record<string, unknown>;
  const issuer = String(claims.iss ?? "");
  if (issuer !== "accounts.google.com" && issuer !== "https://accounts.google.com") {
    throw new Error("id_token_invalid");
  }
  const audiences = Array.isArray(claims.aud)
    ? claims.aud.map(String)
    : [String(claims.aud ?? "")];
  if (!audiences.includes(clientId)) throw new Error("id_token_invalid");
  const exp = Number(claims.exp ?? 0);
  if (!Number.isFinite(exp) || exp * 1000 <= Date.now()) throw new Error("id_token_invalid");
  const emailVerified =
    claims.email_verified === true || String(claims.email_verified ?? "").toLowerCase() === "true";
  const sub = String(claims.sub ?? "");
  const email = String(claims.email ?? "").trim();
  if (!emailVerified || !sub || !email) throw new Error("id_token_invalid");
  return {
    id: sub,
    name: String(claims.name || claims.given_name || ""),
    email,
    emailVerified: true,
  };
}

const providers: Record<Provider, ProviderConfig> = {
  google: {
    clientIdEnv: "GOOGLE_CLIENT_ID",
    clientSecretEnv: "GOOGLE_CLIENT_SECRET",
    scope: "openid email profile",
    callbackPath: "/auth/google/callback",
    authUrl: "https://accounts.google.com/o/oauth2/v2/auth",
    tokenUrl: "https://oauth2.googleapis.com/token",
    subPrefix: "google",
    emailFallback: "google",
    exchangeToken: async (code, redirectUri, clientId, clientSecret, codeVerifier) => {
      if (!clientId || !clientSecret) throw new Error("google_not_configured");
      const res = await fetch("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: clientId,
          client_secret: clientSecret,
          grant_type: "authorization_code",
          code,
          redirect_uri: redirectUri,
          code_verifier: codeVerifier,
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) throw new Error("token_exchange_failed");
      const data = (await res.json()) as { access_token?: string; id_token?: string };
      if (!data.id_token) throw new Error("id_token_missing");
      const user = await verifyGoogleIdToken(data.id_token, clientId);
      return {
        accessToken: data.access_token || "",
        user,
      } as { accessToken: string; user: ProviderUser };
    },
  },
};

async function buildAuthUrl(provider: Provider, mode?: string): Promise<string> {
  const cfg = providers[provider];
  const clientId = getEnv(cfg.clientIdEnv);
  if (!clientId) throw new Error("google_not_configured");
  const appUrl = getAppUrl();
  const redirectUri = `${appUrl.replace(/\/+$/, "")}${cfg.callbackPath}`;
  const modeValue = mode === "signup" ? "signup" : "signin";
  const random = `${crypto.randomUUID().replace(/-/g, "")}${crypto.randomUUID().replace(/-/g, "")}`;
  const state = `${modeValue}.${random}`;
  const codeVerifier = base64UrlEncodeBytes(crypto.getRandomValues(new Uint8Array(32)));
  const stateSaved = await putOAuthState(state, {
    provider,
    mode: modeValue,
    codeVerifier,
  });
  if (!stateSaved) throw new Error("oauth_state_unavailable");

  const url = new URL(cfg.authUrl);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", cfg.scope);
  url.searchParams.set("state", state);
  if (provider === "google") {
    url.searchParams.set("code_challenge", await pkceChallenge(codeVerifier));
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("prompt", "select_account");
  }
  return url.toString();
}

const codec = (d: { code: string; state: string }) => d;

function getClientIp(): string {
  try {
    const key = Symbol.for("tanstack-start:event-storage");
    const store = (globalThis as any)[key]?.getStore?.();
    const event: any = store?.h3Event;
    const headers = event?.req?.headers;
    if (!headers) return "";
    return headers["cf-connecting-ip"]
      || (headers["x-forwarded-for"] as string)?.split(",")[0]?.trim()
      || headers["x-real-ip"]
      || "";
  } catch {
    return "";
  }
}

function getApiKey(): string {
  return getEnv("API_SHARED_SECRET");
}

async function checkUserExists(sub: string): Promise<boolean | null> {
  const apiUrl = getEnv("API_URL");
  const apiKey = getApiKey();
  if (!apiUrl || !apiKey) {
    console.warn("Google sign-in account lookup is missing API configuration");
    return null;
  }
  try {
    const res = await fetch(`${apiUrl.replace(/\/+$/, "")}/v1/user/exists`, {
      headers: { "X-Api-Key": apiKey, "X-User-Id": sub },
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      console.warn("Google sign-in account lookup failed", res.status);
      return null;
    }
    const data = await res.json();
    return typeof data?.exists === "boolean" ? data.exists : null;
  } catch {
    console.warn("Google sign-in account lookup could not reach the API");
    return null;
  }
}

async function syncUser(sub: string, email: string, name: string): Promise<boolean> {
  const apiUrl = getEnv("API_URL");
  const apiKey = getApiKey();
  if (!apiUrl || !apiKey) return false;
  try {
    const res = await fetch(`${apiUrl.replace(/\/+$/, "")}/v1/user/sync`, {
      method: "POST",
      headers: {
        "X-Api-Key": apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ cf_sub: sub, email, name }),
      redirect: "manual",
      signal: AbortSignal.timeout(8000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function exchangeProviderCode(provider: Provider, code: string, state: string) {
  const saved = state ? await consumeOAuthState(state) : null;
  if (!saved || saved.provider !== provider) {
    return { ok: false, error: "oauth_state_invalid" } as const;
  }
  const mode = saved.mode === "signup" ? "signup" : "signin";
  const codeVerifier = typeof saved.codeVerifier === "string" ? saved.codeVerifier : "";
  if (!codeVerifier) return { ok: false, error: "oauth_state_invalid" } as const;

  const cfg = providers[provider];
  const clientId = getEnv(cfg.clientIdEnv);
  const clientSecret = getEnv(cfg.clientSecretEnv);
  const appUrl = getAppUrl();
  const redirectUri = `${appUrl.replace(/\/+$/, "")}${cfg.callbackPath}`;

  let exchange: { accessToken: string; user: ProviderUser };
  try {
    exchange = await cfg.exchangeToken(
      code,
      redirectUri,
      clientId,
      clientSecret,
      codeVerifier,
    );
  } catch (e: any) {
    return { ok: false, error: e?.message || "token_exchange_failed" } as const;
  }

  const { user } = exchange;
  if (!user.id) return { ok: false, error: "userinfo_failed" } as const;

  const sub = `${cfg.subPrefix}:${user.id}`;
  const email = user.email || `${user.id}@${cfg.emailFallback}`;
  const name = user.name || email;

  const userExists = await checkUserExists(sub);
  if (userExists === null) return { ok: false, error: "account_lookup_unavailable" } as const;

  if (userExists && mode === "signup") {
    return { ok: false, error: "user_exists" } as const;
  }
  if (!userExists && mode === "signin") {
    return { ok: false, error: "user_not_found" } as const;
  }

  if (mode === "signup" && !userExists && !(await syncUser(sub, email, name))) {
    return { ok: false, error: "account_creation_unavailable" } as const;
  }

  // Enrolled second factor (TOTP) also gates Google sign-in: hold the
  // identity as a short-lived pending record until the code is verified.
  // Fail closed if the status lookup itself fails — never fall through to a
  // full session for a 2FA-protected account.
  const sf = await apiJson("/v1/auth/second-factor/status", { body: { sub } });
  if (!sf.ok || typeof sf.data?.required !== "boolean") {
    return { ok: false, error: "second_factor_unavailable" } as const;
  }
  if (sf.data.required) {
    const pendingId = await putPendingSecondFactor({
      sub,
      email,
      name,
      provider,
      userExists: userExists ?? false,
    });
    if (!pendingId) {
      return { ok: false, error: "second_factor_unavailable" } as const;
    }
    return {
      ok: true,
      secondFactor: true,
      pendingId,
      user: { sub, email, name, provider },
      userExists,
    } as const;
  }

  const ip = getClientIp();
  const sid = await createSession({
    sub,
    email,
    name,
    provider,
    ip,
  });
  if (!sid) return { ok: false, error: "session_create_failed" } as const;

  setSessionCookie(sid);

  // Platform split metrics (best-effort, web Google login).
  void apiJson("/v1/auth/platform-login", { body: { platform: "web" } }).catch(() => undefined);

  return {
    ok: true,
    user: { sub, email, name, provider },
    userExists,
  } as const;
}

// ── Email + password auth ──────────────────────────────────────────────────
// Server functions call the API with the shared API key (never exposed to
// the browser) and translate a successful API login into the same KV-backed
// web session Google sign-in creates.

export type EmailUser = { sub: string; email: string; name: string; emailVerified: boolean };
export type EmailAuthResult =
  | { ok: true; user: EmailUser }
  | { ok: true; requiresTotp: true; challenge: string }
  | { ok: true; requiresEmailVerification: true }
  | { ok: false; error: string };

async function apiJson(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    user?: { sub: string; email: string };
    timeoutMs?: number;
  } = {},
): Promise<{ ok: boolean; status: number; data: any }> {
  const apiUrl = getEnv("API_URL");
  const apiKey = getApiKey();
  if (!apiUrl || !apiKey) return { ok: false, status: 0, data: null };
  try {
    const res = await fetch(`${apiUrl.replace(/\/+$/, "")}${path}`, {
      method: init.method ?? "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Platform": "web",
        "X-Api-Key": apiKey,
        ...(init.user ? { "X-User-Id": init.user.sub, "X-User-Email": init.user.email } : {}),
      },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      signal: AbortSignal.timeout(init.timeoutMs ?? 10000),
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

async function startEmailSession(user: EmailUser, provider = "email"): Promise<boolean> {
  const sid = await createSession({
    sub: user.sub,
    email: user.email,
    name: user.name || user.email,
    provider,
    emailVerified: user.emailVerified,
    ip: getClientIp(),
  });
  if (!sid) return false;
  setSessionCookie(sid);
  return true;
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
    // Signup never starts a session: the account unlocks after the emailed
    // verification link is consumed.
    return { ok: true, requiresEmailVerification: true };
  }
  const user = res.data?.user;
  if (!res.ok || !user?.sub || !user?.email) {
    return { ok: false, error: apiErrorMessage(res.data, "Something went wrong. Please try again.") };
  }
  const emailUser: EmailUser = {
    sub: String(user.sub),
    email: String(user.email),
    name: String(user.name ?? ""),
    emailVerified: Boolean(user.emailVerified),
  };
  if (!(await startEmailSession(emailUser))) {
    return { ok: false, error: "Could not start your session. Please try again." };
  }
  return { ok: true, user: emailUser };
}

const signInCodec = (d: { email: string; password: string }) => d;
const signUpCodec = (d: { email: string; password: string; name?: string }) => d;
const emailOnlyCodec = (d: { email: string }) => d;
const tokenCodec = (d: { token: string }) => d;
const resetCodec = (d: { token: string; newPassword: string }) => d;
const setPasswordCodec = (d: { currentPassword?: string; newPassword: string }) => d;

export const signInWithEmail = createServerFn({ method: "POST" })
  .validator(signInCodec)
  .handler(async (ctx) =>
    emailLoginOrSignup("/v1/auth/email/login", {
      email: String(ctx.data.email ?? ""),
      password: String(ctx.data.password ?? ""),
    }),
  );

export const signUpWithEmail = createServerFn({ method: "POST" })
  .validator(signUpCodec)
  .handler(async (ctx) =>
    emailLoginOrSignup(
      "/v1/auth/email/signup",
      {
        email: String(ctx.data.email ?? ""),
        password: String(ctx.data.password ?? ""),
        name: String(ctx.data.name ?? ""),
      },
      true,
    ),
  );

export const verifyEmailToken = createServerFn({ method: "POST" })
  .validator(tokenCodec)
  .handler(async (ctx): Promise<EmailAuthResult> => {
    const res = await apiJson("/v1/auth/email/verify", {
      body: { token: String(ctx.data.token ?? "") },
    });
    if (!res.ok || !res.data?.sub || !res.data?.email) {
      return { ok: false, error: apiErrorMessage(res.data, "This verification link is invalid or expired.") };
    }
    const user: EmailUser = {
      sub: String(res.data.sub),
      email: String(res.data.email),
      name: String(res.data.name ?? ""),
      emailVerified: true,
    };
    if (!(await startEmailSession(user))) {
      return { ok: false, error: "Could not start your session. Please sign in." };
    }
    return { ok: true, user };
  });

export const requestPasswordReset = createServerFn({ method: "POST" })
  .validator(emailOnlyCodec)
  .handler(async (ctx) => {
    const res = await apiJson("/v1/auth/email/request-reset", {
      body: { email: String(ctx.data.email ?? "") },
    });
    // The API always answers 200 for privacy; only surface real outages.
    if (!res.ok && res.status !== 200) {
      return { ok: false as const, error: "Could not send the email right now. Please try again." };
    }
    return { ok: true as const };
  });

export const resetEmailPassword = createServerFn({ method: "POST" })
  .validator(resetCodec)
  .handler(async (ctx) => {
    const res = await apiJson("/v1/auth/email/reset", {
      body: {
        token: String(ctx.data.token ?? ""),
        newPassword: String(ctx.data.newPassword ?? ""),
      },
    });
    if (!res.ok) {
      return { ok: false as const, error: apiErrorMessage(res.data, "This reset link is invalid or expired.") };
    }
    // Password reset invalidates every existing web session for the account.
    if (res.data?.sub) await revokeUserSessions(String(res.data.sub));
    return { ok: true as const };
  });

export const setUserPassword = createServerFn({ method: "POST" })
  .validator(setPasswordCodec)
  .handler(async (ctx) => {
    const session = await currentSession();
    if (!session) return { ok: false as const, error: "You need to sign in first." };
    const rawCookie = getCookie(SESSION_COOKIE);
    const currentSid = rawCookie ? await extractSessionId(rawCookie) : null;
    const res = await apiJson("/v1/user/password", {
      method: "PUT",
      user: { sub: session.sub, email: session.email },
      body: {
        currentPassword: ctx.data.currentPassword ? String(ctx.data.currentPassword) : undefined,
        newPassword: String(ctx.data.newPassword ?? ""),
      },
    });
    if (!res.ok) {
      return { ok: false as const, error: apiErrorMessage(res.data, "Could not save the password.") };
    }
    // Keep this browser signed in; every other web session is revoked.
    await revokeUserSessions(session.sub, currentSid ?? undefined);
    return { ok: true as const };
  });

export const exportAccountData = createServerFn({ method: "GET" }).handler(async () => {
  const session = await currentSession();
  if (!session) return { ok: false as const, error: "You need to sign in first." };
  const res = await apiJson("/v1/user/export", {
    method: "GET",
    user: { sub: session.sub, email: session.email },
    timeoutMs: 30_000,
  });
  if (!res.ok) {
    return {
      ok: false as const,
      error: apiErrorMessage(res.data, "Could not export your data. Please try again."),
    };
  }
  return { ok: true as const, data: res.data?.data ?? res.data };
});

export const deleteAccount = createServerFn({ method: "POST" })
  .validator((d?: { confirm?: string }) => d ?? {})
  .handler(async (ctx) => {
    if (ctx.data?.confirm !== "DELETE") {
      return { ok: false as const, error: "Type DELETE to confirm account deletion." };
    }
    const session = await currentSession();
    if (!session) return { ok: false as const, error: "You need to sign in first." };
    const res = await apiJson("/v1/user", {
      method: "DELETE",
      user: { sub: session.sub, email: session.email },
      body: { confirm: "DELETE" },
      timeoutMs: 30_000,
    });
    if (!res.ok) {
      return {
        ok: false as const,
        error: apiErrorMessage(res.data, "Could not delete your account. Please try again."),
      };
    }
    // The API already removed the account and auth records; clear any KV
    // sessions still referencing this subject and expire the cookie.
    await revokeUserSessions(session.sub);
    clearSessionCookie();
    return { ok: true as const };
  });

export const resendVerification = createServerFn({ method: "POST" }).handler(async () => {
  const session = await currentSession();
  if (!session) return { ok: false as const, error: "You need to sign in first." };
  const res = await apiJson("/v1/auth/email/resend-verification", {
    user: { sub: session.sub, email: session.email },
    body: {},
  });
  if (!res.ok) {
    return { ok: false as const, error: apiErrorMessage(res.data, "Could not resend the email.") };
  }
  return { ok: true as const };
});

export const checkAdminSession = createServerFn({ method: "GET" }).handler(async () => {
  const token = getCookie("fitmentor_admin");
  if (!token) return { valid: false };
  const apiUrl = getEnv("API_URL");
  const apiKey = getApiKey();
  if (!apiUrl || !apiKey) return { valid: false };
  try {
    const resp = await fetch(`${apiUrl.replace(/\/+$/, "")}/v1/admin/unlock/status`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": apiKey,
        "X-Admin-Token": token,
      },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(8000),
    });
    const data: any = await resp.json().catch(() => null);
    return { valid: Boolean(data?.valid) };
  } catch {
    return { valid: false };
  }
});

export const fetchEmailStatus = createServerFn({ method: "GET" }).handler(async () => {
  const session = await currentSession();
  if (!session) return { ok: false as const, verified: true };
  const res = await apiJson("/v1/auth/me", {
    method: "GET",
    user: { sub: session.sub, email: session.email },
  });
  if (!res.ok) return { ok: false as const, verified: true };
  return { ok: true as const, verified: Boolean(res.data?.user?.emailVerified) };
});

export const verifyEmailTotp = createServerFn({ method: "POST" })
  .validator((d: { code?: string; recoveryCode?: string; challenge: string }) => d)
  .handler(async (ctx): Promise<EmailAuthResult> => {
    const res = await apiJson("/v1/auth/email/verify-totp", {
      body: {
        code: ctx.data.code ? String(ctx.data.code) : undefined,
        recoveryCode: ctx.data.recoveryCode ? String(ctx.data.recoveryCode) : undefined,
        challenge: String(ctx.data.challenge ?? ""),
      },
    });
    const user = res.data?.user;
    if (!res.ok || !user?.sub || !user?.email) {
      return { ok: false, error: apiErrorMessage(res.data, "Invalid code") };
    }
    const emailUser: EmailUser = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name ?? ""),
      emailVerified: Boolean(user.emailVerified),
    };
    if (!(await startEmailSession(emailUser))) {
      return { ok: false, error: "Could not start your session. Please sign in." };
    }
    return { ok: true, user: emailUser };
  });

async function authedApi(path: string, init: { method?: string; body?: unknown } = {}) {
  const session = await currentSession();
  if (!session) return { ok: false, status: 401, data: null, signedIn: false as const };
  const res = await apiJson(path, {
    method: init.method ?? "POST",
    body: init.method === "GET" ? undefined : (init.body ?? {}),
    user: { sub: session.sub, email: session.email },
  });
  return { ...res, signedIn: true as const };
}

export interface PasskeyMeta {
  id: string;
  name: string;
  created_at: string;
  last_used_at: string | null;
}

export const fetchPasskeys = createServerFn({ method: "GET" }).handler(async () => {
  const res = await authedApi("/v1/user/passkeys", { method: "GET", body: undefined });
  if (!res.signedIn || !res.ok) return { passkeys: [] as PasskeyMeta[] };
  return { passkeys: (res.data?.passkeys ?? []) as PasskeyMeta[] };
});

export const beginPasskeyRegistration = createServerFn({ method: "POST" }).handler(async () => {
  const res = await authedApi("/v1/user/passkeys/register/begin");
  if (!res.ok) {
    return {
      ok: false as const,
      error: res.signedIn ? apiErrorMessage(res.data, "Could not start passkey setup") : "You need to sign in first",
    };
  }
  return { ok: true as const, pendingId: String(res.data?.pendingId ?? ""), options: res.data?.options };
});

export const finishPasskeyRegistration = createServerFn({ method: "POST" })
  .validator((d: { pendingId: string; credential: unknown }) => d)
  .handler(async (ctx) => {
    const res = await authedApi("/v1/user/passkeys/register/finish", {
      body: { pendingId: String(ctx.data.pendingId), credential: ctx.data.credential },
    });
    if (!res.ok) {
      return {
        ok: false as const,
        error: res.signedIn ? apiErrorMessage(res.data, "Passkey could not be saved") : "You need to sign in first",
      };
    }
    return { ok: true as const, passkeys: (res.data?.passkeys ?? []) as PasskeyMeta[] };
  });

export const deletePasskey = createServerFn({ method: "POST" })
  .validator((d: { id: string }) => d)
  .handler(async (ctx) => {
    const res = await authedApi(`/v1/user/passkeys/${encodeURIComponent(String(ctx.data.id))}`, {
      method: "DELETE",
      body: undefined,
    });
    if (!res.ok) {
      return {
        ok: false as const,
        error: res.signedIn ? apiErrorMessage(res.data, "Could not remove passkey") : "You need to sign in first",
      };
    }
    return { ok: true as const, passkeys: (res.data?.passkeys ?? []) as PasskeyMeta[] };
  });

export const beginPasskeyLogin = createServerFn({ method: "POST" })
  .validator((d: { email?: string }) => d)
  .handler(async (ctx) => {
    const res = await apiJson("/v1/auth/passkey/begin", {
      body: { email: ctx.data.email ? String(ctx.data.email) : undefined },
    });
    if (!res.ok) {
      return { ok: false as const, error: apiErrorMessage(res.data, "Passkey sign-in unavailable") };
    }
    return {
      ok: true as const,
      pendingId: String(res.data?.pendingId ?? ""),
      options: res.data?.options,
      hasPasskeys: Boolean(res.data?.hasPasskeys),
    };
  });

export const finishPasskeyLogin = createServerFn({ method: "POST" })
  .validator(
    (d: { pendingId: string; credential: unknown; challenge?: string }) => d,
  )
  .handler(async (ctx): Promise<EmailAuthResult> => {
    const res = await apiJson("/v1/auth/passkey/finish", {
      body: {
        pendingId: String(ctx.data.pendingId),
        credential: ctx.data.credential,
        challenge: ctx.data.challenge ? String(ctx.data.challenge) : undefined,
      },
    });
    if (res.data?.requiresTotp && res.data?.challenge) {
      return { ok: true, requiresTotp: true, challenge: String(res.data.challenge) };
    }
    const user = res.data?.user;
    if (!res.ok || !user?.sub || !user?.email) {
      return { ok: false, error: apiErrorMessage(res.data, "Passkey could not be verified") };
    }
    const emailUser: EmailUser = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name ?? ""),
      emailVerified: Boolean(user.emailVerified),
    };
    if (!(await startEmailSession(emailUser))) {
      return { ok: false, error: "Could not start your session. Please sign in." };
    }
    return { ok: true, user: emailUser };
  });

export const getSecondFactorContext = createServerFn({ method: "POST" })
  .validator((d: { pendingId: string }) => d)
  .handler(async (ctx) => {
    const pendingId = String(ctx.data.pendingId ?? "");
    const pending = await getPendingSecondFactor(pendingId);
    if (!pending) return null;
    let challenge = await getPendingSecondFactorChallenge(pendingId);
    if (!challenge) {
      const ch = await apiJson("/v1/auth/totp/challenge", { body: { sub: pending.sub } });
      if (!ch.ok || !ch.data?.required || !ch.data?.challenge) return null;
      challenge = String(ch.data.challenge);
      await putPendingSecondFactorChallenge(pendingId, challenge);
    }
    return {
      email: String(pending.email ?? ""),
      name: String(pending.name ?? ""),
      userExists: Boolean(pending.userExists),
      challenge,
    };
  });

export const verifySecondFactorCode = createServerFn({ method: "POST" })
  .validator(
    (d: { pendingId: string; code?: string; recoveryCode?: string }) => d,
  )
  .handler(async (ctx) => {
    const pendingId = String(ctx.data.pendingId ?? "");
    const pending = await getPendingSecondFactor(pendingId);
    if (!pending) {
      return { ok: false as const, error: "Session expired — sign in again" };
    }
    let challenge = await getPendingSecondFactorChallenge(pendingId);
    if (!challenge) {
      const ch = await apiJson("/v1/auth/totp/challenge", { body: { sub: pending.sub } });
      if (!ch.ok || !ch.data?.required || !ch.data?.challenge) {
        return { ok: false as const, error: "Session expired — sign in again" };
      }
      challenge = String(ch.data.challenge);
      await putPendingSecondFactorChallenge(pendingId, challenge);
    }
    const res = await apiJson("/v1/auth/email/verify-totp", {
      body: {
        code: ctx.data.code ? String(ctx.data.code) : undefined,
        recoveryCode: ctx.data.recoveryCode ? String(ctx.data.recoveryCode) : undefined,
        challenge,
      },
    });
    const user = res.data?.user;
    if (!res.ok || !user?.sub || !user?.email) {
      const message = apiErrorMessage(res.data, "Invalid code");
      if (message.startsWith("Session expired")) {
        // The challenge expired or hit its attempt cap — next attempt mints a
        // fresh challenge (still capped by the API's hourly account limit).
        await deletePendingSecondFactorChallenge(pendingId);
      }
      return { ok: false as const, error: message };
    }
    await deletePendingSecondFactor(pendingId);
    await deletePendingSecondFactorChallenge(pendingId);
    const emailUser: EmailUser = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name ?? ""),
      emailVerified: Boolean(user.emailVerified),
    };
    if (!(await startEmailSession(emailUser, "google"))) {
      return { ok: false as const, error: "Could not start your session. Please sign in." };
    }
    return {
      ok: true as const,
      destination: pending.userExists ? "/home" : "/onboarding",
    };
  });

export const recordAttribution = createServerFn({ method: "POST" })
  .validator((d: { source?: string; refCode?: string }) => d)
  .handler(async (ctx) => {
    const res = await authedApi("/v1/me/attribution", {
      body: {
        source: ctx.data.source ? String(ctx.data.source) : undefined,
        refCode: ctx.data.refCode ? String(ctx.data.refCode) : undefined,
      },
    });
    return { ok: res.ok };
  });

export const fetchTotpStatus = createServerFn({ method: "GET" }).handler(async () => {
  const res = await authedApi("/v1/user/me", { method: "GET", body: undefined });
  if (!res.signedIn || !res.ok) return { enabled: false };
  return { enabled: Boolean(res.data?.data?.user?.totpEnabled) };
});

export const setupTotp = createServerFn({ method: "POST" }).handler(async () => {
  const res = await authedApi("/v1/user/2fa/setup");
  if (!res.ok) {
    return {
      ok: false as const,
      error: res.signedIn ? apiErrorMessage(res.data, "Could not start 2FA setup") : "You need to sign in first",
    };
  }
  return {
    ok: true as const,
    secret: String(res.data?.secret ?? ""),
    otpauthUrl: String(res.data?.otpauthUrl ?? ""),
  };
});

export const enableTotp = createServerFn({ method: "POST" })
  .validator((d: { code: string }) => d)
  .handler(async (ctx) => {
    const res = await authedApi("/v1/user/2fa/enable", { body: { code: String(ctx.data.code ?? "") } });
    if (!res.ok) {
      return {
        ok: false as const,
        error: res.signedIn ? apiErrorMessage(res.data, "Invalid code") : "You need to sign in first",
      };
    }
    return { ok: true as const, recoveryCodes: (res.data?.recoveryCodes ?? []) as string[] };
  });

export const disableTotp = createServerFn({ method: "POST" })
  .validator((d: { code?: string; recoveryCode?: string }) => d)
  .handler(async (ctx) => {
    const res = await authedApi("/v1/user/2fa/disable", {
      body: {
        code: ctx.data.code ? String(ctx.data.code) : undefined,
        recoveryCode: ctx.data.recoveryCode ? String(ctx.data.recoveryCode) : undefined,
      },
    });
    if (!res.ok) {
      return {
        ok: false as const,
        error: res.signedIn ? apiErrorMessage(res.data, "Invalid code") : "You need to sign in first",
      };
    }
    return { ok: true as const };
  });

function currentSession() {
  const raw = getCookie(SESSION_COOKIE);
  return raw ? resolveSessionFromToken(raw, getClientIp()) : Promise.resolve(null);
}

export const checkSession = createServerFn({ method: "GET" }).handler(async () => ({
  ok: Boolean(await currentSession()),
}));

export const getCurrentUser = createServerFn({ method: "GET" }).handler(currentSession);

export function useAuth() {
  const [user, setUser] = useState<{ sub: string; email: string } | null>(null);
  useEffect(() => {
    getCurrentUser().then((u) => setUser(u));
  }, []);
  return user;
}

export const getGoogleAuthUrl = createServerFn({ method: "GET" })
  .validator((d?: { mode?: string }) => d ?? {})
  .handler(async (ctx) => buildAuthUrl("google", ctx.data.mode));

export const exchangeGoogleCode = createServerFn({ method: "POST" })
  .validator(codec)
  .handler(async (ctx) => exchangeProviderCode("google", ctx.data.code, ctx.data.state));


export function logout() {
  try {
    localStorage.removeItem("fitmentor.habits.v1");
  } catch {
    // ignore
  }
  // Revoke the server-side session (and API token version) before leaving.
  void clearSession()
    .catch(() => undefined)
    .finally(() => {
      window.location.href = "/";
    });
}

export const clearSession = createServerFn({ method: "POST" }).handler(async () => {
  const raw = getCookie(SESSION_COOKIE);
  let sub = "";
  if (raw) {
    const sid = await extractSessionId(raw);
    if (sid) {
      const session = await getSession(sid);
      if (session?.sub) sub = session.sub;
      await deleteSession(sid);
    }
  }
  if (sub) {
    // Revoke other web sessions and bump the account's API token version so
    // native tokens are invalidated too.
    await revokeUserSessions(sub);
    try {
      await apiJson("/v1/auth/logout", {
        method: "POST",
        user: { sub, email: "" },
        body: {},
      });
    } catch {
      // Best effort — local session is cleared regardless.
    }
  }
  clearSessionCookie();
  return { ok: true } as const;
});

export const forgetDevice = createServerFn({ method: "POST" }).handler(async () => {
  const raw = getCookie(SESSION_COOKIE);
  if (raw) {
    const sid = await extractSessionId(raw);
    if (sid) {
      // deleteSession also removes the remember token and the subject index.
      await deleteSession(sid);
    }
  }
  clearSessionCookie();
  return { ok: true } as const;
});
