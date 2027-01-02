import { useState } from "react";
import { Lock } from "lucide-react";
import { ExerciseFormCheck } from "./ExerciseFormCheck";
import { PrescriptionCheck } from "./PrescriptionCheck";
import { PaywallDialog, useCurrentTier } from "@/components/Paywall";
import { tierRank } from "@/utils/subscription";
import { cn } from "@/utils/cn";

export function TrainTools({ exercises }: { exercises: string[] }) {
  const [tab, setTab] = useState<"form" | "prescription">("form");
  const tier = useCurrentTier();
  const [paywallOpen, setPaywallOpen] = useState(false);
  const locked = tierRank(tier) < 2;

  return (
    <section className="mt-6 rounded-[1.75rem] border border-border bg-card p-5 sm:p-7">
      <div className="flex flex-wrap gap-2" aria-label="Injury and form tools">
        {(
          [
            ["form", "Form check"],
            ["prescription", "Prescription guidance"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
            className={cn(
              "inline-flex min-h-11 items-center gap-2 rounded-full px-5 text-sm font-semibold",
              tab === key
                ? "bg-foreground text-background"
                : "border border-border text-muted-foreground",
            )}
          >
            {locked ? <Lock className="h-3.5 w-3.5" aria-hidden /> : null}
            {label}
          </button>
        ))}
      </div>

      {locked ? (
        <div className="mt-6 rounded-3xl border border-dashed border-border bg-secondary/50 p-6 text-center sm:p-8">
          <span className="inline-flex rounded-full bg-orange/15 p-3">
            <Lock className="h-5 w-5 text-orange" aria-hidden />
          </span>
          <h3 className="mt-4 text-lg font-semibold">
            Posture &amp; form checks are a Pro feature
          </h3>
          <p className="mx-auto mt-2 max-w-sm text-sm leading-relaxed text-muted-foreground">
            Form analysis and prescription reading use heavy AI vision — they’re included from Pro
            (₹299/month) and Max. Your training and logging stay free.
          </p>
          <button
            type="button"
            onClick={() => setPaywallOpen(true)}
            className="mt-5 inline-flex min-h-12 items-center rounded-full bg-orange px-7 text-sm font-semibold text-white transition-transform hover:-translate-y-0.5"
          >
            View Pro plans
          </button>
        </div>
      ) : tab === "form" ? (
        <div className="mt-6">
          <ExerciseFormCheck exercises={exercises} />
        </div>
      ) : (
        <PrescriptionCheck />
      )}

      <PaywallDialog
        open={paywallOpen}
        preselected="premium"
        onClose={() => setPaywallOpen(false)}
      />
    </section>
  );
}
