import { createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import {
  putPendingSecondFactor,
  getPendingSecondFactor,
  deletePendingSecondFactor,
  putOAuthState,
  consumeOAuthState,
} from "@/utils/auth-state";
import { getEnv } from "@/utils/env";
import { LEGAL_VERSION } from "@/utils/legal";
import {
  clearSessionCookie,
  fetchCurrentUser,
  getSessionToken,
  setSessionCookie,
} from "@/utils/web-session";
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
  const tokeninfoUrl = getEnv("GOOGLE_TOKENINFO_URL") || "https://oauth2.googleapis.com/tokeninfo";
  const res = await fetch(`${tokeninfoUrl}?id_token=${encodeURIComponent(idToken)}`, {
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error("id_token_invalid");
  const claims = (await res.json()) as Record<string, unknown>;
  const issuer = String(claims.iss ?? "");
  if (issuer !== "accounts.google.com" && issuer !== "https://accounts.google.com") {
    throw new Error("id_token_invalid");
  }
  const audiences = Array.isArray(claims.aud) ? claims.aud.map(String) : [String(claims.aud ?? "")];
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

function getApiKey(): string {
  return getEnv("API_SHARED_SECRET");
}

async function apiJson(
  path: string,
  init: {
    method?: string;
    body?: unknown;
    authToken?: string;
    timeoutMs?: number;
  } = {},
): Promise<{
  ok: boolean;
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- API JSON boundary; callers narrow fields before use
  data: any;
}> {
  const apiUrl = getEnv("API_URL").replace(/\/+$/, "");
  const apiKey = init.authToken ? "" : getApiKey();
  if (!apiUrl || (!init.authToken && !apiKey)) return { ok: false, status: 0, data: null };
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Platform": "web",
    ...(init.authToken ? { Authorization: `Bearer ${init.authToken}` } : { "X-Api-Key": apiKey }),
  };
  try {
    const res = await fetch(`${apiUrl}${path}`, {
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

function apiErrorCode(data: unknown): string {
  const record = data as { error?: { code?: unknown } } | null;
  const code = record?.error?.code;
  return typeof code === "string" ? code : "";
}

function establishSession(token: string): boolean {
  if (!token) return false;
  setSessionCookie(token);
  return true;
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
    exchange = await cfg.exchangeToken(code, redirectUri, clientId, clientSecret, codeVerifier);
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "";
    return { ok: false, error: message || "token_exchange_failed" } as const;
  }

  const { user } = exchange;
  if (!user.id) return { ok: false, error: "userinfo_failed" } as const;

  const email = user.email || `${user.id}@${cfg.emailFallback}`;
  const name = user.name || email;

  // The API owns sign-in/sign-up policy, 2FA gating and session issuance;
  // the web server only exchanges Google's code and stores the issued token.
  const res = await apiJson("/v1/auth/google/web", {
    body: {
      google_sub: user.id,
      email,
      name,
      mode,
      legal_version: LEGAL_VERSION,
    },
  });

  if (!res.ok || !res.data) {
    const code = apiErrorCode(res.data);
    if (code === "user_exists" || code === "user_not_found") {
      return { ok: false, error: code } as const;
    }
    if (res.status === 0 || res.status >= 500) {
      return {
        ok: false,
        error: mode === "signup" ? "account_creation_unavailable" : "account_lookup_unavailable",
      } as const;
    }
    return { ok: false, error: code || "session_create_failed" } as const;
  }

  const userExists = Boolean(res.data.userExists);
  const sessionUser = { sub: `google:${user.id}`, email, name, provider };

  if (res.data.requiresTotp && res.data.challenge) {
    const pendingId = await putPendingSecondFactor({
      sub: sessionUser.sub,
      email: sessionUser.email,
      name: sessionUser.name,
      provider,
      userExists,
      challenge: String(res.data.challenge),
    });
    if (!pendingId) return { ok: false, error: "second_factor_unavailable" } as const;
    return {
      ok: true,
      secondFactor: true,
      pendingId,
      user: sessionUser,
      userExists,
    } as const;
  }

  const token = typeof res.data.token === "string" ? res.data.token : "";
  if (!token || !establishSession(token)) {
    return { ok: false, error: "session_create_failed" } as const;
  }
  return {
    ok: true,
    user: sessionUser,
    userExists,
  } as const;
}

// ── Email + password auth ──────────────────────────────────────────────────
// Server functions call the API with the shared API key (never exposed to
// the browser) for pre-auth operations, and with the API-issued bearer token
// for authenticated operations. The web cookie is always an API token.

export type EmailUser = { sub: string; email: string; name: string; emailVerified: boolean };
export type EmailAuthResult =
  | { ok: true; user: EmailUser }
  | { ok: true; requiresTotp: true; challenge: string }
  | { ok: true; requiresEmailVerification: true }
  | { ok: false; error: string };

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
  const token = typeof res.data?.token === "string" ? res.data.token : "";
  if (!res.ok || !user?.sub || !user?.email || !token) {
    return {
      ok: false,
      error: apiErrorMessage(res.data, "Something went wrong. Please try again."),
    };
  }
  const emailUser: EmailUser = {
    sub: String(user.sub),
    email: String(user.email),
    name: String(user.name ?? ""),
    emailVerified: Boolean(user.emailVerified),
  };
  if (!establishSession(token)) {
    return { ok: false, error: "Could not start your session. Please try again." };
  }
  return { ok: true, user: emailUser };
}

const signInCodec = (d: { email: string; password: string }) => d;
const signUpCodec = (d: {
  email: string;
  password: string;
  name?: string;
  legalVersion?: string;
}) => d;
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
        legal_version: ctx.data.legalVersion === LEGAL_VERSION ? LEGAL_VERSION : undefined,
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
    const token = typeof res.data?.token === "string" ? res.data.token : "";
    if (!res.ok || !res.data?.sub || !res.data?.email || !token) {
      return {
        ok: false,
        error: apiErrorMessage(res.data, "This verification link is invalid or expired."),
      };
    }
    const user: EmailUser = {
      sub: String(res.data.sub),
      email: String(res.data.email),
      name: String(res.data.name ?? ""),
      emailVerified: true,
    };
    if (!establishSession(token)) {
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
      return {
        ok: false as const,
        error: apiErrorMessage(res.data, "This reset link is invalid or expired."),
      };
    }
    // The API bumps the account's token version, so every existing web and
    // native session is revoked immediately (including this cookie).
    return { ok: true as const };
  });

export const setUserPassword = createServerFn({ method: "POST" })
  .validator(setPasswordCodec)
  .handler(async (ctx) => {
    const token = getSessionToken();
    if (!token) return { ok: false as const, error: "You need to sign in first." };
    const res = await apiJson("/v1/user/password", {
      method: "PUT",
      authToken: token,
      body: {
        currentPassword: ctx.data.currentPassword ? String(ctx.data.currentPassword) : undefined,
        newPassword: String(ctx.data.newPassword ?? ""),
      },
    });
    if (!res.ok) {
      return {
        ok: false as const,
        error: apiErrorMessage(res.data, "Could not save the password."),
      };
    }
    // Changing the password bumps token version and returns a fresh token so
    // this browser stays signed in while every other session is revoked.
    if (typeof res.data?.token === "string" && res.data.token) {
      setSessionCookie(res.data.token);
    }
    return { ok: true as const };
  });

export const exportAccountData = createServerFn({ method: "GET" }).handler(async () => {
  const token = getSessionToken();
  if (!token) return { ok: false as const, error: "You need to sign in first." };
  const res = await apiJson("/v1/user/export", {
    method: "GET",
    authToken: token,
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
    const token = getSessionToken();
    if (!token) return { ok: false as const, error: "You need to sign in first." };
    const res = await apiJson("/v1/user", {
      method: "DELETE",
      authToken: token,
      body: { confirm: "DELETE" },
      timeoutMs: 30_000,
    });
    if (!res.ok) {
      return {
        ok: false as const,
        error: apiErrorMessage(res.data, "Could not delete your account. Please try again."),
      };
    }
    // The API removed the account and auth records; expire this cookie too.
    clearSessionCookie();
    return { ok: true as const };
  });

export const resendVerification = createServerFn({ method: "POST" }).handler(async () => {
  const token = getSessionToken();
  if (!token) return { ok: false as const, error: "You need to sign in first." };
  const res = await apiJson("/v1/auth/email/resend-verification", {
    method: "POST",
    authToken: token,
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
    const data = (await resp.json().catch(() => null)) as { valid?: unknown } | null;
    return { valid: Boolean(data?.valid) };
  } catch {
    return { valid: false };
  }
});

export const fetchEmailStatus = createServerFn({ method: "GET" }).handler(async () => {
  const session = await currentSession();
  if (!session) return { ok: false as const, verified: true };
  return { ok: true as const, verified: Boolean(session.emailVerified) };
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
    const token = typeof res.data?.token === "string" ? res.data.token : "";
    if (!res.ok || !user?.sub || !user?.email || !token) {
      return { ok: false, error: apiErrorMessage(res.data, "Invalid code") };
    }
    const emailUser: EmailUser = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name ?? ""),
      emailVerified: Boolean(user.emailVerified),
    };
    if (!establishSession(token)) {
      return { ok: false, error: "Could not start your session. Please sign in." };
    }
    return { ok: true, user: emailUser };
  });

async function authedApi(path: string, init: { method?: string; body?: unknown } = {}) {
  const token = getSessionToken();
  if (!token) return { ok: false, status: 401, data: null, signedIn: false as const };
  const res = await apiJson(path, {
    method: init.method ?? "POST",
    body: init.method === "GET" ? undefined : (init.body ?? {}),
    authToken: token,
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
      error:
        !res.signedIn || res.status === 401
          ? "You need to sign in first"
          : apiErrorMessage(res.data, "Could not start passkey setup"),
    };
  }
  return {
    ok: true as const,
    pendingId: String(res.data?.pendingId ?? ""),
    options: res.data?.options,
  };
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
        error:
          !res.signedIn || res.status === 401
            ? "You need to sign in first"
            : apiErrorMessage(res.data, "Passkey could not be saved"),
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
        error:
          !res.signedIn || res.status === 401
            ? "You need to sign in first"
            : apiErrorMessage(res.data, "Could not remove passkey"),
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
  });

export const finishPasskeyLogin = createServerFn({ method: "POST" })
  .validator((d: { pendingId: string; credential: unknown; challenge?: string }) => d)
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
    const token = typeof res.data?.token === "string" ? res.data.token : "";
    if (!res.ok || !user?.sub || !user?.email || !token) {
      return { ok: false, error: apiErrorMessage(res.data, "Passkey could not be verified") };
    }
    const emailUser: EmailUser = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name ?? ""),
      emailVerified: Boolean(user.emailVerified),
    };
    if (!establishSession(token)) {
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
    const challenge = typeof pending.challenge === "string" ? pending.challenge : "";
    if (!challenge) return null;
    return {
      email: String(pending.email ?? ""),
      name: String(pending.name ?? ""),
      userExists: Boolean(pending.userExists),
      challenge,
    };
  });

