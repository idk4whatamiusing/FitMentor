// Native replacement for `@/services/coach-functions`.
//
// The API owns the system prompt, quota, profile lookup and message
// persistence in `/v1/coach/chat`, so the client sends one message and gets
// one reply.
import { ApiError, request } from "./http";
import { getChatTitle } from "../coach-title";

type ChatInput = {
  session_id?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  attachments?: Array<{ kind: "image" | "audio" | "pdf"; key: string }>;
};

let dashboardSessionId: string | null = null;

async function createSession(title?: string): Promise<string> {
  const created = await request<{ id: string }>("/v1/coach/sessions", {
    method: "POST",
    body: JSON.stringify({ title }),
  });
  return created.id;
}

async function ensureSession(sessionId?: string): Promise<string> {
  if (sessionId) return sessionId;
  if (dashboardSessionId) return dashboardSessionId;
  dashboardSessionId = await createSession();
  return dashboardSessionId;
}

export async function askCoach(opts: { data: ChatInput }): Promise<{
  reply: string;
  sessionId?: string;
  used?: number;
  limit?: number;
  windows?: import("@/utils/sse").QuotaWindow[];
  resetAt?: number | null;
}> {
  const lastUser = [...opts.data.messages].reverse().find((message) => message.role === "user");
  const message = lastUser?.content?.trim() ?? "";
  const attachments = opts.data.attachments ?? [];
  if (!message && attachments.length === 0) return { reply: "Ask me anything about your plan." };

  let sessionId = await ensureSession(opts.data.session_id);

  const send = (id: string) =>
    request<{
      reply: string;
      used?: number;
      limit?: number;
      windows?: import("@/utils/sse").QuotaWindow[];
      resetAt?: number | null;
    }>("/v1/coach/chat", {
      method: "POST",
      body: JSON.stringify({ session_id: id, message, attachments }),
      signal: AbortSignal.timeout(320_000),
    });

  try {
    const result = await send(sessionId);
    return {
      reply: result.reply,
      sessionId,
      ...(typeof result.used === "number" ? { used: result.used } : {}),
      ...(typeof result.limit === "number" ? { limit: result.limit } : {}),
      ...(result.windows ? { windows: result.windows } : {}),
      ...(result.resetAt !== undefined ? { resetAt: result.resetAt } : {}),
    };
  } catch (error) {
    // A cached dashboard session can belong to a signed-out user.
    if (error instanceof ApiError && error.status === 404 && !opts.data.session_id) {
      dashboardSessionId = null;
      sessionId = await ensureSession();
      const result = await send(sessionId);
      return {
        reply: result.reply,
        sessionId,
        ...(typeof result.used === "number" ? { used: result.used } : {}),
        ...(typeof result.limit === "number" ? { limit: result.limit } : {}),
        ...(result.windows ? { windows: result.windows } : {}),
        ...(result.resetAt !== undefined ? { resetAt: result.resetAt } : {}),
      };
    }
    throw error;
  }
}

/** Titles are derived locally: no AI call, no added latency. */
export async function generateChatTitle(opts: {
  data: { userMessage: string };
}): Promise<{ title: string }> {
  return { title: getChatTitle(opts.data.userMessage) };
}
