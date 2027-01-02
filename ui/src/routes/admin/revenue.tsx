import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { AdminDataContext } from "@/components/admin-context";
import { getPlanName, type PlanTier } from "@/utils/subscription";
export const Route = createFileRoute("/admin/revenue")({
  head: () => ({ meta: [{ title: "Revenue — Admin" }] }),
  component: RevenuePage,
});

function RevenuePage() {
  const ctx = useContext(AdminDataContext);
  const { overview } = ctx;
  const prices: Record<string, number> = { pro: 99, premium: 299, unlimited: 999 };
  const planRows = (["pro", "premium", "unlimited"] as const).map((tier) => ({
    tier,
    count: overview.planCounts[tier] ?? 0,
    mrr: (overview.planCounts[tier] ?? 0) * prices[tier],
  }));
  const maxMrr = Math.max(1, ...planRows.map((r) => r.mrr));
  const arpu =
    overview.totalUsers > 0 ? Math.round((overview.mrr / overview.totalUsers) * 100) / 100 : 0;
  const card = (label: string, value: string, sub: string) => (
    <div className="rounded-[2rem] border border-border bg-card p-5">
      <p className="label-micro text-muted-foreground">{label}</p>
      <p className="mt-2 text-3xl font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{sub}</p>
    </div>
  );
  return (
    <>
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {card(
          "Monthly recurring revenue",
          "₹" + overview.mrr.toLocaleString("en-IN"),
          "From active paid plans",
        )}
        {card("Revenue per user", "₹" + arpu, "MRR across all real users")}
        {card(
          "Active paid",
          String(overview.lifecycle.activePaid),
          overview.lifecycle.pastDueNow + " past due right now",
        )}
        {card(
          "Churn (range)",
          overview.churnPct !== null ? overview.churnPct + "%" : "—",
          overview.lifecycle.canceled + " cancelled in range",
        )}
      </div>

      <section
        aria-label="MRR by plan"
        className="mt-4 rounded-[2rem] border border-border bg-card p-5"
      >
        <p className="text-sm font-semibold">MRR by plan</p>
        <div className="mt-4 space-y-3">
          {planRows.map((r) => (
            <div key={r.tier}>
              <div className="flex items-baseline justify-between text-xs">
                <span className="font-medium">
                  {getPlanName(r.tier as PlanTier)} · ₹{prices[r.tier]}/mo
                </span>
                <span className="tabular-nums text-muted-foreground">
                  {r.count} users · ₹{r.mrr.toLocaleString("en-IN")}/mo
                </span>
              </div>
              <div className="mt-1.5 h-2.5 overflow-hidden rounded-full bg-secondary">
                <div
                  className="h-full rounded-full bg-orange"
                  style={{ width: `${(r.mrr / maxMrr) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
        <p className="mt-4 border-t border-border pt-3 text-xs text-muted-foreground">
          Free — {overview.planCounts.free} users
        </p>
      </section>

      <section
        aria-label="Subscription lifecycle"
        className="mt-4 rounded-[2rem] border border-border bg-card p-5"
      >
        <p className="text-sm font-semibold">Lifecycle — last {overview.rangeDays} days</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-3">
          <div className="rounded-2xl bg-secondary/60 p-4">
            <p className="text-2xl font-semibold tabular-nums">{overview.lifecycle.newPaidTotal}</p>
            <p className="mt-1 text-xs text-muted-foreground">New paid subscriptions</p>
          </div>
          <div className="rounded-2xl bg-secondary/60 p-4">
            <p className="text-2xl font-semibold tabular-nums">{overview.lifecycle.canceled}</p>
            <p className="mt-1 text-xs text-muted-foreground">Cancelled / revoked</p>
          </div>
          <div className="rounded-2xl bg-secondary/60 p-4">
            <p className="text-2xl font-semibold tabular-nums">{overview.lifecycle.pastDueNow}</p>
            <p className="mt-1 text-xs text-muted-foreground">Past due right now</p>
          </div>
        </div>
        <p className="mt-4 text-xs text-muted-foreground">
          New by tier: Plus {overview.lifecycle.newByTier.pro} · Pro{" "}
          {overview.lifecycle.newByTier.premium} · Max {overview.lifecycle.newByTier.unlimited} —
          upgrades surface here as new paid starts.
        </p>
      </section>
    </>
  );
}
