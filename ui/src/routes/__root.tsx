import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  Link,
  createRootRouteWithContext,
  notFound,
  useRouter,
  HeadContent,
  Scripts,
  type ErrorComponentProps,
} from "@tanstack/react-router";
import { useEffect, useState, type ReactNode } from "react";
import { reportLovableError } from "../utils/lovable-error-reporting";
import { Toaster } from "../components/ui/sonner";
import { loadThemeMode, resolveTheme, ensureSystemThemeListener } from "../utils/theme";
import { isNative } from "../utils/platform";
import { ensureSession } from "../services/native/oauth";
import { checkSession } from "@/utils/oauth";
import { isPublicPage } from "@/utils/app-paths";
import { NativeApp, NativeAuthGate } from "../components/NativeApp";
import { BroadcastBanner } from "../components/BroadcastBanner";
import { EmailVerifyBanner } from "../components/EmailVerifyBanner";
import appCss from "../styles.css?url";
import { OG_IMAGE_URL, SITE_NAME } from "@/utils/seo";

function initTheme() {
  if (typeof document !== "undefined") {
    const forcedLight =
      typeof window !== "undefined" && !isNative() && window.location.pathname === "/";
    document.documentElement.classList.toggle(
      "dark",
      !forcedLight && resolveTheme(loadThemeMode()) === "dark",
    );
    ensureSystemThemeListener();
  }
}
initTheme();

// Clear legacy client-side remember cookie (replaced by KV-backed session)
if (typeof document !== "undefined") {
  document.cookie = "fitmentor_remember=; Path=/; Max-Age=0";
}

function NotFoundComponent() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen flex-col items-center justify-center bg-background px-5 text-center"
    >
      <p className="label-micro text-orange">404</p>
      <h1 className="mt-5 text-6xl font-semibold leading-none tracking-[-0.05em] sm:text-8xl">
        Lost rep.
      </h1>
      <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted-foreground">
        This page doesn't exist. Reset, breathe, and head back to the plan.
      </p>
      <Link
        to="/"
        className="mt-8 inline-flex items-center gap-3 rounded-full bg-foreground py-2 pl-6 pr-2 text-sm font-semibold text-background transition-transform hover:-translate-y-0.5"
      >
        Back home
        <span
          className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-white"
          aria-hidden
        >
          ↗
        </span>
      </Link>
    </main>
  );
}

function ErrorComponent({ error, reset }: ErrorComponentProps) {
  console.error(error);
  const router = useRouter();
  useEffect(() => {
    reportLovableError(error, { boundary: "tanstack_root_error_component" });
  }, [error]);

  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex min-h-screen flex-col items-center justify-center bg-background px-5 text-center"
    >
      <p className="label-micro text-orange">Error</p>
      <h1 className="mt-5 text-5xl font-semibold leading-[0.95] tracking-[-0.05em] sm:text-7xl">
        That set didn't load.
      </h1>
      <p className="mt-4 max-w-sm text-sm leading-relaxed text-muted-foreground">
        Something went wrong on our end. Try again, or head back to the plan.
      </p>
      <div className="mt-8 flex flex-wrap justify-center gap-2">
        <button
          type="button"
          onClick={() => {
            router.invalidate();
            reset();
          }}
          className="inline-flex items-center rounded-full bg-foreground px-6 py-3 text-sm font-semibold text-background"
        >
          Try again
        </button>
        <a
          href="/"
          className="inline-flex items-center rounded-full border border-border px-6 py-3 text-sm font-semibold transition-colors hover:bg-secondary"
        >
          Go home
        </a>
      </div>
    </main>
  );
}

