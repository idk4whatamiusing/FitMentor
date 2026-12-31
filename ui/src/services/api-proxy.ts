import { createServerFn } from "@tanstack/react-start";
import { getCookie, setResponseHeader } from "@tanstack/react-start/server";
import { resolveSessionFromToken } from "@/utils/session";
import { getEnv } from "@/utils/env";

const SESSION_COOKIE = "fitmentor_session";
const apiUrl = () => getEnv("API_URL");

function authHeaders(sub: string, email?: string): Record<string, string> {
  const apiKey = getEnv("API_SHARED_SECRET");
  const h: Record<string, string> = {
    "X-Api-Key": apiKey ?? "",
    "X-User-Id": sub,
    "Content-Type": "application/json",
    "X-Platform": "web",
  };
  if (email) h["X-User-Email"] = email;
  return h;
}

function getClientIp(): string {
  try {
    const key = Symbol.for("tanstack-start:event-storage");
    const storage = (
      globalThis as unknown as Record<
        symbol,
        {
          getStore?: () => { h3Event?: { req?: { headers?: Record<string, string | string[]> } } };
        }
      >
    )[key];
    const headers = storage?.getStore?.()?.h3Event?.req?.headers;
    if (!headers) return "";
    const first = (value?: string | string[]) =>
      Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
    return (
      first(headers["cf-connecting-ip"]) ||
      first(headers["x-forwarded-for"]).split(",")[0]?.trim() ||
      first(headers["x-real-ip"])
    );
  } catch {
    return "";
  }
}

async function resolveSession(): Promise<{ sub: string; email: string } | null> {
  const raw = getCookie(SESSION_COOKIE);
  if (!raw) return null;
  const ip = getClientIp();
  return resolveSessionFromToken(raw, ip);
}

export const proxyWorkoutPlan = createServerFn({ method: "GET" }).handler(async () => {
  const session = await resolveSession();
  if (!session) return { error: "not authenticated" };
  const res = await fetch(`${apiUrl()}/v1/workout/today`, {
    method: "GET",
    headers: authHeaders(session.sub),
  });
  if (!res.ok) return { error: "workout plan not found" };
  return await res.json();
});

const TOOL_ADVICE_PATHS = new Set([
  "/v1/tools/bmi-advice",
  "/v1/tools/sleep-advice",
  "/v1/tools/injury-advice",
  "/v1/tools/form-advice",
]);

export const proxyToolAdvice = createServerFn({ method: "GET" })
  .validator((d: unknown) => d as { path: string })
  .handler(async ({ data }) => {
    const session = await resolveSession();
    if (!session || !TOOL_ADVICE_PATHS.has(data?.path)) return { tips: [] };
    const res = await fetch(`${apiUrl()}${data.path}`, {
      headers: authHeaders(session.sub),
      redirect: "manual",
    });
    if (!res.ok) return { tips: [] };
    const json = await res.json();
    const plan = json?.data?.plan ?? [];
    return { tips: Array.isArray(plan) ? plan : [] };
  });

// ---------------------------------------------------------------------------
// REST proxies (GraphQL was removed when the backend moved to Workers + D1)
// ---------------------------------------------------------------------------

export const proxyMe = createServerFn({ method: "GET" }).handler(async () => {
  const session = await resolveSession();
  if (!session) return { error: "not authenticated" };
  const res = await fetch(`${apiUrl()}/v1/user/me`, {
    method: "GET",
    headers: authHeaders(session.sub, session.email),
  });
  if (!res.ok) return { error: "not found" };
  const body = await res.json();
  return body?.data ?? { user: null, profile: null };
});

export const proxyUpdateProfile = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as Record<string, unknown>)
  .handler(async ({ data }) => {
    const session = await resolveSession();
    if (!session) return { error: "not authenticated" };
    const res = await fetch(`${apiUrl()}/v1/user/profile`, {
      method: "PUT",
      headers: authHeaders(session.sub, session.email),
      body: JSON.stringify(data),
    });
    if (!res.ok) return { error: "update failed" };
    const body = await res.json();
    return body?.data ?? {};
  });

