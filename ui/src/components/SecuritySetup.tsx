import { useEffect, useState } from "react";
import { QRCode } from "react-qr-code";
import { Check, Fingerprint, Loader, ShieldCheck } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  beginPasskeyRegistration,
  enableTotp,
  fetchPasskeys,
  fetchTotpStatus,
  finishPasskeyRegistration,
  setupTotp,
} from "@/utils/oauth";
import { createPasskeyFromOptions, friendlyPasskeyError, passkeysSupported } from "@/utils/passkey";

/**
 * One-time post-onboarding security setup: passkey + authenticator 2FA.
 * Both optional and skippable — shown once per account (caller tracks seen).
 */
export function SecuritySetupDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [supported] = useState(() => passkeysSupported());
  const [pkState, setPkState] = useState<"idle" | "working" | "done" | "error">("idle");
  const [pkError, setPkError] = useState("");
  const [totpOn, setTotpOn] = useState(false);
  const [setup, setSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    fetchTotpStatus()
      .then((r) => {
        if (active) setTotpOn(r.enabled);
      })
      .catch(() => undefined);
    fetchPasskeys()
      .then((r) => {
        if (active && r.passkeys.length > 0) setPkState("done");
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open]);

  const createPasskey = async () => {
    setPkError("");
    setPkState("working");
    try {
      const begin = await beginPasskeyRegistration();
      if (!begin?.ok) throw new Error(begin?.error ?? "Could not start passkey setup");
      const credential = await createPasskeyFromOptions(begin.options);
      const finish = await finishPasskeyRegistration({
        data: { pendingId: begin.pendingId, credential },
      });
      if (!finish?.ok) throw new Error(finish?.error ?? "Passkey could not be saved");
      setPkState("done");
    } catch (e) {
      setPkState("error");
      setPkError(friendlyPasskeyError(e));
    }
  };

  const startTotp = async () => {
    setError("");
    setBusy(true);
    try {
      const r = await setupTotp();
      if (r.ok) {
        setSetup({ secret: r.secret, otpauthUrl: r.otpauthUrl });
      } else {
        setError(r.error);
      }
    } catch {
      setError("Could not start 2FA setup");
    } finally {
      setBusy(false);
    }
  };

  const confirmTotp = async () => {
    setError("");
    setBusy(true);
    try {
      const r = await enableTotp({ data: { code: code.trim() } });
      if (r.ok) {
        setTotpOn(true);
        setSetup(null);
        setCode("");
        setRecoveryCodes(r.recoveryCodes);
      } else {
        setError(r.error);
      }
    } catch {
      setError("Could not enable 2FA");
    } finally {
      setBusy(false);
    }
  };

  const anyOn = pkState === "done" || totpOn || recoveryCodes !== null;

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
      }}
    >
      <DialogContent className="block h-[100dvh] max-h-none w-full overflow-y-auto rounded-none p-0 sm:h-auto sm:max-h-[92vh] sm:w-[calc(100vw-2rem)] sm:max-w-lg sm:rounded-[2rem]">
        <div className="p-6 sm:p-8">
          <span className="inline-flex rounded-full bg-orange/15 p-3">
            <ShieldCheck className="h-5 w-5 text-orange" aria-hidden />
          </span>
          <DialogTitle className="mt-4 text-2xl font-semibold tracking-tight">
            Secure your account
          </DialogTitle>
          <DialogDescription className="mt-2 text-sm leading-relaxed text-muted-foreground">
            Add a passkey or authenticator code so only you can sign in — even if your password
            leaks. Both are optional and take a minute.
          </DialogDescription>

          {supported ? (
            <div className="mt-6 rounded-3xl border border-border bg-card p-5">
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Fingerprint className="h-4 w-4 text-orange" /> Passkey
              </p>
              <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                Face ID, fingerprint or device PIN — no password to type or steal.
              </p>
              {pkState === "done" ? (
                <p className="mt-3 flex items-center gap-1.5 text-sm font-medium text-orange">
                  <Check className="h-4 w-4" /> Passkey added
                </p>
              ) : (
                <>
                  {pkError ? (
                    <p role="alert" className="mt-2 text-sm text-destructive">
                      {pkError}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    disabled={pkState === "working"}
                    onClick={() => void createPasskey()}
                    className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-full bg-foreground px-5 text-sm font-semibold text-background disabled:pointer-events-none disabled:opacity-60"
                  >
                    {pkState === "working" ? (
                      <Loader className="h-4 w-4 animate-spin" />
                    ) : (
                      <Fingerprint className="h-4 w-4" />
                    )}
                    {pkState === "working" ? "Follow your device prompt…" : "Create a passkey"}
                  </button>
                </>
              )}
            </div>
          ) : null}

          <div className="mt-4 rounded-3xl border border-border bg-card p-5">
            <p className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="h-4 w-4 text-orange" /> Authenticator 2FA
            </p>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              A 6-digit code from your authenticator app after your password.
            </p>
            {recoveryCodes ? (
              <div className="mt-4 rounded-2xl border border-orange/40 bg-orange/5 p-4">
                <p className="text-sm font-semibold">Save your recovery codes</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Shown once — each works one time if you lose your authenticator.
                </p>
                <ul className="mt-3 grid grid-cols-2 gap-1.5 font-mono text-sm">
                  {recoveryCodes.map((c) => (
                    <li key={c} className="rounded-lg bg-card px-2.5 py-1.5 text-center">
                      {c}
                    </li>
                  ))}
                </ul>
              </div>
            ) : totpOn ? (
              <p className="mt-3 flex items-center gap-1.5 text-sm font-medium text-orange">
                <Check className="h-4 w-4" /> 2FA is on
              </p>
            ) : setup ? (
              <div className="mt-4">
                <div className="flex justify-center">
                  <span className="rounded-2xl bg-white p-3">
                    <QRCode value={setup.otpauthUrl} size={176} />
                  </span>
                </div>
                <p className="mt-3 break-all rounded-xl border border-border bg-background px-3 py-2 font-mono text-[11px]">
                  {setup.secret}
                </p>
                <div className="mt-3 flex items-center gap-2">
                  <input
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="123456"
                    aria-label="Authenticator code"
                    className="h-11 w-36 rounded-xl border border-border bg-background px-3 text-center tracking-[0.2em] outline-none focus:border-orange"
                  />
                  <button
                    type="button"
                    disabled={busy || code.trim().length < 6}
                    onClick={() => void confirmTotp()}
                    className="rounded-full bg-foreground px-5 py-2.5 text-xs font-semibold text-background disabled:pointer-events-none disabled:opacity-50"
                  >
                    {busy ? "Checking…" : "Confirm and enable"}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void startTotp()}
                className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-5 text-sm font-semibold hover:border-foreground/40 disabled:pointer-events-none disabled:opacity-60"
              >
                {busy ? <Loader className="h-4 w-4 animate-spin" /> : null}
                Enable with QR code
              </button>
            )}
            {error ? (
              <p role="alert" className="mt-2 text-sm text-destructive">
                {error}
              </p>
            ) : null}
          </div>

          <div className="mt-7 flex items-center justify-between">
            <button
              type="button"
              onClick={onClose}
              className="text-sm font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            >
              Skip for now
            </button>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex min-h-11 items-center rounded-full bg-orange px-7 text-sm font-semibold text-white transition-transform hover:-translate-y-0.5"
            >
              {anyOn ? "Done" : "Continue"}
            </button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
