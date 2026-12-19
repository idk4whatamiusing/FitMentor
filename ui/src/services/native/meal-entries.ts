import { request, ApiError } from "./http";
import type { MealEntry, NewMealEntry } from "@/utils/meal-entries";

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function callApi<T>(path: string, method = "GET", body?: unknown): Promise<Result<T>> {
  try {
    const response = await request<{ data: T }>(path, {
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { ok: true, data: response.data };
  } catch (error) {
    return {
      ok: false,
      error:
        error instanceof ApiError && error.status === 401
          ? "Sign in to log meals."
          : "Meal sync is unavailable. Please try again.",
    };
  }
}

export async function listMeals(opts: { data: string }) {
  return callApi<{ meals: MealEntry[] }>(`/v1/meals?date=${encodeURIComponent(opts.data)}`);
}

export async function createMeal(opts: { data: NewMealEntry }) {
  return callApi<{ meal: MealEntry }>("/v1/meals", "POST", opts.data);
}

export async function deleteMeal(opts: { data: string }) {
  try {
    await request(`/v1/meals/${encodeURIComponent(opts.data)}`, { method: "DELETE" });
    return { ok: true, error: "" };
  } catch {
    return { ok: false, error: "Couldn’t remove this meal. Try again." };
  }
}
