import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Check, Loader } from "lucide-react";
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
  features: string[];
  accent?: boolean;
}[] = [
  {
    tier: "free",
    name: "Free",
    price: 0,
    period: "forever",
    blurb: "Start today. No card, no trial timer.",
    features: ["150 AI actions/month", "10 per 5 hrs · 50/week"],
  },
  {
    tier: "pro",
    name: "Basic",
    price: 99,
    period: "month",
    blurb: "For regulars who live in the coach.",
    features: ["200 AI actions/month", "15 per 5 hrs · 75/week"],
  },
  {
    tier: "premium",
    name: "Elite",
    price: 299,
    period: "month",
    blurb: "Everything, plus headroom to burn.",
    features: ["500 AI actions/month", "40 per 5 hrs · 200/week"],
    accent: true,
  },
  {
    tier: "unlimited",
    name: "Unlimited",
    price: 999,
    period: "month",
    blurb: "For power users who live in the coach.",
    features: ["2,000 AI actions/month (fair use)", "100 per 5 hrs · 500/week"],
  },
];

function friendlyCheckoutError(message: string): string {
  if (message.includes("not configured")) {
    return "Paid plans are being set up — please try again soon.";
  }
  if (message === "payment_service_error" || message === "Invalid tier") {
    return "Payments are unavailable right now. Please try again in a moment.";
  }
  return message;
}

