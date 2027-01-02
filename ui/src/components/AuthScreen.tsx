import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { ArrowUpRight, Eye, EyeOff, Fingerprint } from "lucide-react";
import {
  checkSession,
  getGoogleAuthUrl,
  requestPasswordReset,
  signInWithEmail,
  signUpWithEmail,
  verifyEmailTotp,
  beginPasskeyLogin,
  finishPasskeyLogin,
} from "@/utils/oauth";
import {
  authenticatePasskeyFromOptions,
  friendlyPasskeyError,
  passkeysSupported,
} from "@/utils/passkey";
import { storedPlanIntent, storePlanIntent, validPaidTier } from "@/utils/plans";
import { useServerFn } from "@tanstack/react-start";
import { proxyAdminUnlock } from "@/services/api-proxy";
import { isNative } from "@/utils/platform";
import { SectionLabel, Wordmark } from "@/components/editorial";
import authImg from "@/assets/photos/auth-gym.webp";
import { LEGAL_VERSION } from "@/utils/legal";

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" aria-hidden>
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1Z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23Z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.1a6.6 6.6 0 0 1 0-4.2V7.06H2.18a11 11 0 0 0 0 9.88l3.66-2.84Z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15A11 11 0 0 0 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52Z"
      />
    </svg>
  );
}

const inputClass =
  "h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm outline-none transition-colors placeholder:text-muted-foreground/60 focus:border-orange disabled:opacity-50";

