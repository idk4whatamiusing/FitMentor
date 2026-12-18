import "./utils/error-capture";

import { consumeLastCapturedError } from "./utils/error-capture";
import { renderErrorPage } from "./utils/error-page";
import { isPrivatePage } from "./utils/app-paths";
import { resolveSessionFromToken } from "./utils/session";
import exerciseVideos from "./data/exercise-videos.json";

type VideoObject = {
  body: ReadableStream;
  size: number;
  httpEtag: string;
  range?: { offset?: number; length?: number; suffix?: number };
};
type VideoBucket = {
  get: (key: string, options?: { range?: Headers }) => Promise<VideoObject | null>;
  head: (key: string) => Promise<{ size: number } | null>;
};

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

function getCfEnv(request: Request, _env: unknown): Record<string, unknown> {
  const env =
    (request as any)?.runtime?.cloudflare?.env ??
    (_env as any)?.context?.cloudflare?.env ??
    (globalThis as any).__cf_env;
  return env ?? {};
}

async function handleExerciseVideo(request: Request, env: unknown): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const slug = new URL(request.url).pathname.slice("/api/exercise-videos/".length);
  if (!exerciseVideos.some((video) => video.slug === slug)) {
    return new Response(null, { status: 404 });
  }
  const cookie = request.headers.get("cookie")?.match(/(?:^|;\s*)fitmentor_session=([^;]+)/)?.[1];
  const session = await resolveSessionFromToken(cookie ?? "", request.headers.get("cf-connecting-ip") ?? undefined);
  if (!session) return new Response(null, { status: 404 });

  const bucket = getCfEnv(request, env).EXERCISE_VIDEOS as VideoBucket | undefined;
  if (!bucket) return new Response("Video storage unavailable", { status: 503 });

  const key = `tutorials/${slug}.mp4`;
  const headers = new Headers({
    "Cache-Control": "private, max-age=3600",
    "Content-Type": "video/mp4",
    "Accept-Ranges": "bytes",
    "X-Content-Type-Options": "nosniff",
  });
  if (request.method === "HEAD") {
    const object = await bucket.head(key);
    if (!object) return new Response(null, { status: 404 });
    headers.set("Content-Length", String(object.size));
    return new Response(null, { headers });
  }
  let object: VideoObject | null;
  try {
    object = await bucket.get(key, {
      range: request.headers.has("If-Range") ? undefined : request.headers,
    });
  } catch (error) {
    if (error instanceof Error && error.message.endsWith("(10039)")) {
      const head = await bucket.head(key);
      if (!head) return new Response(null, { status: 404 });
      headers.set("Content-Range", `bytes */${head.size}`);
      return new Response(null, { status: 416, headers });
    }
    throw error;
  }
  if (!object) return new Response(null, { status: 404 });
  headers.set("ETag", object.httpEtag);
  const range = object.range;
  if (range && "offset" in range && typeof range.offset === "number" &&
      typeof range.length === "number" && range.length > 0 && range.length < object.size) {
    headers.set("Content-Range", `bytes ${range.offset}-${range.offset + range.length - 1}/${object.size}`);
    headers.set("Content-Length", String(range.length));
    return new Response(object.body, { status: 206, headers });
  }
  headers.set("Content-Length", String(object.size));
  return new Response(object.body, { headers });
}

async function handleAiComplete(
  request: Request,
  env: unknown,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }
  const key = request.headers.get("x-api-key");
  const cfEnv = getCfEnv(request, env);
  const shared =
    (cfEnv.API_SHARED_SECRET as string) ??
    (process.env.API_SHARED_SECRET as string) ??
    "";
  if (!key || key !== shared) {
    return new Response("unauthorized", { status: 401 });
  }
  try {
    const { system, prompt, max_tokens, images } = (await request.json()) as {
      system?: string;
      prompt?: string;
      max_tokens?: number;
      images?: string[];
    };
    if (!system || !prompt) {
      return new Response("missing system or prompt", { status: 400 });
    }
    const ai = cfEnv.AI;
    if (!ai) {
      return new Response("ai binding unavailable", { status: 500 });
    }
    const rawResponse = await (ai as any).run(
      images?.length ? "@cf/google/gemma-4-26b-a4b-it" : "@cf/meta/llama-4-scout-17b-16e-instruct",
      {
        messages: [
          { role: "system", content: system },
          {
            role: "user",
            content: images?.length
              ? [{ type: "text", text: prompt }, ...images.map((url) => ({ type: "image_url", image_url: { url } }))]
              : prompt,
          },
        ],
        max_tokens: max_tokens ?? 2048,
      },
    );
    let resultText = "";
    const content =
      rawResponse?.choices?.[0]?.message?.content ??
      rawResponse?.response;
    if (typeof content === "string") {
      resultText = content;
    } else if (content !== undefined && content !== null) {
      resultText = typeof content === "object" ? JSON.stringify(content) : String(content);
    } else {
      resultText = "";
    }
    resultText = resultText.replace(/```json|```/g, "").trim();
    return new Response(JSON.stringify({ result: resultText }), {
      headers: { "content-type": "application/json" },
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e?.message ?? "unknown" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
}

async function handleAiEmbed(
  request: Request,
  env: unknown,
): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("method not allowed", { status: 405 });
  }
  const key = request.headers.get("x-api-key");
  const cfEnv = getCfEnv(request, env);
  const shared =
    (cfEnv.API_SHARED_SECRET as string) ??
    (process.env.API_SHARED_SECRET as string) ??
    "";
  if (!key || key !== shared) {
    return new Response("unauthorized", { status: 401 });
  }
  try {
    const body = (await request.json()) as {
      text?: string;
      texts?: string[];
    };
    const texts = Array.isArray(body.texts)
      ? body.texts
      : body.text
        ? [body.text]
        : [];
    if (texts.length === 0) {
      return new Response("missing text", { status: 400 });
    }
    if (texts.length > 32) {
      return new Response("too many texts", { status: 400 });
    }
    const ai = cfEnv.AI;
    if (!ai) {
      return new Response("ai binding unavailable", { status: 500 });
    }
    const raw = await (ai as any).run("@cf/baai/bge-m3", {
      text: texts,
    });
    const embeddings: number[][] = Array.isArray(raw?.data) ? raw.data : [];
    return new Response(JSON.stringify({ embeddings }), {
      headers: { "content-type": "application/json" },
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e?.message ?? "unknown" }), {
      status: 500,
      headers: { "content-type": "application/json" },
    });
  }
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    try {
      (globalThis as any).__cf_env =
        (request as any)?.runtime?.cloudflare?.env ?? env;
      const url = new URL(request.url);
      if (url.pathname === "/api/ai/complete") {
        return handleAiComplete(request, env);
      }
      if (url.pathname === "/api/ai/embed") {
        return handleAiEmbed(request, env);
      }
      if (url.pathname.startsWith("/api/exercise-videos/")) {
        return handleExerciseVideo(request, env);
      }
      const handler = await getServerEntry();
      const response = await normalizeCatastrophicSsrResponse(
        await handler.fetch(request, env, ctx),
      );
      if (!isPrivatePage(url.pathname)) return response;
      const headers = new Headers(response.headers);
      headers.set("Cache-Control", "private, no-store");
      headers.set("X-Robots-Tag", "noindex");
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } catch (error) {
      console.error(error);
      return new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
  },
};
