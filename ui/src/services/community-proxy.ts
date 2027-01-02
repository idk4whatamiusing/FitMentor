import { createServerFn } from "@tanstack/react-start";
import { getEnv } from "@/utils/env";
import { bearerHeaders, getSessionToken } from "@/utils/web-session";

const apiUrl = () => getEnv("API_URL");

export const proxyCommunityGraphQL = createServerFn({ method: "POST" })
  .validator((d: unknown) => d as { query: string; variables?: Record<string, unknown> })
  .handler(async ({ data }) => {
    const token = getSessionToken();
    if (!token) return { errors: [{ message: "Unauthorized" }] };

    const res = await fetch(`${apiUrl()}/v1/community/graphql`, {
      method: "POST",
      headers: bearerHeaders(token, { "Content-Type": "application/json" }),
      body: JSON.stringify(data),
    });
    return await res.json();
  });
