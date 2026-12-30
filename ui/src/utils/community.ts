import { Capacitor } from "@capacitor/core";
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

export interface PollData {
  question: string;
  options: string[];
  counts?: number[];
  total_votes?: number;
  my_choice?: number;
}

export interface CommunityPost {
  id: string;
  user_id: string;
  body: { text: string; media: CommunityMedia[]; card?: ShareCard; poll?: PollData };
  parent_id: string | null;
  reshare_id: string | null;
  community_id?: string | null;
  flair?: string | null;
  root_id?: string | null;
  hidden: boolean;
  created_at: string;
  score?: number;
  up_count?: number;
  down_count?: number;
  my_vote?: number;
  like_count: number;
  liked_by_me: boolean;
  reply_count: number;
  reshare_count: number;
  author_name: string;
  author_karma?: number;
  author_avatar_key?: string | null;
  author_avatar_url?: string | null;
  author_account_kind?: string | null;
  children?: CommunityPost[];
  depth?: number;
}

export type SortMode = "best" | "hot" | "new" | "top" | "rising";
export type TopWindow = "day" | "week" | "month" | "all";
export type CommentSort = "best" | "new" | "top" | "controversial";

export interface CommunityMeta {
  id: string;
  slug: string;
  name: string;
  description: string;
  creator_id: string;
  creator_name: string;
  member_count: number;
  joined_by_me: boolean;
  post_count: number;
  week_post_count: number;
  created_at: string;
  rules?: string[];
  flairs?: string[];
  mods?: string[];
  is_mod_by_me?: boolean;
  sticky_post_id?: string | null;
}

export interface SuggestedUser {
  user_id: string;
  name: string;
  author_name?: string;
  post_count: number;
  comment_count?: number;
  follower_count: number;
  following_count: number;
  followed_by_me?: boolean;
  follows_me?: boolean;
  post_karma?: number;
  comment_karma?: number;
  karma?: number;
  avatar_key?: string | null;
  avatar_url?: string | null;
  account_kind?: string | null;
}

export interface AuthorProfile {
  user_id: string;
  name: string;
  author_name?: string;
  followed_by_me: boolean;
  follows_me?: boolean;
  follower_count: number;
  following_count: number;
  post_count: number;
  comment_count?: number;
  post_karma?: number;
  comment_karma?: number;
  karma?: number;
  member_since?: string;
  avatar_key?: string | null;
  avatar_url?: string | null;
  account_kind?: string | null;
}

export interface CommunityReport {
  id: string;
  post_id: string;
  reporter_id: string;
  reason: string;
  created_at: string;
  post_text?: string;
  author_name?: string;
  author_id?: string;
}

export interface StreakLeaderboardRow {
  rank: number;
  user_id: string;
  name: string;
  avatar_key?: string | null;
  avatar_url?: string | null;
  streak: number;
  is_me: boolean;
}

export interface DmConversation {
  user_id: string;
  name: string;
  avatar_key?: string | null;
  avatar_url?: string | null;
  last_text: string;
  last_at: number;
  unread: number;
}

export interface DmMessage {
  id: string;
  sender_id: string;
  recipient_id: string;
  text: string;
  created_at: string;
  ts_ms: number;
}

export interface CommunityNotification {
  id: string;
  actor_id: string;
  actor_name?: string;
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
  feed(limit = 20, sort: SortMode = "best", window: TopWindow = "week") {
    return gql<{ feed: CommunityPost[] }>(
      "query feed($limit: Int, $sort: String, $window: String)",
      { limit, sort, window },
    );
  },

  post(id: string, sort: CommentSort = "best") {
    return gql<{ post: CommunityPost; replies: CommunityPost[] }>(
      "query post($id: String, $sort: String)",
      { id, sort },
    );
  },

  thread(id: string, sort: CommentSort = "best") {
    return gql<{ post: CommunityPost; comments: CommunityPost[]; root_id: string }>(
      "query thread($id: String, $sort: String)",
      { id, sort },
    );
  },

  myPosts(limit = 20) {
    return gql<{ myPosts: CommunityPost[] }>(
      "query myPosts($limit: Int)",
      { limit },
    );
  },

