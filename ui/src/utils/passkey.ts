// Browser WebAuthn helpers: convert the server's base64url JSON options
// into BufferSource parameters and back. Guarded — callers check
// `passkeysSupported()` before offering passkey flows.

function b64urlToBytes(value: string): Uint8Array {
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, "=");
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function friendlyPasskeyError(error: unknown): string {
  if (error instanceof DOMException) {
    if (error.name === "NotAllowedError") {
      return "Passkey prompt was cancelled, or no passkey is available on this device yet. Sign in with your password and add one in Settings → Passkeys & biometrics.";
    }
    if (error.name === "InvalidStateError") {
      return "A passkey already exists on this device for this account.";
    }
    if (error.name === "SecurityError") {
      return "Passkeys need a secure context (HTTPS) on this site’s domain.";
    }
    if (error.name === "AbortError") {
      return "Passkey prompt timed out. Please try again.";
    }
  }
  return error instanceof Error ? error.message : "Passkey action failed";
}

export function passkeysSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    "PublicKeyCredential" in window &&
    !!navigator.credentials?.create &&
    !!navigator.credentials?.get
  );
}

type OptionsJson = {
  publicKey: Record<string, unknown>;
};

/** WebAuthn options JSON with base64url fields swapped for raw bytes. */
type PublicKeyOptionsWorking = {
  challenge: string | Uint8Array;
  user?: { id: string | Uint8Array; name?: string; displayName?: string };
  excludeCredentials?: Array<Record<string, unknown> & { id: string | Uint8Array }>;
  allowCredentials?: Array<Record<string, unknown> & { id: string | Uint8Array }>;
  [key: string]: unknown;
};

function credentialJson(credential: PublicKeyCredential): Record<string, unknown> {
  return credential.toJSON() as unknown as Record<string, unknown>;
}

/** options = CreationChallengeResponse JSON from the API ({ publicKey }). */
export async function createPasskeyFromOptions(
  options: OptionsJson,
): Promise<Record<string, unknown>> {
  const pk = structuredClone(options.publicKey) as unknown as PublicKeyOptionsWorking;
  pk.challenge = b64urlToBytes(String(pk.challenge));
  if (pk.user?.id) pk.user.id = b64urlToBytes(String(pk.user.id));
  if (Array.isArray(pk.excludeCredentials)) {
    pk.excludeCredentials = pk.excludeCredentials.map((c) => ({
      ...c,
      id: b64urlToBytes(String(c.id)),
    }));
  }
  const credential = (await navigator.credentials.create({
    publicKey: pk as unknown as PublicKeyCredentialCreationOptions,
  })) as PublicKeyCredential;
  if (!credential) throw new Error("Passkey creation was cancelled");
  return credentialJson(credential);
}

/** options = RequestChallengeResponse JSON from the API ({ publicKey }). */
export async function authenticatePasskeyFromOptions(
  options: OptionsJson,
): Promise<Record<string, unknown>> {
  const pk = structuredClone(options.publicKey) as unknown as PublicKeyOptionsWorking;
  pk.challenge = b64urlToBytes(String(pk.challenge));
  if (Array.isArray(pk.allowCredentials)) {
    pk.allowCredentials = pk.allowCredentials.map((c) => ({
      ...c,
      id: b64urlToBytes(String(c.id)),
    }));
  }
  const credential = (await navigator.credentials.get({
    publicKey: pk as unknown as PublicKeyCredentialRequestOptions,
  })) as PublicKeyCredential;
  if (!credential) throw new Error("Passkey sign-in was cancelled");
  return credentialJson(credential);
}
