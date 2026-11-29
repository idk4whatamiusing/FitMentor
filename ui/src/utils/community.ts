import { proxyCommunityGraphQL } from "@/services/community-proxy";

export type MediaKind = "image" | "audio" | "video";

/** Media stored on a post. The server adds a short-lived signed `url`. */
export interface CommunityMedia {
  key: string;
  kind: MediaKind;
  content_type: string;
  size: number;
  width?: number;
  height?: number;
  duration?: number;
  url?: string;
}

/** Media metadata accepted by createPost/replyToPost (never a URL). */
export interface UploadedMedia {
  key: string;
  kind: MediaKind;
  width?: number;
  height?: number;
  duration?: number;
}

export type ShareCardKind =
  "insight" | "progress" | "workout" | "meal" | "coach" | "milestone" | "text";

export interface ShareCardStat {
  label: string;
  value: string;
}

/** A snapshot rendered as a card. Values are fixed at publish time. */
export interface ShareCard {
  kind: ShareCardKind;
  title: string;
  subtitle?: string;
  body?: string;
  stats?: ShareCardStat[];
  footnote?: string;
  date?: string;
}

export interface CommunityPost {
  id: string;
  user_id: string;
  body: { text: string; media: CommunityMedia[]; card?: ShareCard };
  parent_id: string | null;
  reshare_id: string | null;
  hidden: boolean;
  created_at: string;
  like_count: number;
  liked_by_me: boolean;
  reply_count: number;
  reshare_count: number;
  author_name: string;
}

export interface CommunityNotification {
  id: string;
  actor_id: string;
  post_id: string;
  type: string;
  read: boolean;
  created_at: string;
}

async function gql<T = any>(
  query: string,
  variables?: Record<string, unknown>,
): Promise<T> {
  const result = await proxyCommunityGraphQL({ data: { query, variables } });
  if (result.errors) {
    throw new Error(result.errors[0]?.message ?? "Community API error");
  }
  return result.data as T;
}

export const community = {
  // Queries
  feed(cursor?: string, limit = 20) {
    return gql<{ feed: CommunityPost[] }>(
      "query feed($cursor: String, $limit: Int)",
      { cursor: cursor ?? "", limit },
    );
  },

  post(id: string) {
    return gql<{ post: CommunityPost; replies: CommunityPost[] }>(
      "query post($id: String)",
      { id },
    );
  },

  myPosts(limit = 20) {
    return gql<{ myPosts: CommunityPost[] }>(
      "query myPosts($limit: Int)",
      { limit },
    );
  },

  search(query: string, limit = 20) {
    return gql<{ search: CommunityPost[] }>(
      "query search($query: String, $limit: Int)",
      { query, limit },
    );
  },

  notifications(limit = 20) {
    return gql<{ notifications: CommunityNotification[] }>(
      "query notifications($limit: Int)",
      { limit },
    );
  },

  unreadNotificationCount() {
    return gql<{ unreadNotificationCount: number }>(
      "query unreadNotificationCount",
    );
  },

  // Mutations
  createPost(text: string, media?: UploadedMedia[], card?: ShareCard) {
    return gql<{ createPost: CommunityPost }>(
      "mutation createPost($text: String, $media: JSON, $card: JSON)",
      { text, media: media ?? [], card: card ?? null },
    );
  },

  deletePost(id: string) {
    return gql<{ deletePost: boolean }>("mutation deletePost($id: String)", {
      id,
    });
  },

  toggleLike(postId: string) {
    return gql<{ toggleLike: { liked: boolean; count: number } }>(
      "mutation toggleLike($postId: String)",
      { postId },
    );
  },

  replyToPost(postId: string, text: string, media?: UploadedMedia[], card?: ShareCard) {
    return gql<{ replyToPost: CommunityPost }>(
      "mutation replyToPost($postId: String, $text: String, $media: JSON, $card: JSON)",
      { postId, text, media: media ?? [], card: card ?? null },
    );
  },

  resharePost(postId: string) {
    return gql<{ resharePost: CommunityPost }>(
      "mutation resharePost($postId: String)",
      { postId },
    );
  },

  requestUploadUrl(kind: MediaKind, contentType: string, size: number, duration?: number) {
    return gql<{
      requestUploadUrl: {
        uploadUrl: string;
        key: string;
        kind: MediaKind;
        expiresIn: number;
        headers: Record<string, string>;
      };
    }>(
      "mutation requestUploadUrl($kind: String, $contentType: String, $size: Float, $duration: Int)",
      { kind, contentType, size, duration },
    );
  },

  markNotificationsRead() {
    return gql<{ markNotificationsRead: boolean }>(
      "mutation markNotificationsRead",
    );
  },

  markAllNotificationsRead() {
    return gql<{ markAllNotificationsRead: boolean }>(
      "mutation markAllNotificationsRead",
    );
  },

  reportPost(postId: string, reason: string) {
    return gql<{ reportPost: boolean }>(
      "mutation reportPost($postId: String, $reason: String)",
      { postId, reason },
    );
  },

  blockUser(userId: string) {
    return gql<{ blockUser: boolean }>("mutation blockUser($userId: String)", {
      userId,
    });
  },

  unblockUser(userId: string) {
    return gql<{ unblockUser: boolean }>(
      "mutation unblockUser($userId: String)",
      { userId },
    );
  },
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_AUDIO_BYTES = 25 * 1024 * 1024;
const MAX_VIDEO_BYTES = 200 * 1024 * 1024;
const MAX_VIDEO_SECONDS = 300;
const MAX_IMAGE_EDGE = 2048;

function kindFor(contentType: string): MediaKind | null {
  if (contentType.startsWith("image/")) return "image";
  if (contentType.startsWith("video/")) return "video";
  if (contentType.startsWith("audio/")) return "audio";
  return null;
}

/**
 * Resize and re-encode an image to WebP so uploads stay small and never
 * exceed 2048 px on the long edge.
 */
async function prepareImage(
  file: File,
): Promise<{ blob: Blob; contentType: string; width: number; height: number }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("Use a JPEG, PNG, or WebP image.");
  }

  const scale = Math.min(1, MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Image processing is unavailable.");
  context.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.82),
  );
  if (!blob) throw new Error("Could not prepare the image.");
  return {
    blob,
    contentType: blob.type || "image/webp",
    width,
    height,
  };
}

