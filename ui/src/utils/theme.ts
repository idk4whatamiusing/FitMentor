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

/** Back-compat: the currently resolved theme. */
export function loadTheme(): Theme {
  return resolveTheme();
}

export function applyTheme(mode: ThemeMode): Theme {
  const resolved = resolveTheme(mode);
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
