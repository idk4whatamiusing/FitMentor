// Native replacement for `@/services/api-proxy`.
import { ApiError, request, requestOrNull } from "./http";

export type CoachSessionRow = {
  id: string;
  title: string;
  message_count: number;
};

export async function proxyWorkoutPlan(): Promise<unknown> {
  const body = await requestOrNull<Record<string, unknown>>("/v1/workout/today");
  return body ?? { error: "workout plan not found" };
}

export async function proxyToolAdvice(opts: {
  data: { path: string };
}): Promise<{ tips: unknown[] }> {
  const body = await requestOrNull<{ data?: { plan?: unknown[] } }>(opts.data.path);
  const plan = body?.data?.plan ?? [];
  return { tips: Array.isArray(plan) ? plan : [] };
}

export async function proxyMe(): Promise<{
  user?: unknown;
  profile?: unknown;
  error?: string;
}> {
  try {
    const body = await request<{ data?: { user: unknown; profile: unknown } }>("/v1/user/me");
    return body?.data ?? { user: null, profile: null };
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      return { error: "not authenticated" };
    }
    throw error;
  }
}

export async function proxyUpdateProfile(opts: {
  data: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  const body = await request<{ data?: Record<string, unknown> }>("/v1/user/profile", {
    method: "PUT",
    body: JSON.stringify(opts.data),
  });
  return body?.data ?? {};
}

export async function proxyAdminOverview(opts?: {
  data: { days?: number };
}): Promise<import("@/utils/admin").AdminOverview | null> {
  const suffix = opts?.data?.days ? `?days=${opts.data.days}` : "";
  return requestOrNull(`/v1/admin/overview${suffix}`);
}

export async function proxyAdminUsers(opts: {
  data: {
    q?: string;
    limit?: number;
    offset?: number;
    sort?: string;
    plan?: string;
    kind?: string;
  };
}): Promise<{
  users: import("@/utils/admin").AdminUserRow[];
  total: number;
} | null> {
  const params = new URLSearchParams();
  if (opts.data.q) params.set("q", opts.data.q);
  if (opts.data.limit) params.set("limit", String(opts.data.limit));
  if (opts.data.offset) params.set("offset", String(opts.data.offset));
  if (opts.data.sort) params.set("sort", opts.data.sort);
  if (opts.data.plan) params.set("plan", opts.data.plan);
  if (opts.data.kind) params.set("kind", opts.data.kind);
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return requestOrNull(`/v1/admin/users${suffix}`);
}

export async function proxyAdminUserDetail(opts: {
  data: { id: string };
}): Promise<import("@/utils/admin").AdminUserDetail | null> {
  return requestOrNull(`/v1/admin/users/${encodeURIComponent(opts.data.id)}`);
}

export async function proxyAdminUserAction(opts: {
  data: {
    id: string;
    action: "ban" | "unban" | "reset-quota" | "grant-quota" | "comp-plan" | "preview";
    reason?: string;
    amount?: number;
    tier?: string;
    days?: number;
  };
}): Promise<Record<string, unknown> | null> {
  const { id, action, ...body } = opts.data;
  return requestOrNull(`/v1/admin/users/${encodeURIComponent(id)}/${action}`, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export async function proxyAdminDeleteUser(opts: {
  data: { id: string };
}): Promise<Record<string, unknown> | null> {
  return requestOrNull(`/v1/admin/users/${encodeURIComponent(opts.data.id)}`, {
    method: "DELETE",
  });
}

export async function proxyAdminExportUser(opts: {
  data: { id: string };
}): Promise<Record<string, unknown> | null> {
  return requestOrNull(`/v1/admin/users/${encodeURIComponent(opts.data.id)}/export`);
}

export async function proxyAdminBroadcasts(): Promise<{
  broadcasts: import("@/utils/admin").AdminBroadcast[];
} | null> {
  return requestOrNull("/v1/admin/broadcasts");
}

export async function proxyAdminCreateBroadcast(opts: {
  data: { text: string; expiresInHours?: number };
}): Promise<Record<string, unknown> | null> {
  return requestOrNull("/v1/admin/broadcasts", {
    method: "POST",
    body: JSON.stringify(opts.data),
  });
}

export async function proxyAdminCancelBroadcast(opts: {
  data: { id: string };
}): Promise<Record<string, unknown> | null> {
  return requestOrNull(`/v1/admin/broadcasts/${encodeURIComponent(opts.data.id)}/cancel`, {
    method: "POST",
    body: JSON.stringify({}),
  });
}

export async function proxyLatestBroadcast(): Promise<{
  broadcast: import("@/utils/admin").AdminBroadcast | null;
} | null> {
  return requestOrNull("/v1/broadcasts/latest");
}

export async function proxyAdminAudit(opts: {
  data: { limit?: number };
}): Promise<{ audit: import("@/utils/admin").AdminAuditRow[] } | null> {
  const suffix = opts.data.limit ? `?limit=${opts.data.limit}` : "";
  return requestOrNull(`/v1/admin/audit${suffix}`);
}

export async function proxyAdminCleanup(opts: {
  data: { dryRun?: boolean; confirm?: string };
}): Promise<import("@/utils/admin").CleanupReport | null> {
  return requestOrNull("/v1/admin/cleanup-test-data", {
    method: "POST",
    body: JSON.stringify(opts.data),
  });
}

export async function proxyCoachSessions(): Promise<CoachSessionRow[]> {
  const body = await requestOrNull<CoachSessionRow[]>("/v1/coach/sessions");
  return Array.isArray(body) ? body : [];
}

export async function proxyCoachQuota(): Promise<{
  used: number;
  limit: number;
  tier: string;
  windows?: import("@/utils/sse").QuotaWindow[];
  resetAt?: number | null;
} | null> {
  return requestOrNull<{
    used: number;
    limit: number;
    tier: string;
    windows?: import("@/utils/sse").QuotaWindow[];
    resetAt?: number | null;
  }>("/v1/coach/quota");
}

export async function proxyCoachSession(opts: { data: { id: string } }) {
  return requestOrNull<Record<string, unknown>>(
    `/v1/coach/sessions/${encodeURIComponent(opts.data.id)}`,
  );
}

export async function proxyDeleteCoachSession(opts: { data: { id: string } }): Promise<boolean> {
  try {
    await request(`/v1/coach/sessions/${encodeURIComponent(opts.data.id)}`, {
      method: "DELETE",
    });
    return true;
  } catch {
    return false;
  }
}

export async function proxyRenameCoachSession(opts: { data: { id: string; title: string } }) {
  return requestOrNull<Record<string, unknown>>(
    `/v1/coach/sessions/${encodeURIComponent(opts.data.id)}`,
    { method: "PATCH", body: JSON.stringify({ title: opts.data.title }) },
  );
}

export async function proxyCreateCoachSession(opts?: { data?: { title?: string } }) {
  return requestOrNull<{ id: string }>("/v1/coach/sessions", {
    method: "POST",
    body: JSON.stringify({ title: opts?.data?.title }),
  });
}

export async function proxyCheckout(opts: { data: { tier: string; returnTo?: string } }) {
  const tier = opts.data.tier;
  if (tier !== "premium" && tier !== "pro" && tier !== "unlimited") {
    return { error: "Invalid tier" };
  }
  try {
    const body = await request<Record<string, unknown>>("/v1/subscriptions/checkout", {
      method: "POST",
      body: JSON.stringify({ tier, returnTo: opts.data.returnTo ?? "/settings" }),
    });
    return body;
  } catch (error) {
    // request() embeds the API error envelope in its message — surface the
    // server's own message instead of a generic failure when available.
    const raw = error instanceof Error ? error.message : "";
    const start = raw.indexOf("{");
    if (start >= 0) {
      try {
        const parsed = JSON.parse(raw.slice(start));
        const message = parsed?.error?.message;
        if (typeof message === "string" && message) return { error: message };
      } catch {
        // fall through to the generic message
      }
    }
    return { error: "payment_service_error" };
  }
}

export async function proxySubscriptionPortal(): Promise<
  { portal_url: string } | { error: string }
> {
  try {
    const body = await request<{ portal_url?: unknown }>("/v1/subscriptions/portal-session", {
      method: "POST",
      body: JSON.stringify({}),
    });
    if (typeof body.portal_url === "string" && body.portal_url.startsWith("https://")) {
      return { portal_url: body.portal_url };
    }
    return { error: "billing_portal_unavailable" };
  } catch (error) {
    const raw = error instanceof Error ? error.message : "";
    const start = raw.indexOf("{");
    if (start >= 0) {
      try {
        const parsed = JSON.parse(raw.slice(start));
        const message = parsed?.error?.message;
        if (typeof message === "string" && message) return { error: message };
      } catch {
        // fall through to the generic message
      }
    }
    return { error: "billing_portal_unavailable" };
  }
}

export async function proxyMealPlan(): Promise<unknown> {
  const body = await requestOrNull<Record<string, unknown>>("/v1/meal/today");
  return body ?? { error: "meal plan not found" };
}

function adminErrorMessage(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : "";
  const start = raw.indexOf("{");
  if (start >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(start));
      const message = parsed?.error?.message;
      if (typeof message === "string" && message) return message;
    } catch {
      // fall through
    }
  }
  return fallback;
}

export async function proxyAdminUnlock(opts: {
  data: { username: string; password: string };
}): Promise<
  | { ok: true; requiresTotp: false }
  | { ok: true; requiresTotp: true; challenge: string }
  | { ok: false; error: string }
> {
  try {
    const body = await request<{
      token?: string;
      requiresTotp?: boolean;
      challenge?: string;
      error?: { message?: string };
    }>("/v1/admin/unlock", {
      method: "POST",
      body: JSON.stringify(opts.data),
      keepSessionOn401: true,
    });
    if (body?.token) {
      try {
        localStorage.setItem("fitmentor.adminToken", body.token);
      } catch {
        // storage unavailable
      }
      return { ok: true, requiresTotp: false };
    }
    if (body?.requiresTotp && body?.challenge) {
      return { ok: true, requiresTotp: true, challenge: body.challenge };
    }
    return { ok: false, error: "Unexpected response from server" };
  } catch (e) {
    return { ok: false, error: adminErrorMessage(e, "Could not unlock admin") };
  }
}

export async function proxyAdminUnlockVerify(opts: {
  data: { code: string; challenge: string };
}): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const body = await request<{ token?: string; error?: { message?: string } }>(
      "/v1/admin/unlock/verify",
      {
        method: "POST",
        body: JSON.stringify(opts.data),
        keepSessionOn401: true,
      },
    );
    if (body?.token) {
      try {
        localStorage.setItem("fitmentor.adminToken", body.token);
      } catch {
        // storage unavailable
      }
      return { ok: true };
    }
    return { ok: false, error: "Invalid code" };
  } catch (e) {
    return { ok: false, error: adminErrorMessage(e, "Invalid code") };
  }
}

export async function proxyAdminUnlockStatus(): Promise<{ valid: boolean }> {
  try {
    const body = await request<{ valid?: unknown }>("/v1/admin/unlock/status", {
      method: "POST",
      body: JSON.stringify({}),
      keepSessionOn401: true,
    });
    return { valid: Boolean(body?.valid) };
  } catch {
    return { valid: false };
  }
}

export async function proxyAdminLock(): Promise<{ ok: true }> {
  try {
    localStorage.removeItem("fitmentor.adminToken");
  } catch {
    // storage unavailable
  }
  return { ok: true };
}

export async function recordLandingVisit(_opts?: { data?: { source?: string } }) {
  return { ok: true as const };
}
