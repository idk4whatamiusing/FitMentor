import { createServerFn } from "@tanstack/react-start";
import { getEnv } from "@/utils/env";
import { bearerHeaders, getSessionToken } from "@/utils/web-session";
import type { MealEntry, NewMealEntry } from "@/utils/meal-entries";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

function apiUrl(): string {
  return getEnv("API_URL").replace(/\/+$/, "");
}

async function callApi<T>(path: string, method = "GET", body?: unknown): Promise<Result<T>> {
  const token = getSessionToken();
  if (!token || !apiUrl()) return { ok: false, error: "Sign in to log meals." };
  try {
    const response = await fetch(`${apiUrl()}${path}`, {
      method,
      headers: bearerHeaders(token, { "Content-Type": "application/json" }),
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
    const token = getSessionToken();
    if (!token || !apiUrl()) return { ok: false, error: "Sign in to manage meals." };
    try {
      const response = await fetch(`${apiUrl()}/v1/meals/${encodeURIComponent(data)}`, {
        method: "DELETE",
        headers: bearerHeaders(token),
        signal: AbortSignal.timeout(20_000),
      });
      return response.ok
        ? { ok: true, error: "" }
        : { ok: false, error: "Couldn’t remove this meal. Try again." };
    } catch {
      return { ok: false, error: "Meal sync timed out. Please try again." };
    }
  });
