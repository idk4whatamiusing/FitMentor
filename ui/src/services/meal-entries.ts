import { createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { getRequestClientIp, resolveSessionFromToken } from "@/utils/session";
import { getEnv } from "@/utils/env";
import type { MealEntry, NewMealEntry } from "@/utils/meal-entries";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function callApi<T>(path: string, method = "GET", body?: unknown): Promise<Result<T>> {
  const raw = getCookie("fitmentor_session");
  const session = raw ? await resolveSessionFromToken(raw, getRequestClientIp()) : null;
  const secret = getEnv("API_SHARED_SECRET");
  if (!session || !secret) return { ok: false, error: "Sign in to log meals." };
  try {
    const response = await fetch(`${getEnv("API_URL")}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": secret,
        "X-User-Id": session.sub,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20_000),
    });
    const result = (await response.json().catch(() => null)) as {
      data?: T;
      error?: { message?: string };
    } | null;
    if (!response.ok || !result?.data) {
      return {
        ok: false,
        error:
          response.status === 400
            ? (result?.error?.message ?? "Check the meal details and try again.")
            : "Meal sync is unavailable. Please try again.",
      };
    }
    return { ok: true, data: result.data };
  } catch {
    return { ok: false, error: "Meal sync timed out. Please try again." };
  }
}

export const listMeals = createServerFn({ method: "GET" })
  .validator((date: unknown) => date as string)
  .handler(({ data }) =>
    callApi<{ meals: MealEntry[] }>(`/v1/meals?date=${encodeURIComponent(data)}`),
  );

export const createMeal = createServerFn({ method: "POST" })
  .validator((entry: unknown) => entry as NewMealEntry)
  .handler(({ data }) => callApi<{ meal: MealEntry }>("/v1/meals", "POST", data));

export const deleteMeal = createServerFn({ method: "POST" })
  .validator((id: unknown) => id as string)
  .handler(async ({ data }) => {
    const raw = getCookie("fitmentor_session");
    const session = raw ? await resolveSessionFromToken(raw, getRequestClientIp()) : null;
    const secret = getEnv("API_SHARED_SECRET");
    if (!session || !secret) return { ok: false, error: "Sign in to manage meals." };
    try {
      const response = await fetch(`${getEnv("API_URL")}/v1/meals/${encodeURIComponent(data)}`, {
        method: "DELETE",
        headers: { "X-Api-Key": secret, "X-User-Id": session.sub },
        signal: AbortSignal.timeout(20_000),
      });
      return response.ok
        ? { ok: true, error: "" }
        : { ok: false, error: "Couldn’t remove this meal. Try again." };
    } catch {
      return { ok: false, error: "Meal sync timed out. Please try again." };
    }
  });
