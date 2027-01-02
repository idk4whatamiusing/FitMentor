import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Fingerprint, ShieldCheck } from "lucide-react";
import {
  beginPasskeyLogin,
  finishPasskeyLogin,
  getSecondFactorContext,
  verifySecondFactorCode,
} from "@/utils/oauth";
import { authenticatePasskeyFromOptions, passkeysSupported } from "@/utils/passkey";

import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/auth/second-factor")({
  head: () =>
    pageHead({
      title: "Verify it's you — FitMentor",
      description: "Complete two-factor or passkey verification to finish signing in to FitMentor.",
      noindex: true,
    }),
  component: SecondFactor,
});

type Context = {
  email: string;
  name: string;
  userExists: boolean;
  challenge: string | null;
};

const inputClass =
  "h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-orange disabled:opacity-50";

function SecondFactor() {
  const [pendingId, setPendingId] = useState("");
  const [ctx, setCtx] = useState<Context | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [code, setCode] = useState("");
  const [useRecovery, setUseRecovery] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [canPasskey, setCanPasskey] = useState(false);

  useEffect(() => {
    setCanPasskey(passkeysSupported());
    const id = new URLSearchParams(window.location.search).get("pending") ?? "";
    setPendingId(id);
    if (!id) {
      setLoaded(true);
      return;
    }
    getSecondFactorContext({ data: { pendingId: id } })
      .then((r) => setCtx(r as Context | null))
      .catch(() => setCtx(null))
      .finally(() => setLoaded(true));
  }, []);

  const destination = ctx?.userExists ? "/home" : "/onboarding";

  const submitCode = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const r = await verifySecondFactorCode({
        data: useRecovery
          ? { pendingId, recoveryCode: code.trim() }
          : { pendingId, code: code.trim() },
      });
      if (r.ok) {
        window.location.href = r.destination;
      } else {
        setError(r.error);
        setBusy(false);
      }
    } catch {
      setError("Could not verify the code");
      setBusy(false);
    }
  };

  const startPasskeyLogin = async () => {
    if (!ctx?.challenge) return;
    setError("");
    setBusy(true);
    try {
      const begin = await beginPasskeyLogin({ data: { email: ctx.email } });
      if (!begin?.ok) throw new Error(begin?.error ?? "Passkey sign-in unavailable");
      const credential = await authenticatePasskeyFromOptions(begin.options);
      const result = await finishPasskeyLogin({
        data: { pendingId: begin.pendingId, credential, challenge: ctx.challenge },
      });
      if (result?.ok) {
        window.location.href = destination;
        return;
      }
      setError(result?.error ?? "Passkey could not be verified");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Passkey sign-in failed");
    }
    setBusy(false);
  };

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-background px-4 py-10"
    >
      <div className="w-full max-w-sm">
        <span className="inline-flex rounded-full bg-orange/15 p-3">
          <ShieldCheck className="h-5 w-5 text-orange" aria-hidden />
        </span>
        <h1 className="mt-4 text-2xl font-semibold tracking-tight text-foreground">
          Verify it&rsquo;s you
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {ctx
            ? `You're signed in as ${ctx.email}. Confirm with your second factor to finish.`
            : "Confirm your second factor to finish signing in."}
        </p>

        {!loaded ? (
          <p role="status" className="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
            <span
              aria-hidden
              className="h-4 w-4 animate-spin rounded-full border-2 border-foreground border-t-transparent"
            />
            Loading…
          </p>
        ) : !ctx ? (
          <>
            <p role="alert" className="mt-6 text-sm text-destructive">
              This verification session expired. Please sign in again.
            </p>
            <a
              href="/signin"
              className="mt-4 inline-block rounded-full bg-foreground px-6 py-2.5 text-sm font-semibold text-background"
            >
              Go to sign in
            </a>
          </>
        ) : (
          <>
            {canPasskey && ctx.challenge ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void startPasskeyLogin()}
                className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-orange text-sm font-semibold text-white disabled:pointer-events-none disabled:opacity-60"
              >
                <Fingerprint className="h-4 w-4" aria-hidden />
                {busy ? "Waiting for passkey…" : "Use passkey"}
              </button>
            ) : null}
            <form onSubmit={submitCode} className="mt-4 space-y-3">
              <label className="block">
                <span className="label-micro text-muted-foreground">
                  {useRecovery ? "Recovery code" : "Authenticator code"}
                </span>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? "second-factor-error" : undefined}
                  inputMode={useRecovery ? "text" : "numeric"}
                  autoComplete="one-time-code"
                  autoFocus={!canPasskey}
                  maxLength={useRecovery ? 20 : 6}
                  placeholder={useRecovery ? "XXXX-XXXX" : "123456"}
                  className={`${inputClass} mt-1.5 text-center tracking-[0.2em]`}
                />
              </label>
              {error ? (
                <p id="second-factor-error" role="alert" className="text-sm text-red-500">
                  {error}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={busy || code.trim().length < (useRecovery ? 4 : 6)}
                className="w-full rounded-full bg-foreground py-3 text-sm font-semibold text-background disabled:pointer-events-none disabled:opacity-60"
              >
                {busy ? "Verifying…" : "Verify and continue"}
              </button>
              <p className="text-center">
                <button
                  type="button"
                  onClick={() => {
                    setUseRecovery((v) => !v);
                    setCode("");
                    setError("");
                  }}
                  className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                >
                  {useRecovery
                    ? "Use an authenticator code instead"
                    : "Use a recovery code instead"}
                </button>
              </p>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
