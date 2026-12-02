import { useEffect, useState, type ReactNode } from "react";
import { useLocation } from "@tanstack/react-router";
import { isNative, platformName } from "@/utils/platform";
import { isPublicPage } from "@/utils/app-paths";
import { ensureSession } from "@/services/native/oauth";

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

  if (!guarded) return <>{children}</>;
  if (result?.path !== pathname) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background" role="status">
        <span className="sr-only">Checking your session</span>
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-foreground border-t-transparent" />
      </div>
    );
  }
  return <>{result.allowed ? children : notFound}</>;
}
