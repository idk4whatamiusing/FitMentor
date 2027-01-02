import { createServerFn } from "@tanstack/react-start";
import { getEnv } from "@/utils/env";
import { bearerHeaders, getSessionToken } from "@/utils/web-session";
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

async function callAi<T>(
  path: string,
  body: unknown,
  timeoutMs: number,
  method = "POST",
): Promise<Result<T>> {
  const token = getSessionToken();
  const apiUrl = getEnv("API_URL").replace(/\/+$/, "");
  if (!token || !apiUrl) return { ok: false, error: "Sign in to use AI uploads." };
  try {
    const response = await fetch(`${apiUrl}${path}`, {
      method,
      headers: bearerHeaders(token, { "Content-Type": "application/json" }),
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const result = (await response.json().catch(() => null)) as
      (T & { error?: { message?: string } }) | null;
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
    (value: unknown) => value as { purpose: string; prompt?: string; attachments: AiAttachment[] },
  )
  .handler(({ data }) => callAi<AiReviewResult>("/v1/vision/review", data, 320_000));

/**
 * iPhone HEIC/HEIF (and AVIF) uploads are re-encoded to WebP locally: the
 * inference pipeline only accepts jpeg/png/webp images.
 */
async function convertUnsupportedImage(blob: Blob): Promise<Blob> {
  if (!["image/heic", "image/heif", "image/avif"].includes(blob.type)) return blob;
  try {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Image processing is unavailable.");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const converted = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.85),
    );
    if (!converted) throw new Error("Could not read that photo.");
    return converted;
  } catch {
    throw new Error("Could not read that photo. Try a JPEG or PNG instead.");
  }
}

/** Upload one blob straight to S3 via a presigned URL, returning its AI key. */
export async function uploadAiBlob(blob: Blob): Promise<AiAttachment> {
  // Browser recordings (webm/mp4) are converted to WAV locally: the ASR
  // worker's audio loader accepts wav/mp3 but rejects webm.
  const imageBlob = await convertUnsupportedImage(blob);
  const uploadBlob = imageBlob.type.startsWith("audio/")
    ? await convertAudioBlobToWav(imageBlob)
    : imageBlob;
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
