import { Capacitor } from "@capacitor/core";
import { isTauri } from "@tauri-apps/api/core";

/**
 * True when running inside a packaged app or native browser preview.
 *
 * `VITE_FORCE_NATIVE=1` exercises the same branches in a browser, which is how
 * `npm run preview:mobile` previews the shipped bundle on a laptop.
 */
export function isNative(): boolean {
  return isTauri() || Capacitor.isNativePlatform() || import.meta.env.VITE_FORCE_NATIVE === "1";
}

export function platformName(): string {
  if (isTauri()) return /Android/i.test(navigator.userAgent) ? "android" : "desktop";
  return Capacitor.getPlatform();
}

/**
 * Opens a URL outside the app. On native this uses the system browser so
 * checkout pages, OAuth consent screens and terms links are not trapped in
 * the WebView.
 */
export async function openExternal(url: string): Promise<void> {
  if (isTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
    return;
  }
  if (Capacitor.isNativePlatform()) {
    const { Browser } = await import("@capacitor/browser");
    await Browser.open({ url });
    return;
  }
  window.location.href = url;
}