export const proxyCoachSessions = createServerFn({ method: "GET" }).handler(async () => {
  const session = await resolveSession();
  if (!session) return [];
  const res = await fetch(`${apiUrl()}/v1/coach/sessions`, {
    method: "GET",
    headers: authHeaders(session.sub, session.email),
  });
  if (!res.ok) return [];
  return (await res.json()) as Array<{ id: string; title: string; message_count: number }>;
});

export const proxyCoachQuota = createServerFn({ method: "GET" }).handler(async () => {
  const session = await resolveSession();
  if (!session) return null;
  const res = await fetch(`${apiUrl()}/v1/coach/quota`, {
    method: "GET",
    headers: authHeaders(session.sub, session.email),
  });
  if (!res.ok) return null;
  return (await res.json()) as {
    used: number;
    limit: number;
    tier: string;
    windows?: import("@/utils/sse").QuotaWindow[];
    resetAt?: number | null;
  };
});

const ADMIN_COOKIE = "fitmentor_admin";

function apiKeyHeaders(): Record<string, string> {
  return {
    "X-Api-Key": getEnv("API_SHARED_SECRET") ?? "",
    "Content-Type": "application/json",
  };
}

function setAdminCookie(token: string) {
  setResponseHeader(
    "Set-Cookie",
    `${ADMIN_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200`,
  );
}

export const proxyAdminUnlock = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { username: string; password: string })
  .handler(async ({ data }) => {
    try {
      const res = await fetch(`${apiUrl()}/v1/admin/unlock`, {
        method: "POST",
        headers: apiKeyHeaders(),
        body: JSON.stringify(data),
      });
      const body: any = await res.json().catch(() => null);
      if (!res.ok) {
        return {
          ok: false as const,
          error: body?.error?.message ?? "Could not unlock admin",
        };
      }
      if (body?.token) {
        setAdminCookie(body.token);
        return { ok: true as const, requiresTotp: false as const };
      }
      if (body?.requiresTotp && body?.challenge) {
        return { ok: true as const, requiresTotp: true as const, challenge: body.challenge as string };
      }
      return { ok: false as const, error: "Unexpected response from server" };
    } catch {
      return { ok: false as const, error: "Could not reach the server" };
    }
  });

export const proxyAdminUnlockVerify = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { code: string; challenge: string })
  .handler(async ({ data }) => {
    try {
      const res = await fetch(`${apiUrl()}/v1/admin/unlock/verify`, {
        method: "POST",
        headers: apiKeyHeaders(),
        body: JSON.stringify(data),
      });
      const body: any = await res.json().catch(() => null);
      if (!res.ok || !body?.token) {
        return {
          ok: false as const,
          error: body?.error?.message ?? "Invalid code",
        };
      }
      setAdminCookie(body.token);
      return { ok: true as const };
    } catch {
      return { ok: false as const, error: "Could not reach the server" };
    }
  });

export const proxyAdminUnlockStatus = createServerFn({ method: "GET" }).handler(async () => {
  const token = getCookie(ADMIN_COOKIE);
  if (!token) return { valid: false };
  try {
    const res = await fetch(`${apiUrl()}/v1/admin/unlock/status`, {
      method: "POST",
      headers: { ...apiKeyHeaders(), "X-Admin-Token": token },
      body: JSON.stringify({}),
    });
    const body: any = await res.json().catch(() => null);
    return { valid: Boolean(body?.valid) };
  } catch {
    return { valid: false };
  }
});

export const proxyAdminLock = createServerFn({ method: "POST" }).handler(async () => {
  setResponseHeader(
    "Set-Cookie",
    `${ADMIN_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`,
  );
  return { ok: true as const };
});