export const verifySecondFactorCode = createServerFn({ method: "POST" })
  .validator((d: { pendingId: string; code?: string; recoveryCode?: string }) => d)
  .handler(async (ctx) => {
    const pendingId = String(ctx.data.pendingId ?? "");
    const pending = await getPendingSecondFactor(pendingId);
    if (!pending) {
      return { ok: false as const, error: "Session expired — sign in again" };
    }
    const challenge = typeof pending.challenge === "string" ? pending.challenge : "";
    if (!challenge) {
      await deletePendingSecondFactor(pendingId);
      return { ok: false as const, error: "Session expired — sign in again" };
    }
    const res = await apiJson("/v1/auth/email/verify-totp", {
      body: {
        code: ctx.data.code ? String(ctx.data.code) : undefined,
        recoveryCode: ctx.data.recoveryCode ? String(ctx.data.recoveryCode) : undefined,
        challenge,
      },
    });
    const user = res.data?.user;
    const token = typeof res.data?.token === "string" ? res.data.token : "";
    if (!res.ok || !user?.sub || !user?.email || !token) {
      const message = apiErrorMessage(res.data, "Invalid code");
      if (message.startsWith("Session expired")) {
        await deletePendingSecondFactor(pendingId);
      }
      return { ok: false as const, error: message };
    }
    await deletePendingSecondFactor(pendingId);
    const emailUser: EmailUser = {
      sub: String(user.sub),
      email: String(user.email),
      name: String(user.name ?? ""),
      emailVerified: Boolean(user.emailVerified),
    };
    if (!establishSession(token)) {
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
      error:
        !res.signedIn || res.status === 401
          ? "You need to sign in first"
          : apiErrorMessage(res.data, "Could not start 2FA setup"),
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
    const res = await authedApi("/v1/user/2fa/enable", {
      body: { code: String(ctx.data.code ?? "") },
    });
    if (!res.ok) {
      return {
        ok: false as const,
        error:
          !res.signedIn || res.status === 401
            ? "You need to sign in first"
            : apiErrorMessage(res.data, "Invalid code"),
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
        error:
          !res.signedIn || res.status === 401
            ? "You need to sign in first"
            : apiErrorMessage(res.data, "Invalid code"),
      };
    }
    return { ok: true as const };
  });

async function currentSession() {
  return fetchCurrentUser();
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
  // Revoke every session for the account at the API before leaving.
  void clearSession()
    .catch(() => undefined)
    .finally(() => {
      window.location.href = "/";
    });
}

export const clearSession = createServerFn({ method: "POST" }).handler(async () => {
  const token = getSessionToken();
  if (token) {
    try {
      await apiJson("/v1/auth/logout", {
        method: "POST",
        authToken: token,
      });
    } catch {
      // best effort — local session is cleared regardless
    }
  }
  clearSessionCookie();
  return { ok: true } as const;
});

export const forgetDevice = createServerFn({ method: "POST" }).handler(async () => {
  clearSessionCookie();
  return { ok: true } as const;
});
