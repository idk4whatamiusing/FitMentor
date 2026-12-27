import { consumeCoachStream, type QuotaWindow } from "@/utils/sse";
import type { AiAttachment } from "@/services/ai-media";

export type CoachStreamInput = {
  session_id: string;
  message: string;
  attachments?: AiAttachment[];
};

/** Stream a coach reply token-by-token through the Pages proxy. */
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
  const res = await fetch("/api/coach-stream", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(input),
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
