import type { QuotaWindow } from "@/utils/sse";

type Session = { sub: string };

type CoachInput = {
  session_id?: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  attachments?: Array<{ kind: "image" | "audio" | "pdf"; key: string }>;
};

type CoachDependencies = {
  resolveSession: () => Promise<Session | null>;
  getApiUrl: () => string;
  getApiKey: () => string;
  fetch: typeof fetch;
};

/** The API checks chat ownership and quota before retrieving memory or generating a reply. */
export async function requestCoachReply(
  input: CoachInput,
  dependencies: CoachDependencies,
): Promise<{
  reply: string;
  sessionId?: string;
  used?: number;
  limit?: number;
  windows?: QuotaWindow[];
  resetAt?: number | null;
}> {
  const session = await dependencies.resolveSession();
  if (!session?.sub) throw new Error("Sign in to use the coach.");

  const message = [...input.messages]
    .reverse()
    .find((entry) => entry.role === "user")
    ?.content.trim();
  const attachments = input.attachments ?? [];
  if (!message && attachments.length === 0) return { reply: "Ask me anything about your plan." };

  const apiUrl = dependencies.getApiUrl().replace(/\/+$/, "");
  const apiKey = dependencies.getApiKey();
  if (!apiUrl || !apiKey) throw new Error("Coach is unavailable right now.");

  const headers = {
    "Content-Type": "application/json",
    "X-Api-Key": apiKey,
    "X-User-Id": session.sub,
  };

  async function post(path: string, body: object, timeoutMs = 120_000) {
    try {
      // Workers fetch requires the global receiver.
      return await dependencies.fetch.call(globalThis, `${apiUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        redirect: "manual",
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      throw new Error("Coach is unavailable right now. Try again.");
    }
  }

  let sessionId = input.session_id;
  if (!sessionId) {
    const created = await post("/v1/coach/sessions", {});
    if (!created.ok) throw new Error("Could not create a coach session.");
    const result: { id?: string } = await created.json();
    if (!result.id) throw new Error("Could not create a coach session.");
    sessionId = result.id;
  }

  const response = await post(
    "/v1/coach/chat",
    { session_id: sessionId, message: message ?? "", attachments },
    320_000,
  );
  if (response.status === 404) throw new Error("Chat not found.");
  if (response.status === 401) throw new Error("Sign in again to use the coach.");
  const data: {
    reply?: string;
    used?: number;
    limit?: number;
    windows?: QuotaWindow[];
    resetAt?: number | null;
    error?: { message?: string };
  } = await response.json().catch(() => ({}));
  if (
    response.status === 400 &&
    /AI limit reached \(\d+\s*\/\s*\d+\)/.test(data.error?.message ?? "")
  ) {
    throw new Error(data.error?.message);
  }
  if (!response.ok || typeof data.reply !== "string") {
    throw new Error("Coach is unavailable right now. Try again.");
  }
  return {
    reply: data.reply,
    sessionId,
    ...(typeof data.used === "number" ? { used: data.used } : {}),
    ...(typeof data.limit === "number" ? { limit: data.limit } : {}),
    ...(data.windows ? { windows: data.windows } : {}),
    ...(data.resetAt !== undefined ? { resetAt: data.resetAt } : {}),
  };
}
