import "./utils/error-capture";

import { consumeLastCapturedError } from "./utils/error-capture";
import { renderErrorPage } from "./utils/error-page";
import { isPrivatePage } from "./utils/app-paths";
import { clientIpFromHeaders, resolveSessionFromToken } from "./utils/session";
import { getEnv } from "./utils/env";
import { withSecurityHeaders } from "./utils/security-headers";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!body.includes('"unhandled":true') || !body.includes('"message":"HTTPError"')) {
    return response;
  }

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

async function coachStreamProxy(request: Request): Promise<Response> {
  const cookie = request.headers.get("cookie") ?? "";
  const encodedToken = cookie
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith("fitmentor_session="))
    ?.slice("fitmentor_session=".length);
  let token = encodedToken ?? "";
  try {
    token = decodeURIComponent(token);
  } catch {
    // keep the raw cookie value
  }
  const session = token
    ? await resolveSessionFromToken(token, clientIpFromHeaders(request.headers))
    : null;
  if (!session) {
    return Response.json(
      { error: { code: "unauthorized", message: "unauthorized" } },
      { status: 401 },
    );
  }
  const apiUrl = getEnv("API_URL").replace(/\/+$/, "");
  const apiKey = getEnv("API_SHARED_SECRET");
  if (!apiUrl || !apiKey) {
    return Response.json(
      { error: { code: "service_unavailable", message: "Coach is unavailable right now. Try again." } },
      { status: 503 },
    );
  }
  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return Response.json(
      { error: { code: "bad_request", message: "invalid json" } },
      { status: 400 },
    );
  }
  const upstream = await fetch(`${apiUrl}/v1/coach/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Api-Key": apiKey,
      "X-User-Id": session.sub,
    },
    body: JSON.stringify({ ...(payload as Record<string, unknown>), stream: true }),
  });
  if (!upstream.ok || !upstream.body) {
    const text = await upstream.text().catch(() => "");
    return new Response(
      text ||
        JSON.stringify({
          error: { code: "service_unavailable", message: "Coach is unavailable right now. Try again." },
        }),
      { status: upstream.status || 502, headers: { "content-type": "application/json" } },
    );
  }
  return new Response(upstream.body, {
    status: 200,
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
  });
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      (globalThis as any).__cf_env =
        (request as any)?.runtime?.cloudflare?.env ?? env;
      const url = new URL(request.url);
      if (url.pathname === "/api/coach-stream") {
        if (request.method !== "POST") {
          return withSecurityHeaders(new Response("Method Not Allowed", { status: 405 }));
        }
        return withSecurityHeaders(await coachStreamProxy(request));
      }
      const handler = await getServerEntry();
      const response = await normalizeCatastrophicSsrResponse(
        await handler.fetch(request, env, ctx),
      );
      if (!isPrivatePage(url.pathname)) return withSecurityHeaders(response);
      return withSecurityHeaders(response, {
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex",
      });
    } catch (error) {
      console.error(error);
      return withSecurityHeaders(
        new Response(renderErrorPage(), {
          status: 500,
          headers: { "content-type": "text/html; charset=utf-8" },
        }),
      );
    }
  },
};
