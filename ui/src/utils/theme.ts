const KEY = "fitmentor.theme.v1";

export type { Theme } from "@fitmentor/shared";
import type { Theme } from "@fitmentor/shared";

/** What the user picked: an explicit theme, or follow the OS appearance. */
export type ThemeMode = Theme | "system";

export function loadThemeMode(): ThemeMode {
  if (typeof window === "undefined") return "system";
  const stored = localStorage.getItem(KEY);
  if (stored === "light" || stored === "dark" || stored === "system") return stored;
  return "system";
}

/** Resolve a mode to the concrete light/dark theme to render. */
export function resolveTheme(mode: ThemeMode = loadThemeMode()): Theme {
  if (mode !== "system") return mode;
  if (typeof window === "undefined") return "dark";
  return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

/**
 * The marketing landing page is always light, whatever the saved/OS theme.
 * Web only: in the native shell "/" redirects to sign-in before render, and
 * forcing light there would strand the app in light mode after redirect.
 */
function isForcedLightLanding(): boolean {
  if (typeof window === "undefined") return false;
  // Inline native check (no platform import: node tests load this module
  // directly and cannot resolve Capacitor or extensionless imports).
  const cap = (globalThis as { Capacitor?: { isNativePlatform?: () => boolean } })
    .Capacitor;
  const native =
    cap?.isNativePlatform?.() ||
    (import.meta as { env?: Record<string, string> }).env?.VITE_FORCE_NATIVE ===
      "1";
  return !native && window.location?.pathname === "/";
}

/** Re-apply the user's saved/system theme, bypassing the landing guard.
 *  Called when leaving the landing page so the app gets its real theme back. */
export function restoreSavedTheme(): Theme {
  const resolved = resolveTheme(loadThemeMode());
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", resolved === "dark");
    window.dispatchEvent(
      new CustomEvent("fitmentor:theme", {
        detail: { mode: loadThemeMode(), resolved },
      }),
    );
  }
  return resolved;
}

/** Back-compat: the currently resolved theme. */
export function loadTheme(): Theme {
  return resolveTheme();
}

export function applyTheme(mode: ThemeMode): Theme {
  const resolved = isForcedLightLanding() ? "light" : resolveTheme(mode);
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", resolved === "dark");
    window.dispatchEvent(
      new CustomEvent("fitmentor:theme", { detail: { mode, resolved } }),
    );
  }
  return resolved;
}

let systemListening = false;

function onSystemThemeChange() {
  if (loadThemeMode() === "system") {
    applyTheme("system");
  }
}

/** Subscribe (once) to OS appearance changes so System mode flips live. */
export function ensureSystemThemeListener() {
  if (typeof window === "undefined" || systemListening) return;
  systemListening = true;
  const query = window.matchMedia("(prefers-color-scheme: dark)");
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", onSystemThemeChange);
  } else if (typeof query.addListener === "function") {
    query.addListener(onSystemThemeChange);
  }
}

export function saveThemeMode(mode: ThemeMode): Theme {
  if (typeof window !== "undefined") {
    localStorage.setItem(KEY, mode);
  }
  ensureSystemThemeListener();
  return applyTheme(mode);
}

/** Back-compat: pick an explicit theme (exits System mode). */
export function saveTheme(t: Theme) {
  saveThemeMode(t);
}
