import { createServerFn } from "@tanstack/react-start";
import { getEnv } from "@/utils/env";
import { bearerHeaders, getSessionToken } from "@/utils/web-session";

const API_URL = () => getEnv("API_URL").replace(/\/+$/, "");

function headers(): Record<string, string> {
  const token = getSessionToken();
  if (!token) throw new Error("Not authenticated");
  return bearerHeaders(token, { "Content-Type": "application/json" });
}

export type SessionListItem = {
  id: string;
  title: string;
  message_count: number;
  created_at: string;
};

export type SessionMessage = {
  role: "user" | "assistant";
  content: string;
};

export type FullSession = {
  id: string;
  user_id: string;
  title: string;
  messages: SessionMessage[];
  created_at: string;
  updated_at: string;
};

export const listSessions = createServerFn({ method: "POST" }).handler(async () => {
  const h = headers();
  const res = await fetch(`${API_URL()}/v1/coach/sessions`, { headers: h });
  if (!res.ok) throw new Error(await res.text());
  return res.json() as Promise<SessionListItem[]>;
});

export const createSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { title?: string })
  .handler(async ({ data }) => {
    const h = headers();
    const res = await fetch(`${API_URL()}/v1/coach/sessions`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ title: data.title }),
    });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<{ id: string }>;
  });

export const loadSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    const h = headers();
    const res = await fetch(`${API_URL()}/v1/coach/sessions/${data.id}`, { headers: h });
    if (!res.ok) throw new Error(await res.text());
    return res.json() as Promise<FullSession>;
  });

export const deleteSession = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { id: string })
  .handler(async ({ data }) => {
    const h = headers();
    const res = await fetch(`${API_URL()}/v1/coach/sessions/${data.id}`, {
      method: "DELETE",
      headers: h,
    });
    if (!res.ok) throw new Error(await res.text());
  });
