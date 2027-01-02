import { getCloudflareEnv } from "@/utils/env";

// Cloudflare KV stores only short-lived auth ceremony state (OAuth PKCE state
// and pending 2FA hand-offs). Session authority lives entirely in the API.

const OAUTH_STATE_TTL = 600; // 10 minutes

interface SessionKv {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

function getKV(): SessionKv | null {
  const env = getCloudflareEnv();
  if (!env) return null;
  const kv = env?.fitmentor_sessions;
  return kv && typeof kv === "object" ? (kv as SessionKv) : null;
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
    await kv.put(id, JSON.stringify({ ...data, expiresAt: Date.now() + 300_000 }), {
      expirationTtl: 300,
    });
    return id;
  } catch {
    return null;
  }
}

export async function getPendingSecondFactor(id: string): Promise<Record<string, unknown> | null> {
  const kv = getKV();
  if (!kv || !id.startsWith("pending2fa_")) return null;
  try {
    const raw = await kv.get(id);
    if (!raw) return null;
    const data = JSON.parse(raw);
    if (typeof data?.expiresAt === "number" && data.expiresAt <= Date.now()) return null;
    return data as Record<string, unknown>;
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
