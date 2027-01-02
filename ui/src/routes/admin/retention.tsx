import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { AdminDataContext } from "@/components/admin-context";
import { Lock } from "lucide-react";
import { Flame } from "lucide-react";
import { getPlanName, type PlanTier } from "@/utils/subscription";
import { fmtDate } from "@/components/admin-ui";
import type { AdminOverview } from "@/utils/admin";
export const Route = createFileRoute("/admin/retention")({
  head: () => ({ meta: [{ title: "Retention — Admin" }] }),
  component: RetentionPage,
});

function RetentionPage() {
  const ctx = useContext(AdminDataContext);
  const { overview } = ctx as { overview: AdminOverview };
  const bar = (rate: number | null) => (
    <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-secondary">
      <div className="h-full rounded-full bg-orange" style={{ width: `${rate ?? 0}%` }} />
    </div>
  );
  return (
    <>
      <div className="mt-6 grid gap-4 sm:grid-cols-3">
        <div className="rounded-[2rem] border border-border bg-card p-5">
          <p className="label-micro text-muted-foreground">Stickiness (DAU/MAU)</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">
            {overview.stickinessPct !== null ? overview.stickinessPct + "%" : "—"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {overview.activeToday} active today of {overview.active30d} this month
          </p>
        </div>
        <div className="rounded-[2rem] border border-border bg-card p-5">
          <p className="label-micro text-muted-foreground">Week-1 retention</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">
            {overview.retentionWeek1.rate !== null ? overview.retentionWeek1.rate + "%" : "—"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {overview.retentionWeek1.retained}/{overview.retentionWeek1.eligible} returned days 6–13
          </p>
        </div>
        <div className="rounded-[2rem] border border-border bg-card p-5">
          <p className="label-micro text-muted-foreground">Week-5 retention</p>
          <p className="mt-2 text-3xl font-semibold tabular-nums">
            {overview.retentionWeek5.rate !== null ? overview.retentionWeek5.rate + "%" : "—"}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">
            {overview.retentionWeek5.retained}/{overview.retentionWeek5.eligible} returned days
            27–34
          </p>
        </div>
      </div>

      <section
        aria-label="Retention by plan"
        className="mt-4 rounded-[2rem] border border-border bg-card p-5"
      >
        <p className="text-sm font-semibold">Retention by plan</p>
        <div className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {Object.entries(overview.retentionByPlan).map(([tier, r]) => (
            <div key={tier} className="rounded-2xl border border-border bg-background p-4">
              <p className="font-wordmark text-[11px] uppercase tracking-[0.14em]">
                {getPlanName(tier as PlanTier)}
              </p>
              <p className="mt-3 text-xs text-muted-foreground">
                Week 1 · {r.week1.rate !== null ? r.week1.rate + "%" : "—"} ({r.week1.retained}/
                {r.week1.eligible})
              </p>
              {bar(r.week1.rate)}
              <p className="mt-3 text-xs text-muted-foreground">
                Week 5 · {r.week5.rate !== null ? r.week5.rate + "%" : "—"} ({r.week5.retained}/
                {r.week5.eligible})
              </p>
              {bar(r.week5.rate)}
            </div>
          ))}
        </div>
      </section>

      <section
        aria-label="Retention by source"
        className="mt-4 rounded-[2rem] border border-border bg-card p-5"
      >
        <p className="text-sm font-semibold">Retention by signup source</p>
        {overview.retentionBySource.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">No source data yet.</p>
        ) : (
          <div className="mt-3 space-y-1">
            {overview.retentionBySource.map((r) => (
              <div
                key={r.source}
                className="flex items-center gap-3 rounded-xl px-3 py-2 text-sm hover:bg-secondary"
              >
                <span className="min-w-0 flex-1 truncate font-medium capitalize">{r.source}</span>
                <span className="tabular-nums text-muted-foreground">{r.total} users</span>
                <span className="tabular-nums text-muted-foreground">
                  W1 {r.week1.rate !== null ? r.week1.rate + "%" : "—"}
                </span>
                <span className="tabular-nums text-muted-foreground">
                  W5 {r.week5.rate !== null ? r.week5.rate + "%" : "—"}
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      <section
        aria-label="Retention by signup week"
        className="mt-4 overflow-x-auto rounded-[2rem] border border-border bg-card p-5"
      >
        <p className="text-sm font-semibold">Retention by signup week</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Week 1 = active again on days 6–13 after signup. Week 5 = days 27–34.
        </p>
        {overview.cohorts.length > 0 ? (
          <table className="mt-3 w-full min-w-80 text-sm">
            <thead>
              <tr className="text-left text-[11px] uppercase tracking-wide text-muted-foreground">
                <th className="py-1.5 pr-3 font-medium">Signup week</th>
                <th className="py-1.5 pr-3 font-medium">Signups</th>
                <th className="py-1.5 pr-3 font-medium">Week 1</th>
                <th className="py-1.5 font-medium">Week 5</th>
              </tr>
            </thead>
            <tbody>
              {overview.cohorts.map((cohort) => (
                <tr key={cohort.weekStart} className="border-t border-border">
                  <td className="py-2 pr-3">{fmtDate(cohort.weekStart)}</td>
                  <td className="py-2 pr-3 tabular-nums">{cohort.signups}</td>
                  {[cohort.week1, cohort.week5].map((cell, i) => (
                    <td key={i} className="py-2 pr-3">
                      <span
                        className="inline-block rounded-lg px-2 py-1 text-xs font-semibold tabular-nums"
                        style={{
                          backgroundColor:
                            cell.rate === null
                              ? "transparent"
                              : `rgba(249, 115, 22, ${(cell.rate / 100) * 0.45})`,
                        }}
                      >
                        {cell.rate === null ? "—" : `${cell.rate}%`}
                      </span>
                      <span className="ml-1.5 text-[11px] text-muted-foreground">
                        {cell.retained}/{cell.eligible}
                      </span>
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">Not enough cohorts yet.</p>
        )}
      </section>

      {!overview.isAdmin ? (
        <div className="mt-4 flex items-start gap-3 rounded-[2rem] border border-border bg-card p-5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary">
            <Lock className="h-4 w-4 text-muted-foreground" />
          </span>
          <div>
            <p className="text-sm font-semibold">Viewing as a regular user</p>
            <p className="mt-1 text-sm text-muted-foreground">
              You can browse users and Block/Unblock them for your own view below. Emails, Ban,
              quota changes, broadcasts and cleanup are owner-only.
            </p>
          </div>
        </div>
      ) : null}
    </>
  );
}
