import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { requestPasswordReset, resetEmailPassword } from "@/utils/oauth";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/auth/reset")({
  head: () =>
    pageHead({
      title: "Reset password — FitMentor",
      description: "Request a FitMentor password reset link or choose a new password.",
      noindex: true,
    }),
  component: ResetPassword,
});

const inputClass =
  "h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-orange disabled:opacity-50";

function ResetPassword() {
  const [token, setToken] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [sent, setSent] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get("token"));
  }, []);

  const submitReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (password.length < 10) {
      setError("Password must be at least 10 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const result = await resetEmailPassword({
        data: { token: token ?? "", newPassword: password },
      });
      setBusy(false);
      if (result.ok) setDone(true);
      else setError(result.error);
    } catch {
      setBusy(false);
      setError("Could not reset your password right now. Please try again.");
    }
  };

  const submitRequest = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    if (!email.trim()) {
      setError("Enter the email you signed up with.");
      return;
    }
    setBusy(true);
    try {
      const result = await requestPasswordReset({ data: { email: email.trim() } });
      setBusy(false);
      if (result.ok) setSent(true);
      else setError(result.error);
    } catch {
      setBusy(false);
      setError("Could not send the email right now. Please try again.");
    }
  };

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-background px-4 py-10"
    >
      <div className="w-full max-w-sm">
        <p className="label-micro text-orange">Password</p>
        <h1 className="mt-2 text-2xl font-semibold tracking-tight text-foreground">
          {token ? "Choose a new password" : "Reset your password"}
        </h1>

        {done ? (
          <div role="status" className="mt-5 text-center">
            <p className="text-sm leading-relaxed text-muted-foreground">
              Password updated. Sign in with your new password.
            </p>
            <a
              href="/signin"
              className="mt-5 inline-block rounded-full bg-foreground px-6 py-2.5 text-sm font-semibold text-background"
            >
              Go to sign in
            </a>
          </div>
        ) : token ? (
          <form onSubmit={submitReset} className="mt-6 space-y-3">
            <div>
              <label
                htmlFor="reset-new-password"
                className="label-micro text-muted-foreground"
              >
                New password
              </label>
              <div className="relative mt-1.5">
                <input
                  id="reset-new-password"
                  type={show ? "text" : "password"}
                  autoComplete="new-password"
                  aria-invalid={error ? true : undefined}
                  aria-describedby={error ? "reset-error" : undefined}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="At least 10 characters"
                  className={`${inputClass} pr-12`}
                />
                <button
                  type="button"
                  aria-label={show ? "Hide password" : "Show password"}
                  aria-pressed={show}
                  onClick={() => setShow((v) => !v)}
                  className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-muted-foreground hover:text-foreground"
                >
                  {show ? (
                    <EyeOff className="h-4 w-4" aria-hidden />
                  ) : (
                    <Eye className="h-4 w-4" aria-hidden />
                  )}
                </button>
              </div>
            </div>
            <label className="block">
              <span className="label-micro text-muted-foreground">Confirm new password</span>
              <input
                type={show ? "text" : "password"}
                autoComplete="new-password"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "reset-error" : undefined}
                value={confirm}
                onChange={(e) => setConfirm(e.target.value)}
                placeholder="Same password again"
                className={`${inputClass} mt-1.5`}
              />
            </label>
            {error ? (
              <p id="reset-error" role="alert" className="text-sm text-red-500">
                {error}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-full bg-orange py-3 text-sm font-semibold text-ink disabled:pointer-events-none disabled:opacity-60"
            >
              {busy ? "Saving…" : "Set new password"}
            </button>
            <p className="text-xs leading-relaxed text-muted-foreground">
              Reset links expire after 1 hour and work once. If yours expired, request a new one
              from the sign-in page.
            </p>
          </form>
        ) : sent ? (
          <p
            role="status"
            className="mt-6 rounded-xl border border-border bg-secondary/60 px-4 py-3 text-sm leading-relaxed text-foreground"
          >
            If an account exists for <span className="font-medium">{email.trim()}</span>, a reset
            link is on its way. Check your inbox (and spam folder).
          </p>
        ) : (
          <form onSubmit={submitRequest} className="mt-6 space-y-3">
            <label className="block">
              <span className="label-micro text-muted-foreground">Email</span>
              <input
                type="email"
                autoComplete="email"
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? "reset-error" : undefined}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className={`${inputClass} mt-1.5`}
              />
            </label>
            {error ? (
              <p id="reset-error" role="alert" className="text-sm text-red-500">
                {error}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-full bg-orange py-3 text-sm font-semibold text-ink disabled:pointer-events-none disabled:opacity-60"
            >
              {busy ? "Sending…" : "Email me a reset link"}
            </button>
            <p className="text-center">
              <a
                href="/signin"
                className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                Back to sign in
              </a>
            </p>
          </form>
        )}
      </div>
    </main>
  );
}
