import { createServerFn } from "@tanstack/react-start";
import type { Profile, DailyLog } from "@fitmentor/shared";
import { getEnv } from "@/utils/env";
import { bearerHeaders, getSessionToken } from "@/utils/web-session";
import { emptyMilestones, type MilestoneAward, type MilestonesResponse } from "@/utils/milestones";

const API_URL = () => getEnv("API_URL").replace(/\/+$/, "");

function userHeaders(token: string, extra: Record<string, string> = {}): Record<string, string> {
  return bearerHeaders(token, { "Content-Type": "application/json", ...extra });
}

export const fetchProfile = createServerFn({ method: "GET" }).handler(async () => {
  const token = getSessionToken();
  if (!token) return null;
  const res = await fetch(`${API_URL()}/v1/user/me`, {
    headers: userHeaders(token),
  });
  if (!res.ok) return null;
  const json: unknown = await res.json();
  const data = (json as Record<string, unknown>).data as Record<string, unknown> | undefined;
  const profile = data?.profile as Record<string, unknown> | undefined;
  if (!profile?.name) return null;

  return profile as unknown as Profile;
});

export const syncProfile = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as Profile)
  .handler(async ({ data: profile }) => {
    const token = getSessionToken();
    if (!token) return { ok: false, error: "no_session" } as const;

    const headers = userHeaders(token);

    // Ensure the API has a user row before saving the profile.
    await fetch(`${API_URL()}/v1/user/me`, { headers }).catch(() => {});

    const body = {
      name: profile.name,
      age: profile.age,
      gender: profile.gender,
      heightCm: profile.heightCm,
      weightKg: profile.weightKg,
      goal: profile.goal,
      place: profile.place,
      experience: profile.experience,
      diet: profile.diet,
      daysPerWeek: profile.daysPerWeek,
      budgetPerDay: profile.budgetPerDay,
      healthConditions: profile.healthConditions,
      healthConsentVersion: profile.healthConsentVersion ?? undefined,
      avatarStyle: profile.avatarStyle ?? null,
      avatarSeed: profile.avatarSeed ?? null,
      avatarColor: profile.avatarColor ?? null,
      notificationPrefs: profile.notificationPrefs ?? { reply: true, reshare: true, follow: true },
    };

    const res = await fetch(`${API_URL()}/v1/user/profile`, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      return { ok: false, error: `backend_error: ${res.status} ${text.slice(0, 200)}` } as const;
    }

    return { ok: true } as const;
  });

export const requestAvatarUpload = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { contentType: string; size: number })
  .handler(async ({ data }) => {
    const token = getSessionToken();
    if (!token) return null;
    const res = await fetch(`${API_URL()}/v1/user/avatar/upload-url`, {
      method: "POST",
      headers: userHeaders(token),
      body: JSON.stringify(data),
    });
    if (!res.ok) return null;
    return (await res.json()) as {
      data?: {
        uploadUrl: string;
        key: string;
        expiresIn: number;
        headers: Record<string, string>;
      };
    };
  });

export const saveAvatar = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { key: string })
  .handler(async ({ data }) => {
    const token = getSessionToken();
    if (!token) return null;
    const res = await fetch(`${API_URL()}/v1/user/avatar`, {
      method: "POST",
      headers: userHeaders(token),
      body: JSON.stringify(data),
    });
    if (!res.ok) return null;
    return (await res.json()) as { data?: { profile?: Profile } };
  });

export const removeAvatar = createServerFn({ method: "POST" }).handler(async () => {
  const token = getSessionToken();
  if (!token) return null;
  const res = await fetch(`${API_URL()}/v1/user/avatar`, {
    method: "DELETE",
    headers: userHeaders(token),
  });
  if (!res.ok) return null;
  return (await res.json()) as { data?: { profile?: Profile } };
});

