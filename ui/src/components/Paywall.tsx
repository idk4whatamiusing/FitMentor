import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Check, ChevronDown, Loader, Quote, ShieldCheck } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { SectionLabel } from "@/components/editorial";
import { cn } from "@/utils/cn";
import { useAuth } from "@/utils/oauth";
import {
  getPlanName,
  loadSubscription,
  saveSubscription,
  type PlanTier,
} from "@/utils/subscription";
import { fetchSubscription } from "@/services/sync";
import { proxyCheckout } from "@/services/api-proxy";
import { isNative, openExternal } from "@/utils/platform";
import { isPlayBuild } from "@/utils/distribution";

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

const FREE_ACTIONS = 150;

const MAX_PRICE = 999;

function savePercentLabel(price: number): string {
  return `Save ${Math.round((1 - price / MAX_PRICE) * 100)}% vs Max`;
}

function multiplierLabel(actions: number): string {
  const mult = actions / FREE_ACTIONS;
  return `${Number.isInteger(mult) ? mult : mult.toFixed(1)}×`;
}

function friendlyCheckoutError(message: string): string {
  if (message.includes("not configured")) {
    return "Paid plans are being set up — please try again soon.";
  }
  if (message === "payment_service_error" || message === "Invalid tier") {
    return "Payments are unavailable right now. Please try again in a moment.";
  }
  return message;
}

const INCLUDED = [
  "AI coach chat",
  "Meal photo checks",
  "Regenerate plans anytime",
  "Progress & streaks",
  "Community",
  "One shared AI pool",
];

/** Real member words from the live community — never invented testimonials. */
const TESTIMONIALS: { quote: string; name: string; role: string; initials: string }[] = [
  {
    quote: "Extremely good monitoring app for everyone… use this to stay fit always.",
    name: "Sudip K. Mukhopadhy",
    role: "Community member · posted in the FitMentor community",
    initials: "S",
  },
];

const FAQS: { q: string; a: string }[] = [
  {
    q: "What happens when I reach my limit?",
    a: "The AI coach pauses until your usage refreshes. Logging, plans, and community keep working — you never lose your data.",
  },
  {
    q: "Can I cancel anytime?",
    a: "Yes — cancel from the link in your Polar receipt email. You keep your paid limits until the end of the current period, then drop back to Free. No calls, no retention scripts.",
  },
  {
    q: "Is Free really free?",
    a: "Yes. No card, no trial countdown — a monthly AI allowance, forever.",
  },
  {
    q: "What counts as an AI action?",
    a: "Coach questions, photo checks, and plan regeneration all draw from one shared pool. Logging meals and workouts, streaks, and community never use actions.",
  },
  {
    q: "Can I switch or cancel my plan?",
    a: "Upgrade anytime from Settings. To downgrade or cancel, use the link in your Polar receipt email — you keep paid access until the period ends, then drop back to Free.",
  },
  {
    q: "Do unused actions roll over?",
    a: "No — usage refreshes on the 5-hour, weekly, and monthly windows. Fair-use limits keep the coach fast for everyone.",
  },
];

