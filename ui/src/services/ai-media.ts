import { createServerFn } from "@tanstack/react-start";
import { getCookie } from "@tanstack/react-start/server";
import { getRequestClientIp, resolveSessionFromToken } from "@/utils/session";
import { getEnv } from "@/utils/env";
import { convertAudioBlobToWav } from "@/utils/audio-wav";

export type AiAttachment = { kind: "image" | "audio" | "pdf"; key: string };
export type AiReviewResult = {
  purpose: string;
  disclaimer: string;
  result: {
    name?: string;
    items?: string;
    kcal?: number;
    protein?: number;
    carbs?: number;
    fat?: number;
    note?: string;
    extracted_text?: string;
    restrictions?: string[];
    warnings?: string[];
    summary?: string;
    observations?: Array<{ frame: number; issue: string; tip: string }>;
    details?: string[];
  };
};

type Result<T> = { ok: true; data: T } | { ok: false; error: string };

async function callAi<T>(path: string, body: unknown, timeoutMs: number, method = "POST"): Promise<Result<T>> {
  const raw = getCookie("fitmentor_session");
  const session = raw ? await resolveSessionFromToken(raw, getRequestClientIp()) : null;
  const secret = getEnv("API_SHARED_SECRET");
  if (!session || !secret) return { ok: false, error: "Sign in to use AI uploads." };
  try {
    const response = await fetch(`${getEnv("API_URL")}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "X-Api-Key": secret,
        "X-User-Id": session.sub,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const result = (await response.json().catch(() => null)) as
      | (T & { error?: { message?: string } })
      | null;
    if (!response.ok || !result) {
      return {
        ok: false,
        error: result?.error?.message ?? "AI is unavailable right now. Please try again.",
      };
    }
    return { ok: true, data: result };
  } catch {
    return { ok: false, error: "AI request timed out. Please try again." };
  }
}

type UploadRequest = { contentType: string; size: number; duration?: number };
type UploadResponse = {
  uploadUrl: string;
  key: string;
  kind: "image" | "audio" | "pdf";
  expiresIn: number;
};

export const requestAiUpload = createServerFn({ method: "POST" })
  .validator((value: unknown) => value as UploadRequest)
  .handler(({ data }) =>
    callAi<UploadResponse>(
      "/v1/ai/uploads",
      { content_type: data.contentType, size: data.size, duration: data.duration },
      30_000,
    ),
  );

export const reviewMedia = createServerFn({ method: "POST" })
  .validator(
    (value: unknown) =>
      value as { purpose: string; prompt?: string; attachments: AiAttachment[] },
  )
  .handler(({ data }) => callAi<AiReviewResult>("/v1/vision/review", data, 320_000));

/** Upload one blob straight to S3 via a presigned URL, returning its AI key. */
export async function uploadAiBlob(blob: Blob): Promise<AiAttachment> {
  // Browser recordings (webm/mp4) are converted to WAV locally: the ASR
  // worker's audio loader accepts wav/mp3 but rejects webm.
  const uploadBlob = blob.type.startsWith("audio/")
    ? await convertAudioBlobToWav(blob)
    : blob;
  const contentType = uploadBlob.type || "application/octet-stream";
  const request = await requestAiUpload({ data: { contentType, size: uploadBlob.size } });
  if (!request.ok) throw new Error(request.error);
  const put = await fetch(request.data.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: uploadBlob,
  });
  if (!put.ok) throw new Error("Upload failed. Please try again.");
  return { kind: request.data.kind, key: request.data.key };
}

/** Run one multimodal review (meal / prescription / form / generic). */
export async function reviewAiMedia(
  purpose: string,
  attachments: AiAttachment[],
  prompt?: string,
): Promise<AiReviewResult> {
  const reviewed = await reviewMedia({ data: { purpose, prompt, attachments } });
  if (!reviewed.ok) throw new Error(reviewed.error);
  return reviewed.data;
}

export const deleteAiUploadServer = createServerFn({ method: "POST" })
  .validator((value: unknown) => value as { key: string })
  .handler(({ data }) => callAi<{ ok: boolean }>("/v1/ai/uploads", data, 30_000, "DELETE"));

/** Best-effort delete of a transient AI upload the user discarded. */
export async function deleteAiUpload(key: string): Promise<void> {
  try {
    await deleteAiUploadServer({ data: { key } });
  } catch {
    // Lifecycle expiry remains the backstop.
  }
}