export const syncWorkoutDone = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { workoutDone: boolean })
  .handler(async ({ data: { workoutDone } }) => {
    const token = getSessionToken();
    if (!token) return { ok: false };
    const res = await fetch(`${API_URL()}/v1/logs/today`, {
      method: "PUT",
      headers: userHeaders(token),
      body: JSON.stringify({ workoutDone }),
    });
    const json = (await res.json().catch(() => null)) as {
      data?: { awarded?: MilestoneAward[] };
    } | null;
    return { ok: res.ok, awarded: json?.data?.awarded ?? [] };
  });

export const fetchSubscription = createServerFn({ method: "POST" }).handler(async () => {
  const token = getSessionToken();
  if (!token) return { data: { subscription: null } };
  const res = await fetch(`${API_URL()}/v1/user/subscription`, {
    method: "GET",
    headers: userHeaders(token),
  });
  if (!res.ok) return { data: { subscription: null } };
  return res.json();
});

export const fetchLogRange = createServerFn({ method: "GET" })
  .validator((d: unknown) => d as { from: string; to: string })
  .handler(async ({ data }) => {
    const token = getSessionToken();
    if (!token) return [] as DailyLog[];
    const url = `${API_URL()}/v1/logs?from=${encodeURIComponent(data.from)}&to=${encodeURIComponent(data.to)}`;
    const res = await fetch(url, { headers: userHeaders(token) });
    if (!res.ok) return [] as DailyLog[];
    const json = (await res.json()) as { data?: { logs?: DailyLog[] } };
    return json?.data?.logs ?? [];
  });

function isEmptyLog(log: DailyLog) {
  return (
    !log.water &&
    !log.sleep &&
    !log.steps &&
    !log.proteinG &&
    !log.workoutDone &&
    !(log.weightKg && log.weightKg > 0)
  );
}

export const upsertTodayLog = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as DailyLog)
  .handler(async ({ data }) => {
    if (isEmptyLog(data)) return { ok: true, awarded: [] as MilestoneAward[] };
    const token = getSessionToken();
    if (!token) return { ok: false, awarded: [] as MilestoneAward[] };
    const res = await fetch(`${API_URL()}/v1/logs/today`, {
      method: "PUT",
      headers: userHeaders(token),
      body: JSON.stringify({
        water: data.water,
        sleep: data.sleep,
        steps: data.steps,
        proteinG: data.proteinG,
        ...(data.workoutDone ? { workoutDone: true } : {}),
        weightKg: data.weightKg ?? null,
      }),
    });
    if (!res.ok) return { ok: false, awarded: [] as MilestoneAward[] };
    const json = (await res.json().catch(() => null)) as {
      data?: { awarded?: MilestoneAward[] };
    } | null;
    return { ok: true, awarded: json?.data?.awarded ?? [] };
  });

export const fetchMilestones = createServerFn({ method: "GET" }).handler(
  async (): Promise<MilestonesResponse> => {
    const token = getSessionToken();
    if (!token) return emptyMilestones();
    const res = await fetch(`${API_URL()}/v1/milestones`, {
      headers: userHeaders(token),
    });
    if (!res.ok) return emptyMilestones();
    const json = (await res.json()) as { data?: MilestonesResponse };
    return json?.data ?? emptyMilestones();
  },
);

export const syncLocalLogs = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { logs: DailyLog[] })
  .handler(async ({ data }) => {
    const token = getSessionToken();
    if (!token || data.logs.length === 0) {
      return { ok: false, inserted: 0, awarded: [] as MilestoneAward[] };
    }
    const res = await fetch(`${API_URL()}/v1/logs/sync`, {
      method: "POST",
      headers: userHeaders(token),
      body: JSON.stringify({ logs: data.logs }),
    });
    if (!res.ok) return { ok: false, inserted: 0, awarded: [] as MilestoneAward[] };
    const json = (await res.json()) as {
      data?: { inserted?: number; awarded?: MilestoneAward[] };
    };
    return {
      ok: true,
      inserted: json?.data?.inserted ?? 0,
      awarded: json?.data?.awarded ?? [],
    };
  });
