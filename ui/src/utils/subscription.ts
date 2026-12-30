const KEY = "fitmentor.subscription.v1";

export type { PlanTier, Subscription } from "@fitmentor/shared";
import type { PlanTier, Subscription } from "@fitmentor/shared";

export function loadSubscription(): Subscription | null {
  if (typeof window === "undefined") return null;
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}

export function saveSubscription(sub: Subscription) {
  localStorage.setItem(KEY, JSON.stringify(sub));
  window.dispatchEvent(new Event("fitmentor:subscription"));
}

export function clearSubscription() {
  localStorage.removeItem(KEY);
  window.dispatchEvent(new Event("fitmentor:subscription"));
}

export function isPremium(): boolean {
  const sub = loadSubscription();
  if (!sub || sub.tier === "free") return false;
  return new Date(sub.expiryDate) > new Date();
}

/** free(0) < pro/Plus(1) < premium/Pro(2) < unlimited/Max(3) — mirrors the API gate. */
export function tierRank(tier: PlanTier | string | undefined | null): number {
  return tier === "unlimited" ? 3 : tier === "premium" ? 2 : tier === "pro" ? 1 : 0;
}

export function getPlanName(tier: PlanTier): string {
  return tier === "pro"
    ? "Plus"
    : tier === "premium"
      ? "Pro"
      : tier === "unlimited"
        ? "Max"
        : "Free";
}
