import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { isNative, platformName } from "@/utils/platform";
import { isPublicPage } from "@/utils/app-paths";
import { ensureSession, logout } from "@/services/native/oauth";
import { Fingerprint, Loader } from "lucide-react";

/**
 * Native-only shell behaviour. Mounted once at the root; renders nothing.
 *
 * - Android back moves through router history instead of closing the app
 * - Status bar icon colour follows the light/dark theme
 * - The WebView draws edge to edge, so CSS pads the status bar inset
 */
export function NativeApp() {
  useEffect(() => {
    document.documentElement.dataset.platform = platformName();
    if (!isNative()) return;

    let disposed = false;
    const cleanups: Array<() => void> = [];

    void (async () => {
      const [{ StatusBar, Style }, { App }] = await Promise.all([
        import("@capacitor/status-bar"),
        import("@capacitor/app"),
      ]);
      if (disposed) return;

      await StatusBar.setOverlaysWebView({ overlay: true }).catch(() => undefined);

      const applyTheme = () => {
        const dark = document.documentElement.classList.contains("dark");
        void StatusBar.setStyle({ style: dark ? Style.Dark : Style.Light }).catch(() => undefined);
      };
      applyTheme();

      const observer = new MutationObserver(applyTheme);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class"],
      });
      cleanups.push(() => observer.disconnect());

      const back = await App.addListener("backButton", ({ canGoBack }) => {
        if (canGoBack) window.history.back();
        else void App.minimizeApp();
      });
      cleanups.push(() => void back.remove());
    })();

    return () => {
      disposed = true;
      for (const cleanup of cleanups) cleanup();
    };
  }, []);

  return null;
}

// The packaged SPA can hydrate a prebuilt shell before route loaders run.
export function NativeAuthGate({
  children,
  notFound,
}: {
  children: ReactNode;
  notFound: ReactNode;
}) {
  const { pathname } = useLocation();
  const guarded =
    (import.meta.env.VITE_FITMENTOR_PACKAGED || isNative()) && !isPublicPage(pathname);
  const [result, setResult] = useState<{ path: string; allowed: boolean } | null>(null);
  const [bioNeeded, setBioNeeded] = useState(false);
  const [bioBusy, setBioBusy] = useState(false);
  const [bioError, setBioError] = useState("");

  useEffect(() => {
    if (!guarded) {
      setResult(null);
      return;
    }
    let active = true;
    void ensureSession()
      .catch(() => false)
      .then((allowed) => {
        if (active) setResult({ path: pathname, allowed });
      });
    return () => {
      active = false;
    };
  }, [guarded, pathname]);

  // Optional biometric unlock: when enabled on this device, the stored
  // session stays locked behind a Face/fingerprint prompt until verified.
  useEffect(() => {
    if (!guarded || result?.allowed !== true) return;
    let flag = false;
    try {
      flag = localStorage.getItem("fitmentor.biometricUnlock") === "1";
    } catch {
      return;
    }
    if (!flag) return;
    let active = true;
    void (async () => {
      try {
        const { BiometricAuth } = await import("@aparajita/capacitor-biometric-auth");
        const avail = await BiometricAuth.checkBiometry();
        if (active && avail.isAvailable) setBioNeeded(true);
      } catch {
        // plugin unavailable — don't lock the user out
      }
    })();
    return () => {
      active = false;
    };
  }, [guarded, result?.allowed]);

  const unlockBiometric = async () => {
    setBioBusy(true);
    setBioError("");
    try {
      const { BiometricAuth } = await import("@aparajita/capacitor-biometric-auth");
      await BiometricAuth.authenticate({ reason: "Unlock FitMentor" });
      setBioNeeded(false);
    } catch {
      setBioError("Biometric unlock didn’t work. Try again or sign out.");
    } finally {
      setBioBusy(false);
    }
  };

  if (!guarded) return <>{children}</>;
  if (guarded && result?.allowed && bioNeeded) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="flex min-h-screen items-center justify-center bg-background px-5"
      >
        <div className="w-full max-w-sm text-center">
          <span className="inline-flex rounded-full bg-orange/15 p-4">
            <Fingerprint className="h-6 w-6 text-orange" aria-hidden />
          </span>
          <h1 className="mt-4 text-xl font-semibold tracking-tight">Locked</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Use Face ID or your fingerprint to open FitMentor.
          </p>
          {bioError ? (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {bioError}
            </p>
          ) : null}
          <button
            type="button"
            disabled={bioBusy}
            aria-busy={bioBusy}
            onClick={() => void unlockBiometric()}
            className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-orange text-sm font-semibold text-white disabled:pointer-events-none disabled:opacity-60"
          >
            {bioBusy ? (
              <Loader className="h-4 w-4 animate-spin" aria-hidden />
            ) : (
              <Fingerprint className="h-4 w-4" aria-hidden />
            )}
            Unlock with biometrics
          </button>
          <button
            type="button"
            onClick={() => logout()}
            className="mt-3 w-full text-sm font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          >
            Sign out instead
          </button>
        </div>
      </main>
    );
  }
  if (result?.path !== pathname) {
    return (
      <main
        id="main-content"
        tabIndex={-1}
        className="flex min-h-screen items-center justify-center bg-background"
        role="status"
      >
        <span className="sr-only">Checking your session</span>
        <span
          aria-hidden
          className="h-5 w-5 animate-spin rounded-full border-2 border-foreground border-t-transparent"
        />
      </main>
    );
  }
  return <>{result.allowed ? children : notFound}</>;
}