  myLikedPosts(limit = 20) {
    return gql<{ myLikedPosts: CommunityPost[] }>(
      "query myLikedPosts($limit: Int)",
      { limit },
    );
  },

  myUpvotedPosts(limit = 20) {
    return gql<{ myUpvotedPosts: CommunityPost[] }>(
      "query myUpvotedPosts($limit: Int)",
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

  trendingPosts(limit = 20) {
    return gql<{ trendingPosts: CommunityPost[] }>(
      "query trendingPosts($limit: Int)",
      { limit },
    );
  },

  postsByUser(
    userId: string,
    limit = 20,
    kind: "posts" | "comments" | "upvoted" | "following" | "followers" = "posts",
    sort: SortMode | CommentSort = "new",
  ) {
    return gql<{ postsByUser: CommunityPost[]; author: AuthorProfile }>(
      "query postsByUser($userId: String, $limit: Int, $kind: String, $sort: String)",
      { userId, limit, kind, sort },
    );
  },

  searchUsers(query: string, limit = 20) {
    return gql<{ searchUsers: SuggestedUser[] }>(
      "query searchUsers($query: String, $limit: Int)",
      { query, limit },
    );
  },

  searchCommunities(query: string, limit = 20) {
    return gql<{ searchCommunities: CommunityMeta[] }>(
      "query searchCommunities($query: String, $limit: Int)",
      { query, limit },
    );
  },

  suggestedUsers(limit = 10) {
    return gql<{ suggestedUsers: SuggestedUser[] }>(
      "query suggestedUsers($limit: Int)",
      { limit },
    );
  },

  streakLeaderboard() {
    return gql<{
      streakLeaderboard: StreakLeaderboardRow[];
      my_rank: number | null;
      my_streak: number;
    }>("query streakLeaderboard", {});
  },

  dmConversations() {
    return gql<{ dmConversations: DmConversation[] }>("query dmConversations", {});
  },

  dmThread(userId: string) {
    return gql<{
      messages: DmMessage[];
      locked: boolean;
      partner_name: string;
      partner_avatar_key?: string | null;
      partner_avatar_url?: string | null;
    }>("query dmThread($userId: String)", { userId });
  },

  dmSend(userId: string, text: string) {
    return gql<{ message: DmMessage }>("mutation dmSend($userId: String, $text: String)", {
      userId,
      text,
    });
  },

  dmRead(userId: string) {
    return gql<{ ok: boolean; updated: number }>("mutation dmRead($userId: String)", {
      userId,
    });
  },

  followingUsers(userId: string, limit = 20) {
    return gql<{ followingUsers: SuggestedUser[] }>(
      "query followingUsers($userId: String, $limit: Int)",
      { userId, limit },
    );
  },

  followersUsers(userId: string, limit = 20) {
    return gql<{ followersUsers: SuggestedUser[] }>(
      "query followersUsers($userId: String, $limit: Int)",
      { userId, limit },
    );
  },

  blockedUsers(limit = 50) {
    return gql<{ blockedUsers: SuggestedUser[] }>(
      "query blockedUsers($limit: Int)",
      { limit },
    );
  },

  followingFeed(limit = 20, sort: SortMode = "best", window: TopWindow = "week") {
    return gql<{ followingFeed: CommunityPost[] }>(
      "query followingFeed($limit: Int, $sort: String, $window: String)",
      { limit, sort, window },
    );
  },

  listCommunities() {
    return gql<{ communities: CommunityMeta[] }>("query listCommunities");
  },

  getCommunity(
    slug: string,
    limit = 20,
    sort: SortMode = "best",
    window: TopWindow = "week",
  ) {
    return gql<{ community: CommunityMeta; posts: CommunityPost[] }>(
      "query getCommunity($slug: String, $limit: Int, $sort: String, $window: String)",
      { slug, limit, sort, window },
    );
  },

  // Mutations
  createPost(
    text: string,
    media?: UploadedMedia[],
    card?: ShareCard,
    communityId?: string,
    flair?: string,
    poll?: { question: string; options: string[] },
  ) {
    return gql<{ createPost: CommunityPost }>(
      "mutation createPost($text: String, $media: JSON, $card: JSON, $communityId: String, $flair: String, $poll: JSON)",
      {
        text,
        media: media ?? [],
        card: card ?? null,
        communityId: communityId ?? "",
        flair: flair ?? "",
        poll: poll ?? null,
      },
    );
  },

  createCommunity(name: string, description: string) {
    return gql<{ createCommunity: CommunityMeta }>(
      "mutation createCommunity($name: String, $description: String)",
      { name, description },
    );
  },

  toggleCommunityMembership(communityId: string) {
    return gql<{
      toggleCommunityMembership: { joined: boolean; community_id: string; member_count: number };
    }>("mutation toggleCommunityMembership($communityId: String)", { communityId });
  },

  toggleFollow(userId: string) {
    return gql<{ toggleFollow: { following: boolean; followee_id: string; follower_count: number } }>(
      "mutation toggleFollow($userId: String)",
      { userId },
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

  setVote(postId: string, direction: number) {
    return gql<{
      setVote: {
        post_id: string;
        my_vote: number;
        score: number;
        up_count: number;
        down_count: number;
      };
    }>("mutation setVote($postId: String, $direction: Int)", { postId, direction });
  },

  votePoll(postId: string, optionIndex: number) {
    return gql<{
      votePoll: { post_id: string; my_choice: number; counts: number[]; total_votes: number };
    }>("mutation votePoll($postId: String, $optionIndex: Int)", { postId, optionIndex });
  },

  updateCommunitySettings(
    communityId: string,
    settings: { rules?: string[]; flairs?: string[]; description?: string },
  ) {
    return gql<{ updateCommunitySettings: CommunityMeta }>(
      "mutation updateCommunitySettings($communityId: String, $rules: JSON, $flairs: JSON, $description: String)",
      { communityId, ...settings },
    );
  },

  setStickyPost(communityId: string, postId: string) {
    return gql<{ setStickyPost: CommunityMeta }>(
      "mutation setStickyPost($communityId: String, $postId: String)",
      { communityId, postId },
    );
  },

  modRemovePost(postId: string) {
    return gql<{ modRemovePost: boolean }>("mutation modRemovePost($postId: String)", {
      postId,
    });
  },

  modReportQueue(communityId: string, limit = 20) {
    return gql<{ modReportQueue: CommunityReport[] }>(
      "query modReportQueue($communityId: String, $limit: Int)",
      { communityId, limit },
    );
  },

  dismissReport(postId: string, reportId: string) {
    return gql<{ dismissReport: boolean }>(
      "mutation dismissReport($postId: String, $reportId: String)",
      { postId, reportId },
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
  file: Blob,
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
  return probeVideoUrl(URL.createObjectURL(file), true);
}

function probeVideoUrl(
  src: string,
  revoke: boolean,
): Promise<{ duration: number; width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const video = document.createElement("video");
    video.preload = "metadata";
    const cleanup = () => {
      if (revoke) URL.revokeObjectURL(src);
    };
    video.onloadedmetadata = () => {
      const duration = video.duration;
      const width = video.videoWidth;
      const height = video.videoHeight;
      cleanup();
      if (!Number.isFinite(duration) || duration > MAX_VIDEO_SECONDS) {
        reject(new Error("Videos must be 5 minutes or shorter."));
        return;
      }
      resolve({ duration: Math.round(duration), width, height });
    };
    video.onerror = () => {
      cleanup();
      reject(new Error("Could not read that video."));
    };
    video.src = src;
  });
}

/**
 * Prepare, upload, and return the metadata a post stores.
 *
 * Bytes go straight to the private bucket through a presigned PUT URL; the
 * API only ever receives the object key and canonical metadata.
 */
export async function uploadMedia(file: File): Promise<UploadedMedia> {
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

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

export interface PickedMedia {
  name: string;
  path: string;
  webPath: string;
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  duration?: number;
}

/**
 * Open the Android picker and return file paths the native transfer plugin can
 * read. `readData` is deliberately off: videos can be 200 MB.
 */
export async function pickNativeMedia(): Promise<PickedMedia[]> {
  const { FilePicker } = await import("@capawesome/capacitor-file-picker");
  const result = await FilePicker.pickFiles({
    types: ["image/*", "video/*", "audio/*"],
    readData: false,
  });
  const picked = result.files.flatMap((file) => {
    if (!file.path || !file.webPath) return [];
    return [
      {
        name: file.name || "upload",
        path: file.path,
        webPath: file.webPath,
        mimeType: file.mimeType || "",
        size: file.size,
        width: file.width,
        height: file.height,
        duration: file.duration,
      },
    ];
  });
  if (result.files.length > 0 && picked.length === 0) {
    throw new Error("Could not read the selected file.");
  }
  return picked;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === "string" ? reader.result : "";
      resolve(result.slice(result.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("Could not read the selected file."));
    reader.readAsDataURL(blob);
  });
}

async function writeCacheFile(name: string, blob: Blob): Promise<string> {
  const { Filesystem, Directory } = await import("@capacitor/filesystem");
  await Filesystem.writeFile({
    path: name,
    data: await blobToBase64(blob),
    directory: Directory.Cache,
    recursive: true,
  });
  const { uri } = await Filesystem.getUri({ path: name, directory: Directory.Cache });
  return uri;
}

async function removeCacheFile(name: string): Promise<void> {
  const { Filesystem, Directory } = await import("@capacitor/filesystem");
  await Filesystem.deleteFile({ path: name, directory: Directory.Cache }).catch(() => undefined);
}

/**
 * Native upload path: the Android WebView cannot PUT a Blob through
 * CapacitorHttp, so the file goes through `@capacitor/file-transfer`.
 *
 * Images are still re-encoded when the WebView can read the picked file.
 * If that read fails, the original bytes are uploaded and the server enforces
 * the 8 MB limit.
 */
export async function uploadNativeMedia(file: PickedMedia): Promise<UploadedMedia> {
  const kind = kindFor(file.mimeType);
  if (!kind) throw new Error("Choose an image, audio, or video file.");

  let uploadPath = file.path;
  let uploadSize = file.size;
  let contentType = file.mimeType;
  let width: number | undefined;
  let height: number | undefined;
  let duration: number | undefined;
  let cacheName: string | null = null;

  if (kind === "image") {
    try {
      const response = await fetch(file.webPath);
      if (!response.ok) throw new Error("read_failed");
      const prepared = await prepareImage(await response.blob());
      if (prepared.blob.size > MAX_IMAGE_BYTES) {
        throw new Error("Images must be 8 MB or smaller.");
      }
      cacheName = `upload-${Date.now()}-${Math.random().toString(36).slice(2)}.webp`;
      uploadPath = await writeCacheFile(cacheName, prepared.blob);
      uploadSize = prepared.blob.size;
      contentType = prepared.contentType;
      width = prepared.width;
      height = prepared.height;
    } catch (error) {
      if (error instanceof Error && error.message.includes("8 MB")) throw error;
      // Fall back to the original file; the server still validates its type
      // and size, and the user gets a clear error if it is too large.
      if (file.size > MAX_IMAGE_BYTES) throw new Error("Images must be 8 MB or smaller.");
    }
  } else if (kind === "video") {
    if (file.size > MAX_VIDEO_BYTES) throw new Error("Videos must be 200 MB or smaller.");
    if (file.duration && file.duration > MAX_VIDEO_SECONDS) {
      throw new Error("Videos must be 5 minutes or shorter.");
    }
    if (file.duration) {
      duration = Math.round(file.duration);
      width = file.width;
      height = file.height;
    } else {
      const probe = await probeVideoUrl(file.webPath, false);
      duration = probe.duration;
      width = probe.width;
      height = probe.height;
    }
  } else if (file.size > MAX_AUDIO_BYTES) {
    throw new Error("Audio must be 25 MB or smaller.");
  }

  try {
    const { requestUploadUrl } = await community.requestUploadUrl(
      kind,
      contentType,
      uploadSize,
      duration,
    );
    const { FileTransfer } = await import("@capacitor/file-transfer");
    await FileTransfer.uploadFile({
      url: requestUploadUrl.uploadUrl,
      path: uploadPath,
      method: "PUT",
      headers: requestUploadUrl.headers,
      chunkedMode: false,
      // The presigned URL already contains percent-encoded query values.
      shouldEncodeUrlParams: false,
    });
    return {
      key: requestUploadUrl.key,
      kind: requestUploadUrl.kind,
      width,
      height,
      duration,
    };
  } finally {
    if (cacheName) await removeCacheFile(cacheName);
  }
}