async function adminFetch(path: string, init?: RequestInit) {
  const session = await resolveSession();
  const adminToken = getCookie(ADMIN_COOKIE);
  if (!session && !adminToken) return null;
  const res = await fetch(`${apiUrl()}${path}`, {
    ...init,
    headers: {
      ...(session
        ? authHeaders(session.sub, session.email)
        : {
            "X-Api-Key": getEnv("API_SHARED_SECRET") ?? "",
            "X-User-Id": "admin-console",
            "Content-Type": "application/json",
          }),
      ...(adminToken ? { "X-Admin-Token": adminToken } : {}),
      ...((init?.headers as Record<string, string> | undefined) ?? {}),
    },
  });
  if (!res.ok) return null;
  return res.json();
}

export const recordLandingVisit = createServerFn({ method: "POST" })
  .validator((d: { source?: string } | undefined) => d ?? {})
  .handler(async ({ data }) => {
    try {
      await fetch(`${apiUrl()}/v1/analytics/landing-visit`, {
        method: "POST",
        headers: apiKeyHeaders(),
        body: JSON.stringify({ source: data?.source ?? "" }),
      });
    } catch {
      // analytics is fire-and-forget
    }
    return { ok: true as const };
  });

export const proxyAdminOverview = createServerFn({ method: "GET" })
  .validator((d: unknown) => d as { days?: number })
  .handler(async ({ data }) => {
    const suffix = data.days ? `?days=${data.days}` : "";
    return (await adminFetch(`/v1/admin/overview${suffix}`)) as
      | import("@/utils/admin").AdminOverview
      | null;
  });

export const proxyAdminUsers = createServerFn({ method: "GET" })
  .validator(
    (d: unknown) =>
      d as {
        q?: string;
        limit?: number;
        offset?: number;
        sort?: string;
        plan?: string;
        kind?: string;
      },
  )
  .handler(async ({ data }) => {
    const params = new URLSearchParams();
    if (data.q) params.set("q", data.q);
    if (data.limit) params.set("limit", String(data.limit));
    if (data.offset) params.set("offset", String(data.offset));
    if (data.sort) params.set("sort", data.sort);
    if (data.plan) params.set("plan", data.plan);
    if (data.kind) params.set("kind", data.kind);
    const suffix = params.toString() ? `?${params.toString()}` : "";
    return (await adminFetch(`/v1/admin/users${suffix}`)) as {
      users: import("@/utils/admin").AdminUserRow[];
      total: number;
    } | null;
  });

export const proxyAdminUserDetail = createServerFn({ method: "GET" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    return (await adminFetch(`/v1/admin/users/${encodeURIComponent(data.id)}`)) as
      | import("@/utils/admin").AdminUserDetail
      | null;
  });

