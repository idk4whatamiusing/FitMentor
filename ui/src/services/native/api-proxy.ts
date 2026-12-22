// Native replacement for `@/services/api-proxy`.
import { ApiError, request, requestOrNull } from "./http";
import type { PrescriptionReview } from "@/utils/prescription";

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

export async function proxyCoachSessions(): Promise<CoachSessionRow[]> {
  const body = await requestOrNull<CoachSessionRow[]>("/v1/coach/sessions");
  return Array.isArray(body) ? body : [];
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

export async function proxyCheckout(opts: { data: { tier: string } }) {
  const tier = opts.data.tier;
  if (tier !== "premium" && tier !== "pro") return { error: "Invalid tier" };
  try {
    const body = await request<Record<string, unknown>>("/v1/subscriptions/checkout", {
      method: "POST",
      body: JSON.stringify({ tier }),
    });
    return body;
  } catch {
    return { error: "payment_service_error" };
  }
}

export async function proxyMealPlan(): Promise<unknown> {
  const body = await requestOrNull<Record<string, unknown>>("/v1/meal/today");
  return body ?? { error: "meal plan not found" };
}

type VisionReview =
  | { kind: "meal"; image: string; food_only_confirmed?: boolean }
  | { kind: "exercise"; exercise: string; frames: string[] }
  | { kind: "prescription"; image: string };

export async function reviewVision(opts: { data: VisionReview }): Promise<{
  error?: string;
  meal?: { name: string; calories: number; protein: number; carbs: number; fat: number };
  feedback?: { observable: boolean; cue: string };
  prescription?: PrescriptionReview;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 70_000);
  try {
    return await request("/v1/vision/review", {
      method: "POST",
      body: JSON.stringify(opts.data),
      signal: controller.signal,
    });
  } catch (error) {
    if (error instanceof ApiError && error.message.includes("daily AI allowance")) {
      return {
        error: "Image analysis has reached today's AI allowance. Try again after it resets.",
      };
    }
    if (error instanceof ApiError && error.message.includes("Daily AI limit reached")) {
      return { error: "Daily AI limit reached. Try again after it resets." };
    }
    return { error: "Image analysis timed out or is unavailable. Please try again." };
  } finally {
    clearTimeout(timeout);
  }
}
