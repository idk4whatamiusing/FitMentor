const SESSION_TTL = 60 * 60 * 24 * 7; // 7 days
// Renewal is not wired to the cookie lifetime yet, so the remember record is
// kept no longer than the session itself (no extra long-lived credential).
const REMEMBER_TTL = SESSION_TTL;
const TOKEN_MAX_AGE = SESSION_TTL;
const OAUTH_STATE_TTL = 600; // 10 minutes
const ENCRYPTION_IV_LENGTH = 12; // 96-bit IV for AES-GCM

export function getCloudflareEnv(): Record<string, unknown> | null {
  // 1. Try globalThis.__cf_env first (set from env in server.ts, full bindings)
  const fromGlobal = (globalThis as any).__cf_env;
  if (fromGlobal) return fromGlobal;
  // 2. Try TanStack Start ALS event storage
  try {
    const key = Symbol.for("tanstack-start:event-storage");
    const store = (globalThis as any)[key]?.getStore?.();
    const event: any = store?.h3Event;
    if (event?.context?.cloudflare?.env) return event.context.cloudflare.env;
    if (event?.context?.env) return event.context.env;
    if (event?.req?.runtime?.cloudflare?.env) return event.req.runtime.cloudflare.env;
  } catch {}
  // 3. Try Nitro event context directly
  try {
    const key = Symbol.for("nitro:event-context");
    const store = (globalThis as any)[key]?.getStore?.();
    const event: any = store?.event;
    if (event?.context?.cloudflare?.env) return event.context.cloudflare.env;
    if (event?.context?.cf) return event.context.cf;
  } catch {}
  return null;
}

export function getKV(): any | null {
  const env = getCloudflareEnv();
  if (!env) return null;
  return env.fitmentor_sessions ?? null;
}

type HeaderSource = Headers | Record<string, string | string[] | undefined>;

/** Best-effort client IP from request headers (Cloudflare-aware). */
export function clientIpFromHeaders(headers: HeaderSource | undefined): string {
  if (!headers) return "";
  const get = (name: string): string => {
    const maybeGet = (headers as Headers).get;
    if (typeof maybeGet === "function") return maybeGet.call(headers, name) ?? "";
    const record = headers as Record<string, string | string[] | undefined>;
    const value = record[name] ?? record[name.toLowerCase()];
    return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
  };
  return (
    get("cf-connecting-ip") ||
    get("x-forwarded-for").split(",")[0]?.trim() ||
    get("x-real-ip") ||
    ""
  );
}

/** Best-effort client IP for the current TanStack Start server function. */
export function getRequestClientIp(): string {
  try {
    const key = Symbol.for("tanstack-start:event-storage");
    const store = (globalThis as any)[key]?.getStore?.();
    return clientIpFromHeaders(store?.h3Event?.req?.headers);
  } catch {
    return "";
  }
}

function getSecret(): string {
  // Try process.env first (works in local dev / Node)
  const fromProcess = process.env.SESSION_SECRET;
  if (fromProcess) return fromProcess;
  // Fall back to Cloudflare env binding (works in Workers runtime)
  const cfEnv = getCloudflareEnv() as Record<string, string> | null;
  const fromCf = cfEnv?.SESSION_SECRET;
  if (fromCf) return fromCf;
  throw new Error("SESSION_SECRET not set");
}