export const proxyAdminUserAction = createServerFn({ method: "POST" })
  .validator(
    (d: unknown) =>
      d as {
        id: string;
        action: "ban" | "unban" | "reset-quota" | "grant-quota" | "comp-plan" | "preview";
        reason?: string;
        amount?: number;
        tier?: string;
        days?: number;
      },
  )
  .handler(async ({ data }) => {
    const { id, action, ...body } = data;
    return adminFetch(`/v1/admin/users/${encodeURIComponent(id)}/${action}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
  });

export const proxyAdminDeleteUser = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    return adminFetch(`/v1/admin/users/${encodeURIComponent(data.id)}`, {
      method: "DELETE",
    });
  });

export const proxyAdminExportUser = createServerFn({ method: "GET" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    return adminFetch(`/v1/admin/users/${encodeURIComponent(data.id)}/export`);
  });

export const proxyAdminBroadcasts = createServerFn({ method: "GET" }).handler(async () => {
  return (await adminFetch("/v1/admin/broadcasts")) as {
    broadcasts: import("@/utils/admin").AdminBroadcast[];
  } | null;
});

export const proxyAdminCreateBroadcast = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { text: string; expiresInHours?: number })
  .handler(async ({ data }) => {
    return adminFetch("/v1/admin/broadcasts", {
      method: "POST",
      body: JSON.stringify(data),
    });
  });

export const proxyAdminCancelBroadcast = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    return adminFetch(`/v1/admin/broadcasts/${encodeURIComponent(data.id)}/cancel`, {
      method: "POST",
      body: JSON.stringify({}),
    });
  });

export const proxyLatestBroadcast = createServerFn({ method: "GET" }).handler(async () => {
  return (await adminFetch("/v1/broadcasts/latest")) as {
    broadcast: import("@/utils/admin").AdminBroadcast | null;
  } | null;
});

export const proxyAdminAudit = createServerFn({ method: "GET" })
  .validator((d: unknown) => d as { limit?: number })
  .handler(async ({ data }) => {
    const suffix = data.limit ? `?limit=${data.limit}` : "";
    return (await adminFetch(`/v1/admin/audit${suffix}`)) as {
      audit: import("@/utils/admin").AdminAuditRow[];
    } | null;
  });

export const proxyAdminCleanup = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { dryRun?: boolean; confirm?: string })
  .handler(async ({ data }) => {
    return (await adminFetch("/v1/admin/cleanup-test-data", {
      method: "POST",
      body: JSON.stringify(data),
    })) as import("@/utils/admin").CleanupReport | null;
  });

export const proxyCoachSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    const session = await resolveSession();
    if (!session) return null;
    const res = await fetch(`${apiUrl()}/v1/coach/sessions/${encodeURIComponent(data.id)}`, {
      method: "GET",
      headers: authHeaders(session.sub, session.email),
    });
    if (!res.ok) return null;
    return await res.json();
  });

export const proxyDeleteCoachSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    const session = await resolveSession();
    if (!session) return false;
    const res = await fetch(`${apiUrl()}/v1/coach/sessions/${encodeURIComponent(data.id)}`, {
      method: "DELETE",
      headers: authHeaders(session.sub, session.email),
    });
    return res.ok;
  });

export const proxyRenameCoachSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { id: string; title: string })
  .handler(async ({ data }) => {
    const session = await resolveSession();
    if (!session) return null;
    const res = await fetch(`${apiUrl()}/v1/coach/sessions/${encodeURIComponent(data.id)}`, {
      method: "PATCH",
      headers: authHeaders(session.sub, session.email),
      body: JSON.stringify({ title: data.title }),
    });
    if (!res.ok) return null;
    return await res.json();
  });

export const proxyCreateCoachSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => (d ?? {}) as { title?: string })
  .handler(async ({ data }) => {
    const session = await resolveSession();
    if (!session) return null;
    const res = await fetch(`${apiUrl()}/v1/coach/sessions`, {
      method: "POST",
      headers: authHeaders(session.sub, session.email),
      body: JSON.stringify({ title: data?.title }),
    });
    if (!res.ok) return null;
    return await res.json();
  });
export const proxyCheckout = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { tier: string })
  .handler(async ({ data }) => {
    const session = await resolveSession();
    if (!session) return { error: "not authenticated" };

    const tier = data.tier;
    if (tier !== "premium" && tier !== "pro" && tier !== "unlimited") {
      return { error: "Invalid tier" };
    }

    const returnTo = typeof (data as any).returnTo === "string" ? (data as any).returnTo : "/settings";
    const res = await fetch(`${apiUrl()}/v1/subscriptions/checkout`, {
      method: "POST",
      headers: authHeaders(session.sub),
      body: JSON.stringify({ tier, returnTo }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      const message = body?.error?.message;
      return { error: typeof message === "string" && message ? message : "payment_service_error" };
    }
    return body;
  });

export const proxyMealPlan = createServerFn({ method: "GET" }).handler(async () => {
  const session = await resolveSession();
  if (!session) return { error: "not authenticated" };
  const res = await fetch(`${apiUrl()}/v1/meal/today`, {
    method: "GET",
    headers: authHeaders(session.sub),
  });
  if (!res.ok) return { error: "meal plan not found" };
  return await res.json();
});
