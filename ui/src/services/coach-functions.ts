import { createServerFn } from "@tanstack/react-start";
import { getCookie, getRequestHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { resolveSessionFromToken } from "@/utils/session";
import { getEnv } from "@/utils/env";
import { requestCoachReply } from "./coach-request.server";
import { getChatTitle } from "./coach-title";

function resolveSession() {
  const cookie = getCookie("fitmentor_session");
  return cookie
    ? resolveSessionFromToken(cookie, getRequestHeader("cf-connecting-ip"))
    : Promise.resolve(null);
}

const input = z.object({
  session_id: z.string().min(1).max(160).optional(),
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().max(2000),
      }),
    )
    .min(1)
    .max(128),
  attachments: z
    .array(z.object({ kind: z.enum(["image", "audio", "pdf"]), key: z.string().min(1).max(300) }))
    .max(4)
    .optional(),
});

export const askCoach = createServerFn({ method: "POST" })
  .validator((value: unknown) => input.parse(value))
  .handler(({ data }) =>
    requestCoachReply(data, {
      resolveSession,
      getApiUrl: () => getEnv("API_URL"),
      getApiKey: () => getEnv("API_SHARED_SECRET"),
      fetch,
    }),
  );

export const generateChatTitle = createServerFn({ method: "POST" })
  .validator((value: unknown) => z.object({ userMessage: z.string().min(1).max(500) }).parse(value))
  .handler(async ({ data }) => {
    if (!(await resolveSession())?.sub) throw new Error("Sign in to use the coach.");
    return { title: getChatTitle(data.userMessage) };
  });