export function PaywallDialog({
  open,
  onClose,
  preselected,
  source = "default",
}: {
  open: boolean;
  onClose: () => void;
  preselected?: PlanTier | null;
  source?: "default" | "welcome";
}) {
  const authUser = useAuth();
  const getSub = useServerFn(fetchSubscription);
  const checkout = useServerFn(proxyCheckout);
  const [currentTier, setCurrentTier] = useState<PlanTier>("free");
  const [currentExpiry, setCurrentExpiry] = useState<string | null>(null);
  const [selected, setSelected] = useState<PlanTier>("premium");
  const [starting, setStarting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);

  // Refresh the active tier from the server whenever the popup opens.
  useEffect(() => {
    if (!open) return;
    setStarting(false);
    setCheckoutError(null);
    const local = loadSubscription();
    const localTier =
      local && local.tier !== "free" && new Date(local.expiryDate) > new Date()
        ? local.tier
        : "free";
    setCurrentTier(localTier);
    setCurrentExpiry(local && localTier !== "free" ? local.expiryDate : null);
    setSelected(preselected ?? (localTier !== "free" ? localTier : "premium"));
    getSub()
      .then((json: any) => {
        const srv = json?.data?.subscription;
        if (srv?.tier && srv.tier !== "free") {
          const now = new Date();
          const expiry = srv.currentPeriodEnd || now.toISOString();
          saveSubscription({
            tier: srv.tier as PlanTier,
            startDate: now.toISOString(),
            expiryDate: expiry,
            paymentMethod: "polar",
          });
          setCurrentTier(srv.tier as PlanTier);
          setCurrentExpiry(expiry);
          if (!preselected) setSelected(srv.tier as PlanTier);
        }
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselected]);

  const close = () => {
    setStarting(false);
    setCheckoutError(null);
    onClose();
  };

  const startCheckout = async (tier: PlanTier) => {
    setStarting(true);
    setCheckoutError(null);
    try {
      const data: any = await checkout({
        data: { tier, returnTo: window.location.pathname },
      });
      if (data?.checkout_url) {
        // Straight to Polar checkout in this tab (web). Native keeps the
        // system-browser flow. Polar returns to this same page afterwards.
        if (isNative()) {
          void openExternal(data.checkout_url);
          close();
        } else {
          window.location.href = data.checkout_url;
        }
        return;
      } else {
        setCheckoutError(friendlyCheckoutError(String(data?.error || "payment_service_error")));
      }
    } catch {
      setCheckoutError("Payments are unavailable right now. Please try again in a moment.");
    }
    setStarting(false);
  };

  const selectedPlan = PLANS.find((p) => p.tier === selected) ?? PLANS[2];
  const isCurrent = currentTier === selectedPlan.tier;
  const playLocked = isPlayBuild && selectedPlan.tier !== "free";

  const ctaLabel = isCurrent
    ? `Current plan · ${selectedPlan.name}`
    : playLocked
      ? "Coming to Google Play"
      : selectedPlan.tier === "free"
        ? authUser
          ? "Go to app"
          : "Start free"
        : `Continue with ${selectedPlan.name} · ₹${selectedPlan.price}/month`;

  const chooseSelected = () => {
    if (isCurrent || playLocked) return;
    if (selectedPlan.tier === "free") {
      close();
      window.location.href = authUser ? "/home" : "/signup";
      return;
    }
    if (!authUser) {
      storePlanIntent(selectedPlan.tier);
      window.location.href = `/signup?plan=${selectedPlan.tier}`;
      return;
    }
    void startCheckout(selectedPlan.tier);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="flex max-h-[92vh] w-[calc(100vw-2rem)] max-w-5xl flex-col overflow-hidden rounded-[2rem] p-0">
        <div className="flex-1 overflow-y-auto">
          {/* ── Header ─────────────────────────────────────────────── */}
          <div className="px-6 pt-7 sm:px-10 sm:pt-9">
            <SectionLabel>Plans</SectionLabel>
            <DialogTitle className="mt-4 text-[28px] font-semibold leading-[1.1] tracking-tight sm:text-3xl">
              {source === "welcome"
                ? "Your plan is ready — pick how you train."
                : "Start free. Upgrade when it sticks."}
            </DialogTitle>
            <DialogDescription className="mt-3 max-w-xl text-sm leading-relaxed text-muted-foreground">
              {source === "welcome"
                ? "Change or cancel anytime. Free stays free forever — upgrade whenever you're ready."
                : "Every plan includes workouts, meal plans, logging, and community. Paid plans raise your AI coach limits."}
            </DialogDescription>
            <p className="mt-4 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
              <ShieldCheck className="h-4 w-4 text-orange" />
              Secure checkout by Polar · Cancel anytime · Built in India
            </p>
          </div>

          <div className="px-6 pb-8 sm:px-10">
              {/* ── Plans ──────────────────────────────────────────── */}
              <div className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {PLANS.map((plan) => {
                  const isSelected = selected === plan.tier;
                  const isCurrentPlan = currentTier === plan.tier;
                  return (
                    <button
                      key={plan.tier}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelected(plan.tier)}
                      className={cn(
                        "relative flex flex-col rounded-[1.5rem] border p-6 text-left transition-all",
                        plan.accent
                          ? "border-ink bg-ink text-cream dark:border-cream/20"
                          : "border-border bg-card",
                        isSelected && "ring-2 ring-orange ring-offset-2 ring-offset-background",
                      )}
                    >
                      {plan.accent ? (
                        <span className="absolute -top-3 left-6 rounded-full bg-orange px-3 py-1 text-[9px] font-bold uppercase tracking-[0.18em] text-ink">
                          Most popular
                        </span>
                      ) : null}
                      <span className="flex h-6 items-center justify-between">
                        <span className="font-wordmark text-xs uppercase tracking-[0.16em]">
                          {plan.name}
                        </span>
                        {isCurrentPlan ? (
                          <span className="rounded-full bg-orange px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-ink">
                            Current
                          </span>
                        ) : (
                          <span
                            aria-hidden
                            className={cn(
                              "flex h-4 w-4 items-center justify-center rounded-full border",
                              isSelected
                                ? "border-orange bg-orange"
                                : "border-current opacity-40",
                            )}
                          >
                            {isSelected ? <Check className="h-3 w-3 text-ink" /> : null}
                          </span>
                        )}
                      </span>
                      <span className="mt-5 text-[32px] font-medium leading-none tracking-tight tabular-nums">
                        ₹{plan.price}
                        <span
                          className={cn(
                            "ml-1 text-xs font-normal",
                            plan.accent ? "text-cream/50" : "text-muted-foreground",
                          )}
                        >
                          /{plan.period}
                        </span>
                      </span>
                      <span className="mt-2.5 min-h-[28px] text-[11px] font-medium tabular-nums text-orange">
                        {plan.tier === "free"
                          ? "Forever free · no card needed"
                          : `${multiplierLabel(plan.actions)} AI usage vs Free · ${plan.tier === "unlimited" ? "Full power" : savePercentLabel(plan.price)}`}
                      </span>
                      <span
                        className={cn(
                          "mt-4 min-h-[60px] text-[13px] leading-relaxed",
                          plan.accent ? "text-cream/70" : "text-muted-foreground",
                        )}
                      >
                        {plan.blurb}
                      </span>
                      <span className="mt-5 flex-1 space-y-2.5">
                        {plan.features.map((feature) => (
                          <span key={feature} className="flex items-start gap-2 text-[13px]">
                            <Check className="mt-0.5 h-4 w-4 shrink-0 text-orange" />
                            {feature}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* ── What's included ─────────────────────────────────── */}
              <div className="mt-10 border-t border-border pt-8">
                <SectionLabel>What's included</SectionLabel>
                <div className="mt-5 rounded-3xl bg-secondary/60 p-6">
                  <p className="text-sm leading-relaxed text-foreground">
                    In every paid plan, from one shared AI pool:
                  </p>
                  <ul className="mt-5 grid gap-x-6 gap-y-3 sm:grid-cols-2">
                    {INCLUDED.map((item) => (
                      <li key={item} className="flex items-start gap-2.5 text-sm">
                        <Check className="mt-0.5 h-4 w-4 shrink-0 text-orange" />
                        {item}
                      </li>
                    ))}
                  </ul>
                </div>
              </div>

              {/* ── Members ─────────────────────────────────────────── */}
              <div className="mt-10 border-t border-border pt-8">
                <SectionLabel>Members</SectionLabel>
                <div className="mt-5 grid gap-4">
                  {TESTIMONIALS.map((t) => (
                    <figure
                      key={t.name}
                      className="rounded-3xl border border-border bg-card p-6 sm:p-7"
                    >
                      <span className="inline-flex rounded-full bg-orange/15 p-2.5">
                        <Quote className="h-5 w-5 text-orange" aria-hidden />
                      </span>
                      <blockquote className="mt-5 text-lg leading-relaxed text-foreground sm:text-xl">
                        “{t.quote}”
                      </blockquote>
                      <figcaption className="mt-5 flex items-center gap-3">
                        <span
                          aria-hidden
                          className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-sm font-semibold text-ink"
                        >
                          {t.initials}
                        </span>
                        <span>
                          <span className="block text-sm font-semibold">{t.name}</span>
                          <span className="block text-xs text-muted-foreground">{t.role}</span>
                        </span>
                      </figcaption>
                    </figure>
                  ))}
                </div>
              </div>

              {/* ── Questions ───────────────────────────────────────── */}
              <div className="mt-10 border-t border-border pt-8">
                <SectionLabel>Questions</SectionLabel>
                <div className="mt-5 divide-y divide-border rounded-3xl border border-border bg-card">
                  {FAQS.map((faq) => (
                    <details key={faq.q} className="group">
                      <summary className="flex cursor-pointer list-none items-center justify-between px-6 py-4 text-sm font-medium marker:hidden [&::-webkit-details-marker]:hidden">
                        {faq.q}
                        <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                      </summary>
                      <p className="px-6 pb-5 text-sm leading-relaxed text-muted-foreground">
                        {faq.a}
                      </p>
                    </details>
                  ))}
                </div>
              </div>
            </div>
        </div>

        
          <div className="border-t border-border bg-background px-6 py-4 sm:px-10 sm:py-5">
            {checkoutError ? (
              <p role="alert" className="pb-3 text-center text-sm text-destructive">
                {checkoutError}
              </p>
            ) : null}
            <button
              type="button"
              disabled={isCurrent || playLocked || starting}
              onClick={chooseSelected}
              className={cn(
                "flex min-h-14 w-full items-center justify-center rounded-full bg-orange px-6 text-base font-semibold text-ink transition-transform",
                isCurrent || playLocked ? "cursor-default opacity-40" : "hover:-translate-y-0.5",
              )}
            >
              {starting ? (
                <span className="flex items-center gap-2">
                  <Loader className="h-5 w-5 animate-spin" /> One moment…
                </span>
              ) : (
                ctaLabel
              )}
            </button>
            <p className="mt-2.5 text-center text-[11px] text-muted-foreground">
              {isCurrent && currentExpiry
                ? `Renews ${new Date(currentExpiry).toLocaleDateString("en-IN")} · Cancel anytime via Polar`
                : isCurrent
                  ? "Cancel anytime via Polar"
                  : playLocked
                    ? "Paid plans arrive on Google Play soon — training, logging and your daily coach stay free."
                    : selectedPlan.tier === "free"
                      ? "No card needed · Upgrade anytime"
                      : "Billed today by Polar · Renews monthly · Cancel anytime"}
            </p>
          </div>
      </DialogContent>
    </Dialog>
  );
}
