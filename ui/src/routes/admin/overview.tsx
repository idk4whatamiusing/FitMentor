import { createFileRoute } from "@tanstack/react-router";
import { useContext } from "react";
import { AdminDataContext } from "@/components/admin-context";
import { Megaphone, Shield, Trash2 } from "lucide-react";
import { DeltaChip, FEATURE_LABELS, fmtDate, Sparkline } from "@/components/admin-ui";
import type { AdminAuditRow, AdminBroadcast, AdminOverview } from "@/utils/admin";
import { cn } from "@/utils/cn";
export const Route = createFileRoute("/admin/overview")({
  head: () => ({ meta: [{ title: "Overview — Admin" }] }),
  component: OverviewPage,
});

function OverviewPage() {
  const ctx = useContext(AdminDataContext);
  const overview = (ctx as { overview: AdminOverview }).overview;
  const broadcasts = ctx.broadcasts as AdminBroadcast[];
  const auditRows = ctx.auditRows as AdminAuditRow[];
  const {
    chartMax,
    broadcastText,
    setBroadcastText,
    broadcastHours,
    setBroadcastHours,
    broadcastBusy,
    sendBroadcast,
    cancelBroadcast,
    cleanupReport,
    confirmText,
    setConfirmText,
    cleanupBusy,
    previewCleanup,
    executeCleanup,
  } = ctx;
  const kpis = overview
    ? [
        {
          label: "Real users",
          value: overview.totalUsers.toLocaleString("en-IN"),
          sub: `+${overview.signups30d} in 30 days · excludes ${overview.teamAccounts} team`,
          spark: overview.activity.map((d) => d.signups),
          delta: overview.deltas.signups.changePct,
        },
        {
          label: `New signups (${overview.rangeDays}d)`,
          value: overview.deltas.signups.current,
          sub: `${overview.deltas.signups.previous} previous period`,
          spark: overview.activity.map((d) => d.signups),
          delta: overview.deltas.signups.changePct,
        },
        {
          label: `Active users (${overview.rangeDays}d)`,
          value: overview.deltas.active.current,
          sub: `${overview.activeToday} today`,
          spark: overview.activity.map((d) => d.active),
          delta: overview.deltas.active.changePct,
        },
        {
          label: "AI actions (month)",
          value: overview.aiActionsMonth.toLocaleString("en-IN"),
          sub: `Est. ₹${overview.estimatedAiCostMonth} · ₹${overview.costPerUserInr}/user`,
          spark: overview.activity.map((d) => d.ai),
          delta: null as number | null,
        },
        {
          label: "Community posts",
          value: overview.totalPosts.toLocaleString("en-IN"),
          sub: `${overview.openReports} open reports`,
          spark: overview.activity.map((d) => d.posts),
          delta: null as number | null,
        },
        {
          label: "Est. monthly revenue",
          value: `₹${overview.mrr.toLocaleString("en-IN")}`,
          sub: `${overview.planCounts.pro} Plus · ${overview.planCounts.premium} Pro · ${overview.planCounts.unlimited} Max`,
          spark: [] as number[],
          delta: null as number | null,
        },
      ]
    : [];

  const funnelSteps = overview
    ? [
        { label: "Signed up", value: overview.funnel.signedUp },
        { label: "Profile completed", value: overview.funnel.profileComplete },
        { label: "First workout logged", value: overview.funnel.firstWorkout },
        { label: "First coach chat", value: overview.funnel.firstChat },
        { label: "Returned after week 1", value: overview.funnel.retained7 },
      ]
    : [];

  const planTotal = overview
    ? overview.planCounts.free +
      overview.planCounts.pro +
      overview.planCounts.premium +
      overview.planCounts.unlimited
    : 0;
  const alerts: string[] = [];
  const signupDelta = overview.deltas.signups.changePct;
  if (signupDelta !== null && signupDelta <= -30) {
    alerts.push("Signups down " + Math.abs(signupDelta) + "% vs previous period.");
  }
  if (overview.budgetUsedPct >= 80) {
    alerts.push("AI budget at " + overview.budgetUsedPct + "% used this month.");
  }
  if (overview.openReports > 0) {
    alerts.push(overview.openReports + " open report(s) need review.");
  }
  return (
    <>
      {alerts.length > 0 ? (
        <div className="mt-4 space-y-2">
          {alerts.map((a) => (
            <p
              key={a}
              role="alert"
              className="rounded-2xl border border-orange/40 bg-orange/5 px-4 py-2.5 text-xs font-medium text-foreground"
            >
              {a}
            </p>
          ))}
        </div>
      ) : null}
      <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {kpis.map((kpi) => (
          <div key={kpi.label} className="rounded-[2rem] border border-border bg-card p-5">
            <div className="flex items-center justify-between gap-2">
              <p className="label-micro text-muted-foreground">{kpi.label}</p>
              <DeltaChip changePct={kpi.delta} />
            </div>
            <p className="mt-2 text-3xl font-semibold tabular-nums">{kpi.value}</p>
            <p className="mt-1 text-xs text-muted-foreground">{kpi.sub}</p>
            {kpi.spark.length > 0 ? <Sparkline values={kpi.spark} /> : null}
          </div>
        ))}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1.5fr_1fr]">
        <section
          aria-label="Activity chart"
          className="rounded-[2rem] border border-border bg-card p-5"
        >
          <div className="flex items-center justify-between">
            <p className="text-sm font-semibold">Activity — last {overview.rangeDays} days</p>
            <p className="flex items-center gap-3 text-[11px] text-muted-foreground">
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-orange" /> Active
              </span>
              <span className="flex items-center gap-1">
                <span className="h-2 w-2 rounded-sm bg-foreground/60" /> Signups
              </span>
            </p>
          </div>
          <div className="mt-4 flex h-40 items-end gap-1">
            {overview.activity.map((day) => (
              <div
                key={day.date}
                title={`${day.date} — ${day.active} active, ${day.signups} signups, ${day.ai} AI actions, ${day.posts} posts`}
                className="flex h-full flex-1 items-end justify-center gap-0.5"
              >
                <div
                  className="w-full max-w-3 rounded-t bg-foreground/60"
                  style={{ height: `${Math.max(3, (day.signups / chartMax) * 100)}%` }}
                />
                <div
                  className="w-full max-w-3 rounded-t bg-orange"
                  style={{ height: `${Math.max(3, (day.active / chartMax) * 100)}%` }}
                />
              </div>
            ))}
          </div>
          <div className="mt-2 flex justify-between text-[10px] text-muted-foreground">
            <span>{overview.activity[0]?.date.slice(5)}</span>
            <span>{overview.activity[overview.activity.length - 1]?.date.slice(5)}</span>
          </div>
        </section>

        <section
          aria-label="Signup funnel"
          className="rounded-[2rem] border border-border bg-card p-5"
        >
          <p className="text-sm font-semibold">Signup funnel</p>
          <div className="mt-3 space-y-2.5">
            {funnelSteps.map((step, i) => {
              const pctOfTotal =
                overview.funnel.signedUp > 0
                  ? Math.round((step.value / overview.funnel.signedUp) * 100)
                  : 0;
              const prev = i > 0 ? funnelSteps[i - 1].value : step.value;
              const pctOfPrev = prev > 0 ? Math.round((step.value / prev) * 100) : 0;
              return (
                <div key={step.label}>
                  <div className="flex items-baseline justify-between text-xs">
                    <span className="font-medium">{step.label}</span>
                    <span className="tabular-nums text-muted-foreground">
                      {step.value} · {pctOfTotal}%{i > 0 ? ` of prev ${pctOfPrev}%` : ""}
                    </span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-secondary">
                    <div
                      className="h-full rounded-full bg-orange transition-all"
                      style={{ width: `${pctOfTotal}%` }}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <p className="mt-5 border-t border-border pt-3 text-sm font-semibold">Plan breakdown</p>
          <div className="mt-2 flex h-3 overflow-hidden rounded-full bg-secondary">
            {planTotal > 0 ? (
              <>
                <div
                  className="bg-foreground/25"
                  style={{ width: `${(overview.planCounts.free / planTotal) * 100}%` }}
                />
                <div
                  className="bg-orange/50"
                  style={{ width: `${(overview.planCounts.pro / planTotal) * 100}%` }}
                />
                <div
                  className="bg-orange/80"
                  style={{ width: `${(overview.planCounts.premium / planTotal) * 100}%` }}
                />
                <div
                  className="bg-foreground"
                  style={{ width: `${(overview.planCounts.unlimited / planTotal) * 100}%` }}
                />
              </>
            ) : null}
          </div>
          <div className="mt-2 space-y-1 text-xs text-muted-foreground">
            <p>Free — {overview.planCounts.free}</p>
            <p>Plus ₹99 — {overview.planCounts.pro}</p>
            <p>Pro ₹299 — {overview.planCounts.premium}</p>
            <p>Max ₹999 — {overview.planCounts.unlimited}</p>
          </div>

          <p className="mt-5 border-t border-border pt-3 text-sm font-semibold">AI cost & health</p>
          <div className="mt-2 space-y-1.5 text-xs text-muted-foreground">
            <p>
              Est. AI cost this month:{" "}
              <span className="font-semibold text-foreground">
                ₹{overview.estimatedAiCostMonth}
              </span>{" "}
              · ₹{overview.costPerUserInr} per real user
            </p>
            <p>
              Assumes ₹{overview.unitCostInr} per AI action — update `AI_COST_PER_ACTION_INR` from
              the AWS bill.
            </p>
            <p>
              Quota denials ({overview.rangeDays}d):{" "}
              <span className="font-semibold text-foreground">{overview.aiDenialsRange}</span>
            </p>
          </div>
          <div className="mt-2">
            <div className="flex items-baseline justify-between text-[11px]">
              <span className="text-muted-foreground">Global monthly AI budget</span>
              <span className="font-semibold">{overview.budgetUsedPct}% used</span>
            </div>
            <div className="mt-1 h-2 overflow-hidden rounded-full bg-secondary">
              <div
                className={cn(
                  "h-full rounded-full",
                  overview.budgetUsedPct >= 90 ? "bg-red-500" : "bg-orange",
                )}
                style={{ width: `${Math.min(100, overview.budgetUsedPct)}%` }}
              />
            </div>
          </div>
          {overview.aiByFeature.length > 0 ? (
            <div className="mt-3 space-y-1.5">
              {overview.aiByFeature.map((f) => (
                <div key={f.feature} className="flex items-baseline justify-between text-xs">
                  <span className="text-muted-foreground">
                    {FEATURE_LABELS[f.feature] ?? f.feature}
                  </span>
                  <span className="font-semibold tabular-nums">
                    {f.total.toLocaleString("en-IN")}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-xs text-muted-foreground">
              No AI actions recorded yet in this range.
            </p>
          )}
        </section>
      </div>

      {overview.isAdmin ? (
        <>
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <section
              aria-label="Broadcasts"
              className="rounded-[2rem] border border-border bg-card p-5"
            >
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Megaphone className="h-4 w-4 text-orange" /> Broadcast announcement
              </p>
              <textarea
                value={broadcastText}
                onChange={(e) => setBroadcastText(e.target.value)}
                maxLength={280}
                rows={2}
                placeholder="Message shown to every signed-in user…"
                className="mt-3 w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-sm outline-none focus:border-orange"
              />
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <select
                  value={broadcastHours}
                  onChange={(e) => setBroadcastHours(Number(e.target.value))}
                  aria-label="Broadcast expiry"
                  className="h-9 rounded-full border border-border bg-background px-2.5 text-xs outline-none"
                >
                  <option value={24}>Expires in 24 hours</option>
                  <option value={168}>Expires in 7 days</option>
                  <option value={720}>Expires in 30 days</option>
                </select>
                <button
                  type="button"
                  onClick={sendBroadcast}
                  disabled={broadcastBusy || !broadcastText.trim()}
                  className="rounded-full bg-foreground px-4 py-1.5 text-[11px] font-semibold text-background disabled:opacity-40"
                >
                  {broadcastBusy ? "Sending…" : "Send broadcast"}
                </button>
              </div>
              {broadcasts.length > 0 ? (
                <div className="mt-3 space-y-2">
                  {broadcasts.map((b) => (
                    <div
                      key={b.id}
                      className="flex items-start justify-between gap-3 rounded-xl border border-border bg-background p-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm">{b.text}</p>
                        <p className="mt-0.5 text-[11px] text-muted-foreground">
                          {fmtDate(b.createdAt)} · {b.active ? "Active" : "Ended"}
                        </p>
                      </div>
                      {b.active ? (
                        <button
                          type="button"
                          onClick={() => void cancelBroadcast(b.id)}
                          className="shrink-0 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold text-muted-foreground hover:text-foreground"
                        >
                          Cancel
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </section>

            <section
              aria-label="Admin audit log"
              className="rounded-[2rem] border border-border bg-card p-5"
            >
              <p className="flex items-center gap-2 text-sm font-semibold">
                <Shield className="h-4 w-4 text-orange" /> Audit log
              </p>
              {auditRows.length > 0 ? (
                <div className="mt-3 space-y-2">
                  {auditRows.slice(0, 10).map((row) => (
                    <div key={row.id} className="flex items-baseline justify-between gap-3 text-xs">
                      <p className="min-w-0 truncate">
                        <span className="font-semibold">{row.action}</span>{" "}
                        <span className="text-muted-foreground">→ {row.target.slice(0, 12)}…</span>
                      </p>
                      <span className="shrink-0 text-muted-foreground">
                        {fmtDate(row.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="mt-3 text-sm text-muted-foreground">No admin actions recorded yet.</p>
              )}
            </section>
          </div>

          <section
            aria-label="Test data cleanup"
            className="mt-4 rounded-[2rem] border border-border bg-card p-5"
          >
            <p className="flex items-center gap-2 text-sm font-semibold">
              <Trash2 className="h-4 w-4 text-destructive" /> Test-data cleanup
            </p>
            <p className="mt-1 max-w-xl text-sm text-muted-foreground">
              Permanently deletes synthetic{" "}
              <span className="font-medium text-foreground">@example.test</span> accounts and
              everything they created — posts, votes, communities, logs, notifications and quota
              counters. Real users are never touched.
            </p>
            {cleanupReport && cleanupReport.dryRun ? (
              <div className="mt-3 rounded-2xl border border-border bg-background p-4 text-sm">
                <p>
                  <span className="font-semibold">{cleanupReport.users.length}</span> test
                  account(s): {cleanupReport.users.join(", ") || "none"}
                </p>
                <p className="mt-1">
                  Communities: {cleanupReport.communities.join(", ") || "none"} · Posts:{" "}
                  {cleanupReport.posts}
                </p>
              </div>
            ) : null}
            <div className="mt-4 flex flex-wrap gap-2">
              <button
                type="button"
                onClick={previewCleanup}
                disabled={cleanupBusy}
                className="rounded-full border border-border px-4 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                {cleanupBusy ? "Working…" : "Preview test data"}
              </button>
              <input
                value={confirmText}
                onChange={(e) => setConfirmText(e.target.value)}
                placeholder="Type DELETE to confirm"
                className="h-8 rounded-full border border-border bg-background px-3.5 text-xs outline-none focus:border-destructive"
              />
              <button
                type="button"
                onClick={executeCleanup}
                disabled={cleanupBusy || confirmText !== "DELETE"}
                className="rounded-full bg-destructive px-4 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40"
              >
                Delete test data
              </button>
            </div>
          </section>
        </>
      ) : null}
    </>
  );
}