async function deriveEncryptionKey(secret: string): Promise<CryptoKey> {
  const keyMaterial = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  return crypto.subtle.importKey("raw", keyMaterial, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function deriveKey(sid: string): Promise<string> {
  let secret: string | undefined;
  try {
    secret = getSecret();
  } catch {
    return sid;
  }
  const data = new TextEncoder().encode(sid + secret);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(hash)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface SessionData {
  sub: string;
  email: string;
  name: string;
  provider: string;
  emailVerified?: boolean;
}

// --- Signed token helpers ---
// Cookie format: base64url(AES-GCM(iv || ciphertext(payload)))
// Payload: { sid, ip, rememberToken, exp } — verified and expiry-checked.

function base64urlEncode(buf: ArrayBuffer): string {
  return btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function base64urlDecode(str: string): ArrayBuffer {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) base64 += "=";
  const bin = atob(base64);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  return buf.buffer;
}

async function createSignedToken(
  sid: string,
  ip?: string,
  rememberToken?: string,
  ttlSecs: number = TOKEN_MAX_AGE,
): Promise<string> {
  const secret = getSecret();
  const payload = JSON.stringify({
    sid,
    ip: ip || "",
    rememberToken: rememberToken || "",
    exp: Math.floor(Date.now() / 1000) + ttlSecs,
  });
  const key = await deriveEncryptionKey(secret);
  const iv = crypto.getRandomValues(new Uint8Array(ENCRYPTION_IV_LENGTH));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    new TextEncoder().encode(payload),
  );
  const combined = new Uint8Array(ENCRYPTION_IV_LENGTH + encrypted.byteLength);
  combined.set(iv, 0);
  combined.set(new Uint8Array(encrypted), ENCRYPTION_IV_LENGTH);
  return base64urlEncode(combined.buffer);
}

export interface SignedTokenPayload {
  sid: string;
  ip: string;
  rememberToken?: string;
  exp: number;
}

async function verifySignedToken(token: string): Promise<SignedTokenPayload | null> {
  try {
    // Reject every legacy/unsigned token shape. Only the AES-GCM encrypted
    // format is accepted.
    if (!token || token.includes(".") || token.startsWith("sess_")) return null;
    const secret = getSecret();
    const decoded = base64urlDecode(token);
    if (decoded.byteLength < ENCRYPTION_IV_LENGTH + 1) return null;
    const iv = decoded.slice(0, ENCRYPTION_IV_LENGTH);
    const encrypted = decoded.slice(ENCRYPTION_IV_LENGTH);
    const key = await deriveEncryptionKey(secret);
    const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encrypted);
    const payload = JSON.parse(new TextDecoder().decode(decrypted)) as SignedTokenPayload;
    if (!payload || typeof payload.sid !== "string" || !payload.sid.startsWith("sess_")) {
      return null;
    }
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Extract session data from the signed token and look up in KV.
 * Verifies token expiry and IP binding if present in token.
 */
export async function resolveSessionFromToken(
  cookieValue: string,
  currentIp?: string,
): Promise<{ sub: string; email: string; name?: string; provider?: string; emailVerified?: boolean } | null> {
  if (!cookieValue) return null;

  const payload = await verifySignedToken(cookieValue);
  if (!payload) return null;
  const sid = payload.sid;
  const tokenIp = payload.ip;

  // IP binding check: if token has an IP, it must match the current request IP.
  if (tokenIp && tokenIp !== (currentIp ?? "")) {
    return null; // IP mismatch — possible token theft
  }

  // Look up session data from KV.
  const kv = getKV();
  if (!kv) return null;
  try {
    const key = await deriveKey(sid);
    const raw = await kv.get(key);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (typeof data.expiresAt === "number" && data.expiresAt <= Date.now()) return null;
    return {
      sub: data.sub,
      email: data.email,
      name: data.name,
      provider: data.provider,
      emailVerified: data.emailVerified,
    };
  } catch {
    return null;
  }
}

/**
 * Extract the raw session ID from a signed cookie value.
 */
export async function extractSessionId(cookieValue: string): Promise<string | null> {
  if (!cookieValue) return null;
  const payload = await verifySignedToken(cookieValue);
  return payload?.sid ?? null;
}

export async function createSession(data: SessionData & { ip?: string }): Promise<string | null> {
  const kv = getKV();
  if (!kv) return null;
  const sid = `sess_${crypto.randomUUID()}`;
  const rememberToken = `rem_${crypto.randomUUID()}`;
  try {
    const key = await deriveKey(sid);
    const now = Date.now();
    const rememberExpiresAt = now + REMEMBER_TTL * 1000;
    await kv.put(
      key,
      JSON.stringify({ ...data, rememberToken, createdAt: now, expiresAt: now + SESSION_TTL * 1000 }),
      { expirationTtl: SESSION_TTL },
    );
    await kv.put(
      `remember:${rememberToken}`,
      JSON.stringify({
        sub: data.sub,
        email: data.email,
        name: data.name,
        provider: data.provider,
        emailVerified: data.emailVerified,
        expiresAt: rememberExpiresAt,
      }),
      { expirationTtl: REMEMBER_TTL },
    );
    await kv.put(`user_session:${data.sub}:${sid}`, "1", { expirationTtl: SESSION_TTL });
    return await createSignedToken(sid, data.ip, rememberToken, SESSION_TTL);
  } catch {
    return null;
  }
}

export async function getSession(sid: string): Promise<(SessionData & { rememberToken: string }) | null> {
  const kv = getKV();
  if (!kv) return null;
  try {
    const key = await deriveKey(sid);
    const raw = await kv.get(key);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (typeof data.expiresAt === "number" && data.expiresAt <= Date.now()) return null;
    return {
      sub: data.sub,
      email: data.email,
      name: data.name,
      provider: data.provider,
      emailVerified: data.emailVerified,
      rememberToken: data.rememberToken,
    };
  } catch {
    return null;
  }
}

export async function renewSession(sid: string): Promise<string | null> {
  const kv = getKV();
  if (!kv) return null;
  try {
    const key = await deriveKey(sid);
    const raw = await kv.get(key);
    if (!raw) return null;
    const data = JSON.parse(raw);
    const rememberToken = data.rememberToken;
    if (!rememberToken) return null;
    const remRaw = await kv.get(`remember:${rememberToken}`);
    if (!remRaw) return null;
    const remData = JSON.parse(remRaw);
    if (typeof remData.expiresAt === "number" && remData.expiresAt <= Date.now()) return null;
    const newSid = `sess_${crypto.randomUUID()}`;
    const newKey = await deriveKey(newSid);
    const now = Date.now();
    await kv.put(
      newKey,
      JSON.stringify({
        ...remData,
        rememberToken,
        createdAt: now,
        expiresAt: now + SESSION_TTL * 1000,
      }),
      { expirationTtl: SESSION_TTL },
    );
    if (remData.sub) {
      await kv.put(`user_session:${remData.sub}:${newSid}`, "1", { expirationTtl: SESSION_TTL });
    }
    // Rotate: remove the old session record and its index entry.
    await kv.delete(key);
    await kv.delete(sid);
    if (data.sub) await kv.delete(`user_session:${data.sub}:${sid}`);
    return await createSignedToken(newSid, data.ip, rememberToken, SESSION_TTL);
  } catch {
    return null;
  }
}

export async function deleteSession(sid: string): Promise<void> {
  const kv = getKV();
  if (!kv) return;
  try {
    const key = await deriveKey(sid);
    const raw = await kv.get(key);
    let sub = "";
    let rememberToken = "";
    if (raw) {
      try {
        const data = JSON.parse(raw);
        sub = typeof data.sub === "string" ? data.sub : "";
        rememberToken = typeof data.rememberToken === "string" ? data.rememberToken : "";
      } catch {
        // ignore malformed row
      }
    }
    await kv.delete(key);
    await kv.delete(sid); // also delete legacy raw-key entry
    if (rememberToken) await kv.delete(`remember:${rememberToken}`);
    if (sub) await kv.delete(`user_session:${sub}:${sid}`);
  } catch {
  }
}

export async function deleteRememberToken(rememberToken: string): Promise<void> {
  const kv = getKV();
  if (!kv) return;
  try {
    await kv.delete(`remember:${rememberToken}`);
  } catch {
  }
}

/**
 * Revokes every active web session for an account (optionally preserving the
 * current session id). Used on logout, password change and password reset.
 */
export async function revokeUserSessions(sub: string, exceptSid?: string): Promise<void> {
  const kv = getKV();
  if (!kv || !sub) return;
  try {
    const prefix = `user_session:${sub}:`;
    let cursor: string | undefined;
    do {
      const result = await kv.list({ prefix, cursor });
      const keys: Array<{ name?: string } | string> = result?.keys ?? [];
      for (const entry of keys) {
        const name = typeof entry === "string" ? entry : entry?.name ?? "";
        if (!name.startsWith(prefix)) continue;
        const sid = name.slice(prefix.length);
        if (exceptSid && sid === exceptSid) continue;
        const key = await deriveKey(sid);
        const raw = await kv.get(key);
        if (raw) {
          try {
            const data = JSON.parse(raw);
            if (data?.rememberToken) await kv.delete(`remember:${data.rememberToken}`);
          } catch {
            // ignore malformed row
          }
        }
        await kv.delete(key);
        await kv.delete(sid);
        await kv.delete(name);
      }
      cursor = result?.list_complete === false ? result?.cursor : undefined;
    } while (cursor);
  } catch {
    // best-effort revocation
  }
}

export async function putOAuthState(
  state: string,
  data: Record<string, unknown>,
  ttlSecs: number = OAUTH_STATE_TTL,
): Promise<boolean> {
  const kv = getKV();
  if (!kv || !state) return false;
  const expiresAt = Date.now() + ttlSecs * 1000;
  try {
    await kv.put(`oauth_state:${state}`, JSON.stringify({ ...data, expiresAt }), {
      expirationTtl: Math.max(60, Math.floor(ttlSecs)),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads and deletes an OAuth state record so it is single-use.
 * Cloudflare KV has no atomic get+delete; the state is a high-entropy random
 * value and the provider authorization code is single-use, so a concurrent
 * replay only races to exchange the same code and cannot mint a new session.
 */
export async function consumeOAuthState(state: string): Promise<Record<string, unknown> | null> {
  const kv = getKV();
  if (!kv || !state) return null;
  const key = `oauth_state:${state}`;
  try {
    const raw = await kv.get(key);
    if (!raw) return null;
    await kv.delete(key);
    const data = JSON.parse(raw);
    if (typeof data?.expiresAt === "number" && data.expiresAt <= Date.now()) return null;
    return data as Record<string, unknown>;
  } catch {
    return null;
  }
}

export async function putPendingSecondFactor(
  data: Record<string, unknown>,
): Promise<string | null> {
  const kv = getKV();
  if (!kv) return null;
  const id = `pending2fa_${crypto.randomUUID()}`;
  try {
    await kv.put(id, JSON.stringify({ ...data, expiresAt: Date.now() + 300_000 }), { expirationTtl: 300 });
    return id;
  } catch {
    return null;
  }
}

export async function getPendingSecondFactor(id: string): Promise<any | null> {
  const kv = getKV();
  if (!kv || !id.startsWith("pending2fa_")) return null;
  try {
    const raw = await kv.get(id);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (typeof data?.expiresAt === "number" && data.expiresAt <= Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export async function deletePendingSecondFactor(id: string): Promise<void> {
  const kv = getKV();
  if (!kv) return;
  try {
    await kv.delete(id);
  } catch {
    // ignore
  }
}

/** Reuses one API-issued second-factor challenge per pending login. */
export async function getPendingSecondFactorChallenge(id: string): Promise<string | null> {
  const kv = getKV();
  if (!kv || !id.startsWith("pending2fa_")) return null;
  try {
    const raw = await kv.get(`pending2fa_ch:${id}`);
    return typeof raw === "string" && raw ? raw : null;
  } catch {
    return null;
  }
}

export async function putPendingSecondFactorChallenge(
  id: string,
  challenge: string,
): Promise<void> {
  const kv = getKV();
  if (!kv || !id.startsWith("pending2fa_") || !challenge) return;
  try {
    await kv.put(`pending2fa_ch:${id}`, challenge, { expirationTtl: 300 });
  } catch {
    // ignore
  }
}

export async function deletePendingSecondFactorChallenge(id: string): Promise<void> {
  const kv = getKV();
  if (!kv) return;
  try {
    await kv.delete(`pending2fa_ch:${id}`);
  } catch {
    // ignore
  }
}
