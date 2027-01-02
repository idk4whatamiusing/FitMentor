export const SESSION_COOKIE = "fitmentor_session";

/**
 * Reads the API-issued session token from a raw Cookie header.
 *
 * Keeping the cookie parsing pure lets the Cloudflare Worker entry (`server.ts`)
 * authenticate without importing request-scoped TanStack server helpers.
 */
export function readSessionToken(cookieHeader: string | null | undefined): string | null {
  if (!cookieHeader) return null;
  const prefix = `${SESSION_COOKIE}=`;
  const part = cookieHeader
    .split(";")
    .map((value) => value.trim())
    .find((value) => value.startsWith(prefix));
  if (!part) return null;
  let token = part.slice(prefix.length);
  try {
    token = decodeURIComponent(token);
  } catch {
    // keep the raw value; API validation will reject malformed tokens
  }
  return token.trim() || null;
}
