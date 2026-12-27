import type { Profile } from "@fitmentor/shared";
import { requestAvatarUpload, saveAvatar } from "@/services/sync";
import type { PickedMedia } from "@/utils/community";

const AVATAR_EDGE = 512;
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

/** Center-crop to square and re-encode as a 512px WebP avatar. */
export async function prepareAvatarImage(
  source: Blob,
): Promise<{ blob: Blob; contentType: string }> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(source);
  } catch {
    throw new Error("Use a JPEG, PNG, or WebP image.");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  const sx = Math.max(0, Math.floor((bitmap.width - side) / 2));
  const sy = Math.max(0, Math.floor((bitmap.height - side) / 2));
  const canvas = document.createElement("canvas");
  canvas.width = AVATAR_EDGE;
  canvas.height = AVATAR_EDGE;
  const context = canvas.getContext("2d");
  if (!context) {
    bitmap.close();
    throw new Error("Image processing is unavailable.");
  }
  context.drawImage(bitmap, sx, sy, side, side, 0, 0, AVATAR_EDGE, AVATAR_EDGE);
  bitmap.close();
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/webp", 0.85),
  );
  if (!blob) throw new Error("Could not prepare the image.");
  if (blob.size > AVATAR_MAX_BYTES) throw new Error("Avatar image is too large.");
  return { blob, contentType: blob.type || "image/webp" };
}

async function saveAvatarKey(key: string): Promise<Profile | null> {
  const saved = await saveAvatar({ data: { key } });
  return saved?.data?.profile ?? null;
}

/** Web path: presigned PUT straight to storage, then attach the key. */
export async function uploadAvatarBlob(
  blob: Blob,
  contentType: string,
): Promise<Profile | null> {
  const presigned = await requestAvatarUpload({
    data: { contentType, size: blob.size },
  });
  const upload = presigned?.data;
  if (!upload) throw new Error("Avatar uploads are not available right now.");
  const response = await fetch(upload.uploadUrl, {
    method: "PUT",
    headers: upload.headers,
    body: blob,
  });
  if (!response.ok) throw new Error("Upload failed. Try again.");
  return saveAvatarKey(upload.key);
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

/** Native path: the WebView cannot PUT a Blob via CapacitorHttp, so the
 * prepared file goes through the file-transfer plugin (same pattern as
 * community media uploads). */
export async function uploadAvatarNative(picked: PickedMedia): Promise<Profile | null> {
  const response = await fetch(picked.webPath);
  if (!response.ok) throw new Error("Could not read the selected file.");
  const { blob, contentType } = await prepareAvatarImage(await response.blob());
  const presigned = await requestAvatarUpload({
    data: { contentType, size: blob.size },
  });
  const upload = presigned?.data;
  if (!upload) throw new Error("Avatar uploads are not available right now.");

  const { Filesystem, Directory } = await import("@capacitor/filesystem");
  const name = `avatar-${Date.now()}-${Math.random().toString(36).slice(2)}.webp`;
  await Filesystem.writeFile({
    path: name,
    data: await blobToBase64(blob),
    directory: Directory.Cache,
    recursive: true,
  });
  try {
    const { uri } = await Filesystem.getUri({
      path: name,
      directory: Directory.Cache,
    });
    const { FileTransfer } = await import("@capacitor/file-transfer");
    await FileTransfer.uploadFile({
      url: upload.uploadUrl,
      path: uri,
      method: "PUT",
      headers: upload.headers,
      chunkedMode: false,
      shouldEncodeUrlParams: false,
    });
  } finally {
    await Filesystem.deleteFile({ path: name, directory: Directory.Cache }).catch(
      () => undefined,
    );
  }
  return saveAvatarKey(upload.key);
}