export const Route = createRootRouteWithContext<{ queryClient: QueryClient }>()({
  beforeLoad: async ({ location }) => {
    if (isPublicPage(location.pathname)) return undefined;
    const allowed = await (
      isNative() ? ensureSession() : checkSession().then((session) => session.ok)
    ).catch(() => false);
    if (allowed) return undefined;
    // Admin console gates itself (AdminPage shows the lock screen until a
    // valid admin token exists; every data endpoint enforces it too), so
    // admin paths must reach the page without an app user session.
    if (location.pathname === "/admin" || location.pathname.startsWith("/admin/")) {
      return undefined;
    }
    throw notFound({ routeId: "__root__" });
  },
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      { name: "viewport", content: "width=device-width, initial-scale=1, viewport-fit=cover" },
      { name: "theme-color", content: "#F3F0E8", media: "(prefers-color-scheme: light)" },
      { name: "theme-color", content: "#141A0B", media: "(prefers-color-scheme: dark)" },
      { title: "FitMentor — Train like you mean it" },
      {
        name: "description",
        content:
          "Transform your body with personalized workouts, meals from your own kitchen, and an AI coach that knows your plan — anywhere in the world.",
      },
      { name: "author", content: "FitMentor" },
      { name: "apple-mobile-web-app-capable", content: "yes" },
      { name: "apple-mobile-web-app-status-bar-style", content: "default" },
      { name: "mobile-web-app-capable", content: "yes" },
      { property: "og:title", content: "FitMentor — Train like you mean it" },
      {
        property: "og:description",
        content:
          "Personalized workouts, meals from your own kitchen, and an AI coach in your pocket.",
      },
      { property: "og:type", content: "website" },
      { property: "og:site_name", content: SITE_NAME },
      { property: "og:locale", content: "en_US" },
      { property: "og:image", content: OG_IMAGE_URL },
      { property: "og:image:width", content: "1200" },
      { property: "og:image:height", content: "630" },
      {
        property: "og:image:alt",
        content: "Athlete training with battle ropes on FitMentor",
      },
      { name: "twitter:card", content: "summary_large_image" },
      { name: "twitter:title", content: "FitMentor — Train like you mean it" },
      {
        name: "twitter:description",
        content:
          "Personalized workouts, meals from your own kitchen, and an AI coach in your pocket.",
      },
      { name: "twitter:image", content: OG_IMAGE_URL },
    ],
    links: [
      {
        rel: "stylesheet",
        href: appCss,
      },
      { rel: "manifest", href: "/manifest.json" },
      { rel: "icon", type: "image/png", sizes: "32x32", href: "/icons/icon-32.png" },
      { rel: "icon", type: "image/png", sizes: "64x64", href: "/icons/icon-64.png" },
      { rel: "apple-touch-icon", sizes: "180x180", href: "/icons/apple-touch-icon.png" },
    ],
  }),
  shellComponent: RootShell,
  component: RootComponent,
  notFoundComponent: NotFoundComponent,
  errorComponent: ErrorComponent,
});

function RootShell({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <HeadContent />
      </head>
      <body>
        {children}
        <Scripts />
      </body>
    </html>
  );
}

function RootComponent() {
  const { queryClient } = Route.useRouteContext();

  return (
    <QueryClientProvider client={queryClient}>
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-foreground focus:px-5 focus:py-3 focus:text-sm focus:font-semibold focus:text-background"
      >
        Skip to content
      </a>
      <NativeApp />
      <EmailVerifyBanner />
      <BroadcastBanner />
      <NativeAuthGate notFound={<NotFoundComponent />}>
        <Outlet />
      </NativeAuthGate>
      <ClientOnlyToaster />
    </QueryClientProvider>
  );
}

function ClientOnlyToaster() {
  const [mounted, setMounted] = useState(false);
  const [isDark, setIsDark] = useState(true);
  useEffect(() => {
    setMounted(true);
    setIsDark(document.documentElement.classList.contains("dark"));
    const observer = new MutationObserver(() => {
      setIsDark(document.documentElement.classList.contains("dark"));
    });
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => observer.disconnect();
  }, []);
  if (!mounted) return null;
  return <Toaster theme={isDark ? "dark" : "light"} position="top-right" />;
}
