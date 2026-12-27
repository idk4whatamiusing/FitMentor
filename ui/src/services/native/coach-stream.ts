// Native replacement for `@/services/coach-stream`: streams straight from
// the API Lambda with the Bearer JWT (no Pages proxy in the app shell).
import { API_URL, getToken } from "./http";
import { consumeCoachStream, type QuotaWindow } from "@/utils/sse";
import type { CoachStreamInput } from "@/services/coach-stream";

export type { CoachStreamInput };

export async function askCoachStream(
  input: CoachStreamInput,
  onDelta: (delta: string) => void,
): Promise<{
  reply: string;
  used?: number;
  limit?: number;
  windows?: QuotaWindow[];
  resetAt?: number | null;
}> {
  const token = await getToken();
  const res = await fetch(`${API_URL}/v1/coach/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ ...input, stream: true }),
    signal: AbortSignal.timeout(320_000),
  });
  if (!res.ok || !res.body) {
    const data = (await res.json().catch(() => ({}))) as {
      error?: { message?: string };
    };
    const message = data?.error?.message;
    const coded = (text: string) => Object.assign(new Error(text), { code: res.status });
    if (res.status === 400 && /AI limit reached \(\d+\s*\/\s*\d+\)/.test(message ?? "")) {
      throw coded(message as string);
    }
    if (res.status === 404) throw coded("Chat not found.");
    if (res.status === 401) throw coded("Sign in again to use the coach.");
    throw coded(message || "Coach is unavailable right now. Try again.");
  }
  const { reply, used, limit, windows, resetAt } = await consumeCoachStream(res.body, onDelta);
  return { reply, used, limit, windows, resetAt };
}
