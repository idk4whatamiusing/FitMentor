import type { ReactNode } from "react";
import { ChevronRight } from "lucide-react";
import { getPlanName, type Subscription } from "@/utils/subscription";
import { isPlayBuild } from "@/utils/distribution";
import { SettingsSection, type SectionId } from "./shared";

export function PlanPane({
  activeSub,
  onRemove,
  onOpenPaywall,
  onManageBilling,
  onBack,
}: {
  activeSub: Subscription | null;
  onRemove: () => void;
  onOpenPaywall: () => void;
  onManageBilling?: () => void;
  onBack: () => void;
}) {
  const sectionShell = (_id: SectionId, title: string, blurb: string, children: ReactNode) => (
    <SettingsSection title={title} blurb={blurb} onBack={onBack}>
      {children}
    </SettingsSection>
  );

  const planPane = sectionShell(
    "plan",
    "Plan & billing",
    "Free is a real plan. Paid tiers unlock the full coach and deeper feedback.",
    <>
      {activeSub ? (
        <div className="rounded-[2rem] bg-ink p-6 text-cream lg:p-8">
          <p className="label-micro text-orange">Active plan</p>
          <h3 className="mt-3 text-2xl font-semibold">{getPlanName(activeSub.tier)}</h3>
          <p className="mt-1 text-sm text-cream/60">
            Renews {new Date(activeSub.expiryDate).toLocaleDateString("en-IN")}
          </p>
          <div className="mt-5 border-t border-white/10 pt-4">
            <p className="text-xs leading-relaxed text-cream/55">
              Billing is handled by Polar. Use the button below to manage your plan or cancel future
              renewals in Polar's portal. Removing below only signs this device out of the premium
              plan; it does not cancel billing.
            </p>
            {onManageBilling ? (
              <button
                type="button"
                onClick={onManageBilling}
                className="mt-3 inline-flex items-center gap-2 rounded-full bg-orange px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-white hover:opacity-90"
              >
                Manage or cancel billing
              </button>
            ) : null}
            <button
              type="button"
              onClick={onRemove}
              className="mt-3 rounded-full border border-white/20 px-4 py-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-cream/80 hover:text-cream"
            >
              Remove from this device
            </button>
          </div>
        </div>
      ) : (
        <div className="rounded-[2rem] border border-border bg-card p-6">
          <p className="text-sm font-semibold">You’re on Free</p>
          <p className="mt-1 max-w-md text-sm text-muted-foreground">
            {isPlayBuild
              ? "Paid plans arrive on Google Play soon. Training, logging and your daily coach stay free."
              : "Upgrade for higher AI coach limits. Cancel anytime via Polar."}
          </p>
          {!isPlayBuild ? (
            <button
              type="button"
              onClick={onOpenPaywall}
              className="mt-5 inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-2.5 text-xs font-semibold text-background transition-transform hover:-translate-y-0.5"
            >
              View plans
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      )}
    </>,
  );

  return planPane;
}