export function AuthScreen({ mode }: { mode: "signin" | "signup" }) {
  const [loading, setLoading] = useState(false);
  const [checking, setChecking] = useState(true);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [emailBusy, setEmailBusy] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [forgotOpen, setForgotOpen] = useState(false);
  const [totpChallenge, setTotpChallenge] = useState<string | null>(null);
  const adminUnlock = useServerFn(proxyAdminUnlock);
  const [totpCode, setTotpCode] = useState("");
  const [totpUseRecovery, setTotpUseRecovery] = useState(false);
  const [canPasskey, setCanPasskey] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);
  const [signupPending, setSignupPending] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const isSignup = mode === "signup";

  useEffect(() => {
    // Pricing popup sends logged-out visitors here with ?plan=<tier> — remember
    // the choice so checkout can resume for that exact tier after sign-up.
    const planParam = validPaidTier(new URLSearchParams(window.location.search).get("plan"));
    if (planParam) storePlanIntent(planParam);
    setCanPasskey(passkeysSupported());
    const search = new URLSearchParams(window.location.search);
    if (search.get("totp") === "google") {
      try {
        const challenge = localStorage.getItem("fitmentor.totpChallenge");
        if (challenge) {
          setTotpChallenge(challenge);
          localStorage.removeItem("fitmentor.totpChallenge");
        }
      } catch {
        // storage unavailable — code step just won't prefill
      }
    }
    checkSession()
      .then((s) => {
        if (s.ok) window.location.href = "/home";
        else setChecking(false);
      })
      .catch(() => setChecking(false));
  }, []);

  const continueWithGoogle = async () => {
    if (isSignup && !agreed) {
      setEmailError(
        "Confirm you are 18 or older and agree to the Terms of Service and Privacy Policy to create an account.",
      );
      return;
    }
    setLoading(true);
    try {
      const url = await getGoogleAuthUrl({ data: { mode: isSignup ? "signup" : "signin" } });
      const intent = storedPlanIntent();
      // Web returns a Google URL (intent is resumed by the callback page);
      // native returns an in-app path — returning users with paid intent go
      // straight to checkout; new users finish onboarding first (the welcome
      // paywall there carries the intent).
      if (intent && !isSignup && !url.startsWith("http")) {
        window.location.href = `/settings?plan=${intent}#plan`;
      } else {
        window.location.href = url;
      }
    } catch {
      setLoading(false);
    }
  };

  const postAuthDestination = () => {
    const intent = storedPlanIntent();
    return intent && !isSignup
      ? `/settings?plan=${intent}#plan`
      : isSignup
        ? "/onboarding"
        : "/home";
  };

  const submitTotp = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!totpChallenge) return;
    setEmailError("");
    setEmailBusy(true);
    try {
      const result = await verifyEmailTotp({
        data: totpUseRecovery
          ? { recoveryCode: totpCode.trim(), challenge: totpChallenge }
          : { code: totpCode.trim(), challenge: totpChallenge },
      });
      if (result.ok && "user" in result) {
        window.location.href = postAuthDestination();
      } else {
        setEmailError(result.ok ? "Invalid code" : result.error);
        setEmailBusy(false);
      }
    } catch {
      setEmailError("Could not verify the code. Please try again.");
      setEmailBusy(false);
    }
  };

  const signInWithPasskey = async (challenge?: string) => {
    setEmailError("");
    if (!passkeysSupported()) {
      setEmailError("Passkeys aren’t supported on this device");
      return;
    }
    setEmailBusy(true);
    try {
      const begin = await beginPasskeyLogin({
        data: { email: email.trim().includes("@") ? email.trim() : undefined },
      });
      if (!begin?.ok) throw new Error(begin?.error ?? "Passkey sign-in unavailable");
      if (email.trim().includes("@") && begin.hasPasskeys === false) {
        setEmailError(
          "No passkey set up for this account yet — sign in with your password and add one in Settings.",
        );
        setEmailBusy(false);
        return;
      }
      const credential = await authenticatePasskeyFromOptions(begin.options);
      const result = await finishPasskeyLogin({
        data: { pendingId: begin.pendingId, credential, challenge },
      });
      if (result?.ok && "requiresTotp" in result && result.requiresTotp) {
        setTotpChallenge(result.challenge);
        setTotpCode("");
        setEmailBusy(false);
        return;
      }
      if (result?.ok && "user" in result) {
        window.location.href = postAuthDestination();
        return;
      }
      setEmailError("error" in result ? result.error : "Passkey sign-in failed");
    } catch (e) {
      setEmailError(friendlyPasskeyError(e));
    }
    setEmailBusy(false);
  };

  const submitEmail = async (event: React.FormEvent) => {
    event.preventDefault();
    setEmailError("");
    // Admin shortcut: a bare username (no @) at sign-in goes to admin unlock.
    const identifier = email.trim();
    if (!isSignup && identifier && !identifier.includes("@")) {
      if (isNative()) {
        setEmailError(
          "Admin unlock on mobile needs an owner account already signed in. Sign in with the owner email first, then open /admin.",
        );
        return;
      }
      setEmailBusy(true);
      try {
        const r = await adminUnlock({ data: { username: identifier, password } });
        if (r?.ok && r.requiresTotp && r.challenge) {
          try {
            localStorage.setItem("fitmentor.adminChallenge", String(r.challenge));
          } catch {
            // storage unavailable — admin page will show the password step again
          }
          window.location.href = "/admin";
          return;
        }
        if (!r?.ok) {
          setEmailError(r?.error ?? "Invalid username or password");
        } else {
          window.location.href = "/admin";
          return;
        }
      } catch {
        setEmailError("Could not reach the server");
      }
      setEmailBusy(false);
      return;
    }
    if (isSignup && !name.trim()) {
      setEmailError("Tell us your name so your coach can greet you properly.");
      return;
    }
    if (!email.trim()) {
      setEmailError("Enter your email address.");
      return;
    }
    if (password.length < 10) {
      setEmailError("Password must be at least 10 characters.");
      return;
    }
    if (isSignup && !agreed) {
      setEmailError(
        "Confirm you are 18 or older and agree to the Terms of Service and Privacy Policy to create an account.",
      );
      return;
    }
    setEmailBusy(true);
    try {
      const result = isSignup
        ? await signUpWithEmail({
            data: { email: email.trim(), password, name: name.trim(), legalVersion: LEGAL_VERSION },
          })
        : await signInWithEmail({ data: { email: email.trim(), password } });
      if (result.ok && "requiresEmailVerification" in result) {
        setSignupPending(true);
        setEmailBusy(false);
      } else if (result.ok && "requiresTotp" in result && result.requiresTotp) {
        setTotpChallenge(result.challenge);
        setEmailBusy(false);
      } else if (result.ok) {
        // New users always finish onboarding first (welcome paywall there
        // resumes the intent); returning users with intent go to checkout.
        window.location.href = postAuthDestination();
      } else {
        setEmailError(result.error);
        setEmailBusy(false);
      }
    } catch {
      setEmailError("Could not reach FitMentor. Check your connection and try again.");
      setEmailBusy(false);
    }
  };

  const submitForgot = async (event: React.FormEvent) => {
    event.preventDefault();
    setEmailError("");
    if (!email.trim()) {
      setEmailError("Enter the email you signed up with.");
      return;
    }
    setEmailBusy(true);
    try {
      const result = await requestPasswordReset({ data: { email: email.trim() } });
      setEmailBusy(false);
      if (result.ok) setForgotSent(true);
      else setEmailError(result.error);
    } catch {
      setEmailBusy(false);
      setEmailError("Could not send the email right now. Please try again.");
    }
  };

  if (checking) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="flex min-h-screen items-center justify-center bg-background"
      >
        <div role="status" className="flex items-center gap-3 text-sm text-muted-foreground">
          <span
            aria-hidden
            className="h-4 w-4 animate-spin rounded-full border-2 border-foreground border-t-transparent"
          />
          Checking your session…
        </div>
      </main>
    );
  }

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="grid min-h-screen bg-background lg:grid-cols-[1.05fr_0.95fr]"
    >
      <div className="relative flex min-h-screen flex-col px-5 py-6 sm:px-10 lg:px-16">
        <div className="flex items-center justify-between">
          <Wordmark href="/" />
          <div className="flex items-center gap-4">
            <Link
              to={isSignup ? "/signin" : "/signup"}
              className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
            >
              {isSignup ? "I have an account" : "Create account"}
            </Link>
          </div>
        </div>

        <div className="flex flex-1 items-center py-12">
          <div className="w-full max-w-md">
            <SectionLabel index={isSignup ? "01" : "02"}>
              {isSignup ? "Create account" : "Welcome back"}
            </SectionLabel>
            <h1 className="mt-5 text-5xl font-semibold leading-[0.92] tracking-[-0.045em] sm:text-6xl">
              {isSignup ? (
                <>
                  Start your <br />
                  first <span className="text-orange">week.</span>
                </>
              ) : (
                <>
                  Back to <br />
                  the <span className="text-orange">work.</span>
                </>
              )}
            </h1>
            <p className="mt-5 max-w-sm text-sm leading-relaxed text-muted-foreground">
              {isSignup
                ? "One account for your workouts, meals, coach, and progress. Free to start, no card needed."
                : "Pick up your plan, your streak, and your coach exactly where you left them."}
            </p>

            {isSignup ? (
              <label className="mt-6 flex items-start gap-2.5 text-xs leading-relaxed text-muted-foreground">
                <input
                  type="checkbox"
                  checked={agreed}
                  onChange={(event) => {
                    setAgreed(event.target.checked);
                    setEmailError("");
                  }}
                  className="mt-0.5 h-4 w-4 shrink-0 accent-orange"
                />
                <span>
                  I confirm I am 18 or older (or the legal age of majority where I live), and I
                  agree to the{" "}
                  <Link
                    to="/terms"
                    onClick={(event) => event.stopPropagation()}
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    Terms of Service
                  </Link>{" "}
                  and{" "}
                  <Link
                    to="/privacy"
                    onClick={(event) => event.stopPropagation()}
                    className="underline underline-offset-2 hover:text-foreground"
                  >
                    Privacy Policy
                  </Link>
                  , including how FitMentor handles my personal information.
                </span>
              </label>
            ) : null}

            <button
              type="button"
              onClick={continueWithGoogle}
              disabled={loading || (isSignup && !agreed)}
              className="group mt-9 flex w-full items-center justify-between rounded-full bg-foreground py-2 pl-5 pr-2 text-sm font-semibold text-background transition-transform hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-60"
            >
              <span className="flex items-center gap-3">
                {loading ? (
                  <span
                    aria-hidden
                    className="h-5 w-5 animate-spin rounded-full border-2 border-background/40 border-t-background"
                  />
                ) : (
                  <span className="flex h-8 w-8 items-center justify-center rounded-full bg-white">
                    <GoogleIcon className="h-4 w-4" />
                  </span>
                )}
                {loading
                  ? "Opening Google…"
                  : isSignup
                    ? "Sign up with Google"
                    : "Continue with Google"}
              </span>
              <span className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-white transition-transform group-hover:rotate-45">
                <ArrowUpRight className="h-4 w-4" />
              </span>
            </button>

            <div className="mt-7 flex items-center gap-4" aria-hidden>
              <span className="h-px flex-1 bg-border" />
              <span className="text-[11px] font-medium uppercase tracking-[0.12em] text-muted-foreground">
                or continue with email
              </span>
              <span className="h-px flex-1 bg-border" />
            </div>

            {totpChallenge ? (
              <form onSubmit={submitTotp} className="mt-6 space-y-3">
                <p className="text-sm leading-relaxed text-muted-foreground">
                  Two-factor check — enter the {totpUseRecovery ? "recovery code" : "6-digit code"}{" "}
                  from your authenticator app.
                </p>
                <label className="block">
                  <span className="label-micro text-muted-foreground">
                    {totpUseRecovery ? "Recovery code" : "Authenticator code"}
                  </span>
                  <input
                    value={totpCode}
                    onChange={(e) => setTotpCode(e.target.value)}
                    aria-invalid={emailError ? true : undefined}
                    aria-describedby={emailError ? "auth-error" : undefined}
                    inputMode={totpUseRecovery ? "text" : "numeric"}
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={totpUseRecovery ? 20 : 6}
                    placeholder={totpUseRecovery ? "XXXX-XXXX" : "123456"}
                    className={`${inputClass} mt-1.5 text-center tracking-[0.2em]`}
                  />
                </label>
                {emailError ? (
                  <p id="auth-error" role="alert" className="text-sm text-red-500">
                    {emailError}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={emailBusy || totpCode.trim().length < (totpUseRecovery ? 4 : 6)}
                  className="w-full rounded-full bg-orange py-3 text-sm font-semibold text-white transition-transform hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-60"
                >
                  {emailBusy ? "Verifying…" : "Verify and sign in"}
                </button>
                {canPasskey ? (
                  <button
                    type="button"
                    disabled={emailBusy}
                    onClick={() => void signInWithPasskey(totpChallenge ?? undefined)}
                    className="flex min-h-11 w-full items-center justify-center gap-2 rounded-full border border-border text-sm font-semibold transition-colors hover:border-foreground/40 disabled:pointer-events-none disabled:opacity-60"
                  >
                    <Fingerprint className="h-4 w-4 text-orange" />
                    Use passkey instead
                  </button>
                ) : null}
                <p className="text-center">
                  <button
                    type="button"
                    onClick={() => {
                      setTotpUseRecovery((v) => !v);
                      setTotpCode("");
                      setEmailError("");
                    }}
                    className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    {totpUseRecovery
                      ? "Use an authenticator code instead"
                      : "Use a recovery code instead"}
                  </button>
                </p>
              </form>
            ) : signupPending ? (
              <div className="mt-6 rounded-xl border border-border bg-secondary/60 px-4 py-3 text-sm leading-relaxed text-foreground">
                Check your inbox — we sent a verification link to{" "}
                <span className="font-medium">{email.trim()}</span>. Tap it to activate your
                account, then sign in.
                <p className="mt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setSignupPending(false);
                      setEmail("");
                      setPassword("");
                      setEmailError("");
                    }}
                    className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    Use a different email
                  </button>
                </p>
              </div>
            ) : forgotOpen ? (
              forgotSent ? (
                <p className="mt-6 rounded-xl border border-border bg-secondary/60 px-4 py-3 text-sm leading-relaxed text-foreground">
                  If an account exists for <span className="font-medium">{email.trim()}</span>, a
                  password reset link is on its way. Check your inbox (and spam folder).
                </p>
              ) : (
                <form onSubmit={submitForgot} className="mt-6 space-y-3">
                  <label className="block">
                    <span className="label-micro text-muted-foreground">Email</span>
                    <input
                      type="email"
                      inputMode="email"
                      autoComplete="email"
                      aria-invalid={emailError ? true : undefined}
                      aria-describedby={emailError ? "auth-error" : undefined}
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="you@example.com"
                      className={`${inputClass} mt-1.5`}
                    />
                  </label>
                  {emailError ? (
                    <p id="auth-error" role="alert" className="text-sm text-red-500">
                      {emailError}
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    disabled={emailBusy}
                    className="w-full rounded-full bg-orange py-3 text-sm font-semibold text-white transition-transform hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-60"
                  >
                    {emailBusy ? "Sending…" : "Email me a reset link"}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setForgotOpen(false);
                      setEmailError("");
                    }}
                    className="w-full text-center text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                  >
                    Back to sign in
                  </button>
                </form>
              )
            ) : (
              <form onSubmit={submitEmail} className="mt-6 space-y-3">
                {isSignup ? (
                  <label className="block">
                    <span className="label-micro text-muted-foreground">Your name</span>
                    <input
                      type="text"
                      autoComplete="name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                      placeholder="e.g. Aarav Sharma"
                      className={`${inputClass} mt-1.5`}
                    />
                  </label>
                ) : null}
                <label className="block">
                  <span className="label-micro text-muted-foreground">Email</span>
                  <input
                    // Sign-in also accepts a bare admin username, so only
                    // enforce the email input type on the signup form.
                    type={isSignup ? "email" : "text"}
                    inputMode="email"
                    autoComplete="email"
                    aria-invalid={emailError ? true : undefined}
                    aria-describedby={emailError ? "auth-error" : undefined}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@example.com"
                    className={`${inputClass} mt-1.5`}
                  />
                </label>
                <div>
                  <label htmlFor="auth-password" className="label-micro text-muted-foreground">
                    Password
                  </label>
                  <div className="relative mt-1.5">
                    <input
                      id="auth-password"
                      type={showPassword ? "text" : "password"}
                      autoComplete={isSignup ? "new-password" : "current-password"}
                      aria-invalid={emailError ? true : undefined}
                      aria-describedby={emailError ? "auth-error" : undefined}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder={isSignup ? "At least 10 characters" : "Your password"}
                      className={`${inputClass} pr-12`}
                    />
                    <button
                      type="button"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      aria-pressed={showPassword}
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute right-1 top-1/2 flex h-11 w-11 -translate-y-1/2 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
                    >
                      {showPassword ? (
                        <EyeOff className="h-4 w-4" aria-hidden />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden />
                      )}
                    </button>
                  </div>
                </div>
                {emailError ? (
                  <p id="auth-error" role="alert" className="text-sm text-red-500">
                    {emailError}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={emailBusy}
                  className="w-full rounded-full bg-orange py-3 text-sm font-semibold text-white transition-transform hover:-translate-y-0.5 disabled:pointer-events-none disabled:opacity-60"
                >
                  {emailBusy
                    ? "One moment…"
                    : isSignup
                      ? "Create account with email"
                      : "Sign in with email"}
                </button>
                {isSignup ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    We will email you a verification link. The AI coach and community unlock as soon
                    as you tap it.
                  </p>
                ) : (
                  <p className="text-right">
                    <button
                      type="button"
                      onClick={() => {
                        setForgotOpen(true);
                        setEmailError("");
                      }}
                      className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                    >
                      Forgot password?
                    </button>
                  </p>
                )}
              </form>
            )}

            {!isSignup ? (
              <p className="mt-5 text-center text-xs leading-relaxed text-muted-foreground sm:text-left">
                By signing in you agree to the{" "}
                <Link to="/terms" className="underline underline-offset-2 hover:text-foreground">
                  Terms of Service
                </Link>{" "}
                and{" "}
                <Link to="/privacy" className="underline underline-offset-2 hover:text-foreground">
                  Privacy Policy
                </Link>
                .
              </p>
            ) : (
              <p className="mt-5 text-center text-xs leading-relaxed text-muted-foreground sm:text-left">
                Your confirmation above applies whether you continue with Google or email. Health
                information is optional and is asked for separately during setup.
              </p>
            )}

            <div className="mt-10 flex items-center gap-4 border-t border-border pt-6">
              {["No card required", "Home-style meal plans", "Coach included"].map((item) => (
                <span
                  key={item}
                  className="text-[10px] font-semibold uppercase tracking-[0.12em] text-muted-foreground"
                >
                  {item}
                </span>
              ))}
            </div>
          </div>
        </div>

        <p className="text-[11px] text-muted-foreground">© {new Date().getFullYear()} FitMentor</p>
      </div>

      <div className="relative hidden overflow-hidden bg-ink lg:block">
        <img
          src={authImg}
          alt="Athlete training in a dark gym"
          width={1200}
          height={1600}
          loading="lazy"
          decoding="async"
          className="absolute inset-0 h-full w-full object-cover opacity-80"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-ink via-ink/30 to-transparent" />
        <div className="absolute inset-x-10 bottom-12">
          <p className="label-micro text-orange">FitMentor</p>
          <p className="mt-4 max-w-md text-3xl font-semibold leading-tight text-cream">
            Discipline looks boring from the outside. It feels like everything from the inside.
          </p>
          <div className="mt-8 flex items-center gap-6 border-t border-white/15 pt-5">
            <div>
              <p className="text-xl font-medium text-cream">35 min</p>
              <p className="label-micro mt-1 text-cream/40">Typical session</p>
            </div>
            <div>
              <p className="text-xl font-medium text-cream">Home-first</p>
              <p className="label-micro mt-1 text-cream/40">Meal plans</p>
            </div>
            <div>
              <p className="text-xl font-medium text-cream">24/7</p>
              <p className="label-micro mt-1 text-cream/40">AI coach</p>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
