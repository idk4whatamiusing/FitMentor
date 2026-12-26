// Native replacement for `@/services/ai-media`: same exports, talking to the
// API directly with the Bearer JWT.
import { request } from "./http";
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

type UploadResponse = {
  uploadUrl: string;
  key: string;
  kind: "image" | "audio" | "pdf";
  expiresIn: number;
};

export async function uploadAiBlob(blob: Blob): Promise<AiAttachment> {
  const uploadBlob = blob.type.startsWith("audio/")
    ? await convertAudioBlobToWav(blob)
    : blob;
  const contentType = uploadBlob.type || "application/octet-stream";
  const uploaded = await request<UploadResponse>("/v1/ai/uploads", {
    method: "POST",
    body: JSON.stringify({ content_type: contentType, size: uploadBlob.size }),
  });
  const put = await fetch(uploaded.uploadUrl, {
    method: "PUT",
    headers: { "Content-Type": contentType },
    body: uploadBlob,
  });
  if (!put.ok) throw new Error("Upload failed. Please try again.");
  return { kind: uploaded.kind, key: uploaded.key };
}

export async function reviewAiMedia(
  purpose: string,
  attachments: AiAttachment[],
  prompt?: string,
): Promise<AiReviewResult> {
  return request<AiReviewResult>("/v1/vision/review", {
    method: "POST",
    body: JSON.stringify({ purpose, prompt, attachments }),
    signal: AbortSignal.timeout(320_000),
  });
}

/** Best-effort delete of a transient AI upload the user discarded. */
export async function deleteAiUpload(key: string): Promise<void> {
  try {
    await request("/v1/ai/uploads", {
      method: "DELETE",
      body: JSON.stringify({ key }),
    });
  } catch {
    // Lifecycle expiry remains the backstop.
  }
}