export function PaywallDialog({
  open,
  onClose,
  preselected,
}: {
  open: boolean;
  onClose: () => void;
  preselected?: PlanTier | null;
}) {
  const authUser = useAuth();
  const getSub = useServerFn(fetchSubscription);
  const checkout = useServerFn(proxyCheckout);
  const [currentTier, setCurrentTier] = useState<PlanTier>("free");
  const [selected, setSelected] = useState<PlanTier | null>(null);
  const [starting, setStarting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [openingPolar, setOpeningPolar] = useState(false);

  // Refresh the active tier from the server whenever the popup opens.
  useEffect(() => {
    if (!open) return;
    setSelected(preselected ?? null);
    setStarting(false);
    setCheckoutError(null);
    setOpeningPolar(false);
    const local = loadSubscription();
    if (local && local.tier !== "free" && new Date(local.expiryDate) > new Date()) {
      setCurrentTier(local.tier);
    } else {
      setCurrentTier("free");
    }
    getSub()
      .then((json: any) => {
        const srv = json?.data?.subscription;
        if (srv?.tier && srv.tier !== "free") {
          const now = new Date();
          saveSubscription({
            tier: srv.tier as PlanTier,
            startDate: now.toISOString(),
            expiryDate: srv.currentPeriodEnd || now.toISOString(),
            paymentMethod: "polar",
          });
          setCurrentTier(srv.tier as PlanTier);
        }
      })
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, preselected]);

  const close = () => {
    setSelected(null);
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
        setCheckoutError(friendlyCheckoutError(String(data?.error || "payment_service_error")));
      }
    } catch {
      setCheckoutError("Payments are unavailable right now. Please try again in a moment.");
    }
    setStarting(false);
  };

  const choose = (tier: PlanTier) => {
    if (tier === "free") {
      close();
      window.location.href = authUser ? "/home" : "/signup";
      return;
    }
    if (!authUser) {
      storePlanIntent(tier);
      window.location.href = `/signup?plan=${tier}`;
      return;
    }
    setSelected(tier);
    void startCheckout(tier);
  };

  const selectedPlan = PLANS.find((p) => p.tier === selected);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      <DialogContent className="max-h-[92vh] w-[calc(100vw-2rem)] max-w-4xl overflow-y-auto rounded-[2rem] p-0">
        <div className="p-6 sm:p-8" key={open ? "open" : "closed"}>
          <SectionLabel>Plans</SectionLabel>
          <DialogTitle className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
            Start free. Upgrade when it sticks.
          </DialogTitle>
          <DialogDescription className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
            Every plan includes workouts, meal plans, logging, and community. Paid plans raise your
            AI coach limits — windows reset every 5 hours, weekly, and monthly.
          </DialogDescription>

          {selected && selectedPlan ? (
            <div className="mt-8">
              <button
                type="button"
                onClick={() => {
                  setSelected(null);
                  setCheckoutError(null);
                  setOpeningPolar(false);
                }}
                className="text-xs font-semibold text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                ← All plans
              </button>
              <div className="mt-4 rounded-[1.75rem] border border-border bg-card p-6 text-center">
                <p className="font-wordmark text-[11px] uppercase tracking-[0.14em]">
                  {selectedPlan.name} · ₹{selectedPlan.price}/{selectedPlan.period}
                </p>
                {starting ? (
                  <div className="flex flex-col items-center gap-4 py-8">
                    <Loader className="h-8 w-8 animate-spin text-orange" />
                    <p className="text-sm text-muted-foreground">Taking you to Polar checkout…</p>
                  </div>
                ) : openingPolar ? (
                  <p className="py-8 text-sm leading-relaxed text-muted-foreground">
                    Opening Polar checkout in a new tab. If nothing happens, check your pop-up
                    blocker — after payment you’ll land back here with your plan active.
                  </p>
                ) : checkoutError ? (
                  <div className="py-4">
                    <p className="text-sm text-destructive">{checkoutError}</p>
                    <button
                      type="button"
                      onClick={() => void startCheckout(selected)}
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
                {PLANS.map((plan) => {
                  const isCurrent = currentTier === plan.tier;
                  const playLocked = isPlayBuild && plan.tier !== "free";
                  return (
                    <div
                      key={plan.tier}
                      className={cn(
                        "relative flex flex-col rounded-[1.5rem] border p-5",
                        plan.accent
                          ? "border-ink bg-ink text-cream dark:border-cream/20"
                          : "border-border bg-card",
                        preselected === plan.tier &&
                          "ring-2 ring-orange ring-offset-2 ring-offset-background",
                      )}
                    >
                      {plan.accent ? (
                        <span className="absolute -top-3 left-5 rounded-full bg-orange px-3 py-1 text-[9px] font-bold uppercase tracking-[0.18em] text-ink">
                          Most popular
                        </span>
                      ) : null}
                      <h3 className="font-wordmark text-xs uppercase tracking-[0.16em]">
                        {plan.name}
                      </h3>
                      <p className="mt-4 text-3xl font-medium tabular-nums">
                        ₹{plan.price}
                        <span
                          className={cn(
                            "ml-1 text-xs font-normal",
                            plan.accent ? "text-cream/50" : "text-muted-foreground",
                          )}
                        >
                          /{plan.period}
                        </span>
                      </p>
                      <p
                        className={cn(
                          "mt-2 text-xs leading-relaxed",
                          plan.accent ? "text-cream/60" : "text-muted-foreground",
                        )}
                      >
                        {plan.blurb}
                      </p>
                      <ul className="mt-4 flex-1 space-y-2">
                        {plan.features.map((feature) => (
                          <li key={feature} className="flex items-start gap-2 text-xs">
                            <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orange" />
                            {feature}
                          </li>
                        ))}
                      </ul>
                      <button
                        type="button"
                        disabled={isCurrent || playLocked}
                        onClick={() => choose(plan.tier)}
                        className={cn(
                          "mt-5 w-full rounded-full py-2.5 text-xs font-semibold transition-transform",
                          isCurrent
                            ? "cursor-default border border-current opacity-50"
                            : playLocked
                              ? "cursor-default border border-border text-muted-foreground"
                              : plan.accent
                                ? "bg-cream text-ink hover:-translate-y-0.5"
                                : "border border-border bg-background hover:-translate-y-0.5",
                        )}
                      >
                        {isCurrent
                          ? `Current plan · ${getPlanName(plan.tier)}`
                          : playLocked
                            ? "Coming to Google Play"
                            : plan.tier === "free"
                              ? authUser
                                ? "Go to app"
                                : "Start free"
                              : authUser
                                ? `Choose ${plan.name}`
                                : `Sign up · ${plan.name}`}
                      </button>
                    </div>
                  );
                })}
              </div>
              <p className="mt-6 text-center text-[11px] leading-relaxed text-muted-foreground">
                Payments by Polar · Cancel anytime via the link in your Polar receipt email ·
                Fair-use caps keep the coach fast for everyone
              </p>
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
