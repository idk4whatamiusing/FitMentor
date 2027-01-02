import { useEffect, useState } from "react";
import { MailWarning } from "lucide-react";
import { fetchEmailStatus, resendVerification } from "@/utils/oauth";
import { isPublicPage } from "@/utils/app-paths";

/**
 * Shows only to signed-in email accounts that have not verified yet.
 * Coach + community posting stay locked server-side until verified;
 * logging food/workouts keeps working (grace mode).
 */
export function EmailVerifyBanner() {
  const [visible, setVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (typeof window !== "undefined" && isPublicPage(window.location.pathname)) return;
    let cancelled = false;
    fetchEmailStatus()
      .then((result) => {
        if (!cancelled && result.ok && !result.verified) setVisible(true);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  if (!visible) return null;

  const resend = async () => {
    setBusy(true);
    setError("");
    try {
      const result = await resendVerification();
      setBusy(false);
      if (result.ok) setSent(true);
      else setError(result.error);
    } catch {
      setBusy(false);
      setError("Could not resend right now. Try again in a bit.");
    }
  };

  return (
    <div className="border-b border-orange/30 bg-orange/10 px-4 py-2.5">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-center gap-x-3 gap-y-1.5 text-center sm:justify-between sm:text-left">
        <p className="flex items-center gap-2 text-sm text-foreground">
          <MailWarning className="h-4 w-4 shrink-0 text-orange" />
          <span>
            <span className="font-semibold">Verify your email</span> to unlock the AI coach and
            community posting.
          </span>
        </p>
        <div className="flex items-center gap-3">
          {sent ? (
            <span className="text-xs font-medium text-muted-foreground">
              Verification email sent — check your inbox.
            </span>
          ) : (
            <button
              type="button"
              onClick={resend}
              disabled={busy}
              className="rounded-full bg-orange px-4 py-1.5 text-xs font-semibold text-white transition-transform hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-60"
            >
              {busy ? "Sending…" : "Resend email"}
            </button>
          )}
          {error ? (
            <span role="alert" className="text-xs text-red-500">
              {error}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
}