function probeVideo(file: File): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "metadata";
    video.onloadedmetadata = () => {
      const duration = video.duration;
      const width = video.videoWidth;
      const height = video.videoHeight;
      URL.revokeObjectURL(url);
      if (!Number.isFinite(duration) || duration > MAX_VIDEO_SECONDS) {
        reject(new Error("Videos must be 5 minutes or shorter."));
        return;
      }
      resolve({ duration: Math.round(duration), width, height });
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not read that video."));
    };
    video.src = url;
  });
}

/**
 * Prepare, upload, and return the metadata a post stores.
 *
 * Bytes go straight to the private bucket through a presigned PUT URL; the
 * API only ever receives the object key and canonical metadata.
 */
export async function uploadToR2(file: File): Promise<UploadedMedia> {
  const kind = kindFor(file.type);
  if (!kind) throw new Error("Choose an image, audio, or video file.");

  let blob: Blob = file;
  let contentType = file.type;
  let width: number | undefined;
  let height: number | undefined;
  let duration: number | undefined;

  if (kind === "image") {
    const prepared = await prepareImage(file);
    blob = prepared.blob;
    contentType = prepared.contentType;
    width = prepared.width;
    height = prepared.height;
    if (blob.size > MAX_IMAGE_BYTES) throw new Error("Images must be 8 MB or smaller.");
  } else if (kind === "video") {
    const probe = await probeVideo(file);
    duration = probe.duration;
    width = probe.width;
    height = probe.height;
    if (blob.size > MAX_VIDEO_BYTES) throw new Error("Videos must be 200 MB or smaller.");
  } else if (blob.size > MAX_AUDIO_BYTES) {
    throw new Error("Audio must be 25 MB or smaller.");
  }

  const { requestUploadUrl } = await community.requestUploadUrl(
    kind,
    contentType,
    blob.size,
    duration,
  );

  const response = await fetch(requestUploadUrl.uploadUrl, {
    method: "PUT",
    headers: requestUploadUrl.headers,
    body: blob,
  });
  if (!response.ok) throw new Error("Upload failed. Try again.");

  return {
    key: requestUploadUrl.key,
    kind: requestUploadUrl.kind,
    width,
    height,
    duration,
  };
}
