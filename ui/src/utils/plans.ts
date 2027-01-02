import { useEffect, useState } from "react";
import { loadSubscription, type PlanTier } from "@/utils/subscription";

export const PLAN_INTENT_KEY = "fitmentor.planIntent";
export const WELCOME_PAYWALL_KEY = "fitmentor.welcomePaywall";

export function validPaidTier(value: string | null | undefined): PlanTier | null {
  return value === "pro" || value === "premium" || value === "unlimited" ? value : null;
}

export function storedPlanIntent(): PlanTier | null {
  try {
    return validPaidTier(localStorage.getItem(PLAN_INTENT_KEY));
  } catch {
    return null;
  }
}

export function storePlanIntent(tier: PlanTier) {
  try {
    localStorage.setItem(PLAN_INTENT_KEY, tier);
  } catch {
    // storage unavailable — intent just won't persist
  }
}

export function clearPlanIntent() {
  try {
    localStorage.removeItem(PLAN_INTENT_KEY);
  } catch {
    // ignore
  }
}

/** Current plan tier from the local subscription cache, kept in sync. */
export function useCurrentTier(): PlanTier {
  const read = (): PlanTier => {
    const sub = loadSubscription();
    return sub && sub.tier !== "free" && new Date(sub.expiryDate) > new Date()
      ? sub.tier
      : "free";
  };
  const [tier, setTier] = useState<PlanTier>(read);
  useEffect(() => {
    const onChange = () => setTier(read());
    onChange();
    window.addEventListener("fitmentor:subscription", onChange);
    return () => window.removeEventListener("fitmentor:subscription", onChange);
  }, []);
  return tier;
}

/**
 * Single source of truth for plan display. Limits mirror the API quota
 * windows (5h / week / month) in api/src/handlers/quota.rs — paid tiers
 * raise AI limits; every plan includes the full app.
 */
export const PLANS: {
  tier: PlanTier;
  name: string;
  price: number;
  period: string;
  blurb: string;
  actions: number;
  per5h: number;
  perWeek: number;
  features: string[];
  accent?: boolean;
}[] = [
  {
    tier: "free",
    name: "Free",
    price: 0,
    period: "forever",
    blurb: "Start today. No card, no trial timer.",
    actions: 150,
    per5h: 10,
    perWeek: 50,
    features: [
      "Core workouts, meals & logging",
      "A little AI coach every month",
      "Community access",
    ],
  },
  {
    tier: "pro",
    name: "Plus",
    price: 99,
    period: "month",
    blurb: "Keep daily momentum without hitting the free wall.",
    actions: 200,
    per5h: 15,
    perWeek: 75,
    features: [
      "AI coach for daily check-ins",
      "Meal & form photo checks",
      "Regenerate your plan anytime",
      "Progress, streaks & community",
    ],
  },
  {
    tier: "premium",
    name: "Pro",
    price: 299,
    period: "month",
    blurb: "Room for serious training weeks.",
    actions: 500,
    per5h: 40,
    perWeek: 200,
    features: [
      "Everything in Plus",
      "Headroom for full training weeks",
      "Fewer pauses on heavy days",
      "Meal planning without rationing questions",
    ],
    accent: true,
  },
  {
    tier: "unlimited",
    name: "Max",
    price: 999,
    period: "month",
    blurb: "For coach-first users who ask all day.",
    actions: 2000,
    per5h: 100,
    perWeek: 500,
    features: [
      "Everything in Pro",
      "All-day coach access",
      "Heavy meal & form-check days covered",
      "No planning around limits",
    ],
  },
];
