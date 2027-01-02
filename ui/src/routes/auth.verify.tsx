import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { verifyEmailToken } from "@/utils/oauth";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/auth/verify")({
  head: () =>
    pageHead({
      title: "Verifying your email — FitMentor",
      description: "Verify your email address for FitMentor.",
      noindex: true,
    }),
  component: VerifyEmail,
});

function VerifyEmail() {
  const [status, setStatus] = useState<"checking" | "done" | "error">("checking");
  const [error, setError] = useState("");

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("token") ?? "";
    if (!token) {
      setError("This verification link is missing its token.");
      setStatus("error");
      return;
    }
    verifyEmailToken({ data: { token } })
      .then((result) => {
        if (result.ok) {
          setStatus("done");
          window.setTimeout(() => window.location.replace("/home"), 1200);
        } else {
          setError(result.error);
          setStatus("error");
        }
      })
      .catch(() => {
        setError("Could not verify your email right now. Please try again.");
        setStatus("error");
      });
  }, []);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-background px-4"
    >
      <div className="w-full max-w-sm text-center">
        {status === "checking" && (
          <>
            <h1 className="sr-only">Verifying your email</h1>
            <div
              role="status"
              className="flex items-center justify-center gap-3 text-muted-foreground"
            >
              <span
                aria-hidden
                className="h-5 w-5 animate-spin rounded-full border-2 border-foreground border-t-transparent"
              />
              <span className="text-sm">Verifying your email…</span>
            </div>
          </>
        )}
        {status === "done" && (
          <div role="status">
            <p className="label-micro text-orange">Verified</p>
            <h1 className="mt-3 text-2xl font-semibold tracking-tight text-foreground">
              Your email is verified.
            </h1>
            <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
              Coach and community are unlocked. Taking you to FitMentor…
            </p>
            <a
              href="/home"
              className="mt-5 inline-block rounded-full bg-foreground px-6 py-2.5 text-sm font-semibold text-background"
            >
              Continue
            </a>
          </div>
        )}
        {status === "error" && (
          <>
            <h1 className="text-xl font-bold text-foreground">Link problem</h1>
            <p role="alert" className="mt-2 text-sm leading-relaxed text-muted-foreground">
              {error}
            </p>
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              Links expire after 24 hours and work once. Sign in, then resend a fresh link from
              Settings or the banner at the top of the app.
            </p>
            <a
              href="/signin"
              className="mt-5 inline-block rounded-full bg-foreground px-6 py-2.5 text-sm font-semibold text-background"
            >
              Go to sign in
            </a>
          </>
        )}
      </div>
    </main>
  );
}
