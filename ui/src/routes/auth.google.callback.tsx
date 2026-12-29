import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { exchangeGoogleCode } from "@/utils/oauth";

export const Route = createFileRoute("/auth/google/callback")({
  head: () => ({ meta: [{ title: "Signing in — FitMentor" }] }),
  component: GoogleCallback,
});

function GoogleCallback() {
  const [error, setError] = useState("");
  const [canSignUp, setCanSignUp] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const errorParam = params.get("error");
    if (errorParam) {
      setError(
        errorParam === "consent_required"
          ? "Please authorize the app by signing in with the button below"
          : "Google authorization was cancelled or denied",
      );
      return;
    }
    const code = params.get("code");
    if (!code) {
      setError("No authorization code received from Google");
      return;
    }
    const state = params.get("state") || "";
    exchangeGoogleCode({ data: { code, state } })
      .then((result) => {
        if (result.ok) {
          // Paid-plan intent from the pricing popup: returning users resume
          // checkout now; new users finish onboarding first (the welcome
          // paywall there carries the intent).
          const intent = (() => {
            try {
              const value = localStorage.getItem("fitmentor.planIntent");
              return value === "pro" || value === "premium" || value === "unlimited"
                ? value
                : null;
            } catch {
              return null;
            }
          })();
          if (intent && result.userExists !== false) {
            window.location.replace(`/settings?plan=${intent}#plan`);
          } else if (result.userExists === false) {
            // New user → go to onboarding; existing user → go to dashboard
            window.location.replace("/onboarding");
          } else {
            window.location.replace("/home");
          }
        } else if (result.error === "user_exists") {
          setError("An account already exists with this Google account. Please sign in instead.");
        } else if (result.error === "user_not_found") {
          setCanSignUp(true);
          setError(
            "FitMentor couldn’t find an account for the Google account you selected. If you already have a FitMentor account, try signing in with the original Google account.",
          );
        } else if (result.error === "account_lookup_unavailable") {
          setError("FitMentor couldn’t check your account right now. Please try signing in again.");
        } else if (result.error === "account_creation_unavailable") {
          setError("FitMentor couldn’t create your account right now. Please try again.");
        } else {
          setError("FitMentor couldn’t complete Google sign-in. Please try again.");
        }
      })
      .catch(() => setError("FitMentor couldn’t complete Google sign-in. Please try again."));
  }, []);

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="max-w-sm text-center">
          <h1 className="text-xl font-bold text-foreground">Sign in failed</h1>
          <p role="alert" className="mt-2 text-sm text-muted-foreground">
            {error}
          </p>
          <a
            href="/signin"
            className="mt-4 inline-flex items-center rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground"
          >
            Try signing in again
          </a>
          {canSignUp && (
            <a href="/signup" className="mt-4 block text-sm font-medium underline">
              Create an account
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="flex items-center gap-3 text-muted-foreground">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-foreground border-t-transparent" />
        Signing you in…
      </div>
    </div>
  );
}
