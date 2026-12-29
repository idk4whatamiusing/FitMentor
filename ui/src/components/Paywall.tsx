import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Check, ChevronDown, Loader, ShieldCheck } from "lucide-react";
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
import { openExternal } from "@/utils/platform";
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
    features: ["150 AI actions/month", "10 per 5 hrs · 50/week"],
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
    features: ["200 AI actions/month", "15 per 5 hrs · 75/week"],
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
    features: ["500 AI actions/month", "40 per 5 hrs · 200/week"],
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
    features: ["2,000 AI actions/month (fair use)", "100 per 5 hrs · 500/week"],
  },
];

const FREE_ACTIONS = 150;

function perDayLabel(price: number): string {
  return `~₹${Math.round(price / 30)}/day`;
}

function perActionLabel(price: number, actions: number): string {
  return `₹${(price / actions).toFixed(2)} per AI action`;
}

function multiplierLabel(actions: number): string {
  const mult = actions / FREE_ACTIONS;
  return `${Number.isInteger(mult) ? mult : mult.toFixed(1)}× Free`;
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

const FAQS: { q: string; a: string }[] = [
  {
    q: "What happens when I reach my limit?",
    a: "The AI coach pauses until your window resets (5 hours, weekly, then monthly). Logging, plans, and community keep working — you never lose your data.",
  },
  {
    q: "Can I cancel anytime?",
    a: "Yes — cancel from the link in your Polar receipt email. You keep your paid limits until the end of the current period, then drop back to Free. No calls, no retention scripts.",
  },
  {
    q: "Is Free really free?",
    a: "Yes. No card, no trial countdown — 150 AI actions every month, forever.",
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
  const [checkoutTier, setCheckoutTier] = useState<PlanTier | null>(null);
  const [starting, setStarting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [openingPolar, setOpeningPolar] = useState(false);

  // Refresh the active tier from the server whenever the popup opens.
  useEffect(() => {
    if (!open) return;
    setCheckoutTier(null);
    setStarting(false);
    setCheckoutError(null);
    setOpeningPolar(false);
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
    setCheckoutTier(null);
    setStarting(false);
    setCheckoutError(null);
    setOpeningPolar(false);
    onClose();
  };

  const startCheckout = async (tier: PlanTier) => {
    setStarting(true);
    setCheckoutError(null);
    setOpeningPolar(false);
    try {
      const data: any = await checkout({ data: { tier } });
      if (data?.checkout_url) {
        setOpeningPolar(true);
        void openExternal(data.checkout_url);
      } else {
        setCheckoutError(
          friendlyCheckoutError(String(data?.error || "payment_service_error")),
        );
      }
    } catch {
      setCheckoutError("Payments are unavailable right now. Please try again in a moment.");
    }
    setStarting(false);
  };

  const selectedPlan = PLANS.find((p) => p.tier === selected) ?? PLANS[2];
  const checkoutPlan = PLANS.find((p) => p.tier === checkoutTier);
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
    setCheckoutTier(selectedPlan.tier);
    void startCheckout(selectedPlan.tier);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="flex max-h-[92vh] w-[calc(100vw-2rem)] max-w-4xl flex-col overflow-hidden rounded-[2rem] p-0">
        <div className="flex-1 overflow-y-auto p-6 sm:p-8">
          <SectionLabel>Plans</SectionLabel>
          <DialogTitle className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
            {source === "welcome"
              ? "Your plan is ready — pick how you train."
              : "Start free. Upgrade when it sticks."}
          </DialogTitle>
          <DialogDescription className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
            {source === "welcome"
              ? "Change or cancel anytime. Free stays free forever — upgrade whenever you're ready."
              : "Every plan includes workouts, meal plans, logging, and community. Paid plans raise your AI coach limits — windows reset every 5 hours, weekly, and monthly."}
          </DialogDescription>

          {checkoutTier && checkoutPlan ? (
            <div className="mt-8">
              <button
                type="button"
                onClick={() => {
                  setCheckoutTier(null);
                  setCheckoutError(null);
                  setOpeningPolar(false);
                }}
                className="text-xs font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                ← All plans
              </button>
              <div className="mt-4 rounded-[1.75rem] border border-border bg-card p-6 text-center">
                <p className="font-wordmark text-[11px] uppercase tracking-[0.14em]">
                  {checkoutPlan.name} · ₹{checkoutPlan.price}/{checkoutPlan.period}
                </p>
                {starting ? (
                  <div className="flex flex-col items-center gap-4 py-8">
                    <Loader className="h-8 w-8 animate-spin text-orange" />
                    <p className="text-sm text-muted-foreground">
                      Taking you to Polar checkout…
                    </p>
                  </div>
                ) : openingPolar ? (
                  <p className="py-8 text-sm leading-relaxed text-muted-foreground">
                    Opening Polar checkout in a new tab. If nothing happens, check your pop-up
                    blocker — after payment you’ll land back in Settings with your plan active.
                  </p>
                ) : checkoutError ? (
                  <div className="py-4">
                    <p className="text-sm text-destructive">{checkoutError}</p>
                    <button
                      type="button"
                      onClick={() => void startCheckout(checkoutTier)}
                      className="mt-4 rounded-full bg-foreground px-5 py-2 text-xs font-semibold text-background"
                    >
                      Try again
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <>
              <div className="mt-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {PLANS.filter((p) => p.tier !== "free").map((plan) => {
                  const isSelected = selected === plan.tier;
                  const isCurrentPlan = currentTier === plan.tier;
                  return (
                    <button
                      key={plan.tier}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => setSelected(plan.tier)}
                      className={cn(
                        "relative flex flex-col rounded-[1.5rem] border p-5 text-left transition-all",
                        plan.accent
                          ? "border-ink bg-ink text-cream dark:border-cream/20"
                          : "border-border bg-card",
                        isSelected && "ring-2 ring-orange ring-offset-2 ring-offset-background",
                      )}
                    >
                      {plan.accent ? (
                        <span className="absolute -top-3 left-5 rounded-full bg-orange px-3 py-1 text-[9px] font-bold uppercase tracking-[0.18em] text-ink">
                          Most popular
                        </span>
                      ) : null}
                      <span className="flex items-center justify-between">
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
                      <span className="mt-4 text-3xl font-medium tabular-nums">
                        ₹{plan.price}
                        <span
                          className={cn(
                            "ml-1 text-xs font-normal",
                            plan.accent ? "text-cream/50" : "text-muted-foreground",
                          )}
                        >
                          /month
                        </span>
                      </span>
                      <span
                        className={cn(
                          "mt-1 text-[11px] font-medium tabular-nums",
                          plan.accent ? "text-orange" : "text-orange",
                        )}
                      >
                        {perDayLabel(plan.price)} · {perActionLabel(plan.price, plan.actions)} ·{" "}
                        {multiplierLabel(plan.actions)}
                      </span>
                      <span
                        className={cn(
                          "mt-2 text-xs leading-relaxed",
                          plan.accent ? "text-cream/60" : "text-muted-foreground",
                        )}
                      >
                        {plan.blurb}
                      </span>
                      <span className="mt-4 flex-1 space-y-2">
                        {plan.features.map((feature) => (
                          <span key={feature} className="flex items-start gap-2 text-xs">
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orange" />
                            {feature}
                          </span>
                        ))}
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => setSelected("free")}
                aria-pressed={selected === "free"}
                className={cn(
                  "mt-3 flex w-full items-center justify-between rounded-2xl border px-5 py-3.5 text-left transition-all",
                  selected === "free"
                    ? "border-border bg-card ring-2 ring-orange ring-offset-2 ring-offset-background"
                    : "border-border bg-card hover:border-foreground/30",
                )}
              >
                <span>
                  <span className="font-wordmark text-xs uppercase tracking-[0.16em]">Free</span>
                  <span className="ml-3 text-xs text-muted-foreground">
                    ₹0 forever · 150 AI actions/month · no card
                  </span>
                </span>
                {currentTier === "free" ? (
                  <span className="rounded-full bg-orange px-2 py-0.5 text-[9px] font-bold uppercase tracking-[0.12em] text-ink">
                    Current
                  </span>
                ) : (
                  <span
                    aria-hidden
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border border-current",
                      selected === "free" ? "bg-orange text-ink" : "opacity-40",
                    )}
                  >
                    {selected === "free" ? <Check className="h-3 w-3" /> : null}
                  </span>
                )}
              </button>

              <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
                Every paid plan includes AI coach chat · meal &amp; form photo checks · workout +
                meal plans · progress &amp; streaks · community — one shared AI pool.
              </p>

              <div className="mt-4 space-y-1">
                {FAQS.map((faq) => (
                  <details key={faq.q} className="group rounded-2xl border border-border bg-card">
                    <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 text-sm font-medium marker:hidden [&::-webkit-details-marker]:hidden">
                      {faq.q}
                      <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
                    </summary>
                    <p className="px-4 pb-4 text-sm leading-relaxed text-muted-foreground">
                      {faq.a}
                    </p>
                  </details>
                ))}
              </div>

              <p className="mt-5 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center text-[11px] text-muted-foreground">
                <ShieldCheck className="h-3.5 w-3.5 text-orange" />
                Secure checkout by Polar · Cancel anytime · Built in India
              </p>
            </>
          )}
        </div>

        {!checkoutTier ? (
          <div className="border-t border-border bg-background p-4 sm:px-8 sm:py-5">
            <button
              type="button"
              disabled={isCurrent || playLocked || starting}
              onClick={chooseSelected}
              className={cn(
                "flex min-h-14 w-full items-center justify-center rounded-full bg-orange px-6 text-base font-semibold text-ink transition-transform",
                isCurrent || playLocked
                  ? "cursor-default opacity-40"
                  : "hover:-translate-y-0.5",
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
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
