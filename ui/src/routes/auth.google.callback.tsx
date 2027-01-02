import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect } from "react";
import { toast } from "sonner";
import { exchangeGoogleCode } from "@/utils/oauth";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/auth/google/callback")({
  head: () =>
    pageHead({
      title: "Signing in — FitMentor",
      description: "Completing Google sign-in for FitMentor.",
      noindex: true,
    }),
  component: GoogleCallback,
});

type Dest = "/signin" | "/signup";

function GoogleCallback() {
  const navigate = useNavigate();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const state = params.get("state") || "";
    const modeDest: Dest = state.startsWith("signup.") ? "/signup" : "/signin";

    // No full-page error screens: toast (top-right) + SPA redirect back to
    // the auth page the user started from.
    const fail = (message: string, dest: Dest) => {
      toast.error(message);
      void navigate({ to: dest, replace: true });
    };

    const errorParam = params.get("error");
    if (errorParam) {
      fail(
        errorParam === "consent_required"
          ? "Please authorize the app to continue"
          : "Google sign-in was cancelled",
        modeDest,
      );
      return;
    }
    const code = params.get("code");
    if (!code) {
      fail("No authorization code received from Google", modeDest);
      return;
    }
    if (!state) {
      fail("This sign-in link expired. Please try again", modeDest);
      return;
    }
    exchangeGoogleCode({ data: { code, state } })
      .then((result) => {
        const secondFactorResult = result as typeof result & {
          secondFactor?: boolean;
          pendingId?: string;
        };
        if (result.ok && secondFactorResult.secondFactor) {
          window.location.replace(
            `/auth/second-factor?pending=${encodeURIComponent(secondFactorResult.pendingId ?? "")}`,
          );
        } else if (result.ok) {
          // Paid-plan intent from the pricing popup: returning users resume
          // checkout now; new users finish onboarding first (the welcome
          // paywall there carries the intent).
          const intent = (() => {
            try {
              const value = localStorage.getItem("fitmentor.planIntent");
              return value === "pro" || value === "premium" || value === "unlimited" ? value : null;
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
          fail("An account already exists with this Google account — sign in instead", "/signin");
        } else if (result.error === "user_not_found") {
          // Plan intent (if any) already lives in localStorage from the
          // pricing popup, so plain /signup keeps the checkout resume intact.
          fail(
            "No account found for this Google account — create an account to continue",
            "/signup",
          );
        } else if (result.error === "account_lookup_unavailable") {
          fail("Couldn’t check your account right now. Please try again", modeDest);
        } else if (result.error === "account_creation_unavailable") {
          fail("Couldn’t create your account right now. Please try again", "/signup");
        } else if (result.error === "second_factor_unavailable") {
          fail("Couldn’t verify two-factor authentication right now. Please try again", modeDest);
        } else if (result.error === "oauth_state_invalid") {
          fail("This sign-in link expired. Please try again", modeDest);
        } else {
          fail("Couldn’t complete Google sign-in. Please try again", modeDest);
        }
      })
      .catch(() => fail("Couldn’t complete Google sign-in. Please try again", modeDest));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen items-center justify-center bg-background"
    >
      <div role="status" className="flex items-center gap-3 text-muted-foreground">
        <span
          aria-hidden
          className="h-5 w-5 animate-spin rounded-full border-2 border-foreground border-t-transparent"
        />
        Signing you in…
      </div>
    </main>
  );
}
