import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  Loader,
  Lock,
  Search,
  Shield,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { MobileShell } from "@/components/MobileShell";
import { Avatar } from "@/components/Avatar";
import { cn } from "@/utils/cn";
import { getPlanName, type PlanTier } from "@/utils/subscription";
import {
  proxyAdminOverview,
  proxyAdminUsers,
  proxyAdminCleanup,
} from "@/services/api-proxy";
import type {
  AdminOverview,
  AdminRetention,
  AdminUserRow,
  CleanupReport,
} from "@/utils/admin";

export const Route = createFileRoute("/admin")({
  head: () => ({ meta: [{ title: "Admin — FitMentor" }] }),
  component: AdminPage,
});

function fmtDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value.replace(" ", "T").replace(/\+00$/, "+00:00"));
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return parsed.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function retentionRow(label: string, retention: AdminRetention) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div>
        <p className="text-sm font-medium">{label}</p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {retention.retained} of {retention.eligible} eligible users active again
        </p>
      </div>
      <p className="text-xl font-semibold tabular-nums">
        {retention.rate === null ? "—" : `${retention.rate}%`}
      </p>
    </div>
  );
}

function AdminPage() {
  const getOverview = useServerFn(proxyAdminOverview);
  const getUsers = useServerFn(proxyAdminUsers);
  const runCleanup = useServerFn(proxyAdminCleanup);

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [usersLoading, setUsersLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [cleanupReport, setCleanupReport] = useState<CleanupReport | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [cleanupBusy, setCleanupBusy] = useState(false);

  const loadUsers = async (q: string) => {
    setUsersLoading(true);
    try {
      const data = await getUsers({ data: { q, limit: 100 } });
      setUsers(data?.users ?? []);
    } catch {
      setUsers([]);
    } finally {
      setUsersLoading(false);
    }
  };

  const loadOverview = async () => {
    setLoading(true);
    try {
      const data = await getOverview();
      setOverview(data ?? null);
      if (data?.isAdmin) void loadUsers("");
    } catch {
      setOverview(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadOverview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const previewCleanup = async () => {
    setCleanupBusy(true);
    try {
      const report = await runCleanup({ data: { dryRun: true } });
      setCleanupReport(report ?? null);
      if (!report) toast.error("Cleanup preview failed");
    } catch {
      toast.error("Cleanup preview failed");
    } finally {
      setCleanupBusy(false);
    }
  };

  const executeCleanup = async () => {
    setCleanupBusy(true);
    try {
      const report = await runCleanup({ data: { dryRun: false, confirm: "DELETE" } });
      if (report) {
        toast.success(
          `Deleted ${report.users.length} test account(s) and ${report.posts} post(s)`,
        );
        setCleanupReport(null);
        setConfirmText("");
        await loadOverview();
      } else {
        toast.error("Cleanup failed");
      }
    } catch {
      toast.error("Cleanup failed");
    } finally {
      setCleanupBusy(false);
    }
  };

  const stats = overview
    ? [
        { label: "Real users", value: overview.totalUsers, sub: `+${overview.signups30d} in 30 days` },
        { label: "Active today", value: overview.activeToday, sub: `${overview.active7d} in 7 days` },
        { label: "Active in 30 days", value: overview.active30d, sub: "Logged activity" },
        { label: "Community posts", value: overview.totalPosts, sub: "Visible posts" },
        { label: "AI actions (month)", value: overview.aiActionsMonth, sub: "All AI features" },
        { label: "Team accounts", value: overview.teamAccounts, sub: "Excluded from users" },
      ]
    : [];

  const chartMax = overview
    ? Math.max(1, ...overview.activity.flatMap((d) => [d.signups, d.active]))
    : 1;

  return (
    <MobileShell wide>
      <div className="mx-auto w-full max-w-6xl px-5 pb-10 pt-8 lg:px-8">
        <div className="flex flex-wrap items-center gap-3">
          <Link
            to="/home"
            aria-label="Back to home"
            className="flex h-10 w-10 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
          </Link>
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">Admin</h1>
            <p className="text-xs text-muted-foreground">
              Growth analytics — headline numbers for signed-in users, full details for the owner.
            </p>
          </div>
          {overview ? (
            <span
              className={cn(
                "ml-auto rounded-full px-3 py-1 text-[11px] font-semibold",
                overview.isAdmin ? "bg-orange text-ink" : "border border-border text-muted-foreground",
              )}
            >
              {overview.isAdmin ? "Owner access" : "Public overview"}
            </span>
          ) : null}
        </div>

        {loading ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-28 animate-pulse rounded-[2rem] bg-secondary" />
            ))}
          </div>
        ) : !overview ? (
          <div className="mt-6 rounded-[2rem] border border-border bg-card p-6 text-center">
            <p className="text-sm text-muted-foreground">
              Could not load analytics. Sign in again and refresh.
            </p>
          </div>
        ) : (
          <>
            <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {stats.map((stat) => (
                <div key={stat.label} className="rounded-[2rem] border border-border bg-card p-5">
                  <p className="label-micro text-muted-foreground">{stat.label}</p>
                  <p className="mt-2 text-3xl font-semibold tabular-nums">{stat.value}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{stat.sub}</p>
                </div>
              ))}
            </div>

            <div className="mt-4 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
              <section aria-label="Activity last 30 days" className="rounded-[2rem] border border-border bg-card p-5">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold">Activity — last 30 days</p>
                  <p className="flex items-center gap-3 text-[11px] text-muted-foreground">
                    <span className="flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-orange" /> Active
                    </span>
                    <span className="flex items-center gap-1">
                      <span className="h-2 w-2 rounded-sm bg-foreground/60" /> Signups
                    </span>
                  </p>
                </div>
                <div className="mt-4 flex h-36 items-end gap-1">
                  {overview.activity.map((day) => (
                    <div
                      key={day.date}
                      title={`${day.date} — ${day.active} active, ${day.signups} signups`}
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

              <section aria-label="Retention" className="rounded-[2rem] border border-border bg-card p-5">
                <p className="text-sm font-semibold">Return rate</p>
                <div className="divide-y divide-border">
                  {retentionRow("Week 1 return", overview.retentionWeek1)}
                  {retentionRow("Week 5 return", overview.retentionWeek5)}
                </div>
                <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                  Share of each signup cohort active again in the week after joining (week 1) or
                  around week 5, based on logged activity.
                </p>
              </section>
            </div>

            {!overview.isAdmin ? (
              <div className="mt-4 flex items-start gap-3 rounded-[2rem] border border-border bg-card p-5">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary">
                  <Lock className="h-4 w-4 text-muted-foreground" />
                </span>
                <div>
                  <p className="text-sm font-semibold">Full analytics are owner-only</p>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Headline numbers above are visible to signed-in users. The user list and data
                    controls are restricted to the owner account.
                  </p>
                </div>
              </div>
            ) : (
              <>
                <section aria-label="Users" className="mt-4 rounded-[2rem] border border-border bg-card p-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-sm font-semibold">Users</p>
                    <form
                      className="flex items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        void loadUsers(search);
                      }}
                    >
                      <div className="flex items-center gap-2 rounded-full border border-border bg-background px-3">
                        <Search className="h-3.5 w-3.5 text-muted-foreground" />
                        <input
                          value={search}
                          onChange={(e) => setSearch(e.target.value)}
                          placeholder="Search name or email…"
                          className="h-9 w-44 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                        />
                      </div>
                      <button
                        type="submit"
                        className="rounded-full bg-foreground px-3.5 py-1.5 text-[11px] font-semibold text-background"
                      >
                        Search
                      </button>
                    </form>
                  </div>
                  {usersLoading ? (
                    <p className="mt-4 flex items-center gap-2 text-sm text-muted-foreground">
                      <Loader className="h-4 w-4 animate-spin text-orange" /> Loading users…
                    </p>
                  ) : users.length > 0 ? (
                    <div className="mt-3 divide-y divide-border">
                      {users.map((user) => (
                        <div key={user.id} className="flex items-center gap-3 py-3">
                          <Avatar name={user.name} className="h-9 w-9" textClassName="text-[10px]" />
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-semibold">
                              {user.name}
                              {user.accountKind !== "real" ? (
                                <span className="ml-2 rounded-full bg-secondary px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                                  {user.accountKind}
                                </span>
                              ) : null}
                            </p>
                            <p className="truncate text-xs text-muted-foreground">{user.email}</p>
                          </div>
                          <div className="hidden text-right text-xs text-muted-foreground sm:block">
                            <p>Joined {fmtDate(user.createdAt)}</p>
                            <p>
                              {user.postCount} posts · Last active {fmtDate(user.lastActive)}
                            </p>
                          </div>
                          <span className="shrink-0 rounded-full bg-orange px-2.5 py-0.5 text-[11px] font-semibold text-ink">
                            {getPlanName(user.plan as PlanTier)}
                          </span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-4 text-sm text-muted-foreground">No users match.</p>
                  )}
                </section>

                <section aria-label="Test data cleanup" className="mt-4 rounded-[2rem] border border-border bg-card p-5">
                  <p className="flex items-center gap-2 text-sm font-semibold">
                    <Trash2 className="h-4 w-4 text-destructive" /> Test-data cleanup
                  </p>
                  <p className="mt-1 max-w-xl text-sm text-muted-foreground">
                    Permanently deletes synthetic <span className="font-medium text-foreground">@example.test</span>{" "}
                    accounts and everything they created — posts, votes, communities, logs,
                    notifications and quota counters. Real users are never touched.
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
                  <p className="mt-3 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                    <Shield className="h-3 w-3" /> Owner-only. This cannot be undone.
                  </p>
                </section>
              </>
            )}
          </>
        )}
      </div>
    </MobileShell>
  );
}
