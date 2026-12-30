import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  Eye,
  Loader,
  Lock,
  Megaphone,
  RefreshCw,
  Search,
  Shield,
  Trash2,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { MobileShell } from "@/components/MobileShell";
import { Avatar } from "@/components/Avatar";
import { cn } from "@/utils/cn";
import { getPlanName, type PlanTier } from "@/utils/subscription";
import {
  proxyAdminOverview,
  proxyAdminUsers,
  proxyAdminUserDetail,
  proxyAdminUserAction,
  proxyAdminDeleteUser,
  proxyAdminExportUser,
  proxyAdminBroadcasts,
  proxyAdminCreateBroadcast,
  proxyAdminCancelBroadcast,
  proxyAdminAudit,
  proxyAdminCleanup,
  proxyAdminUnlock,
  proxyAdminUnlockVerify,
  proxyAdminUnlockStatus,
  proxyAdminLock,
} from "@/services/api-proxy";
import type {
  AdminBroadcast,
  AdminOverview,
  AdminUserDetail,
  AdminUserRow,
  CleanupReport,
} from "@/utils/admin";
import type { CommunityPost } from "@/utils/community";

export const Route = createFileRoute("/admin")({
  head: () => ({ meta: [{ title: "Admin — FitMentor" }] }),
  component: AdminPage,
});

const PAGE_SIZE = 20;
const FEATURE_LABELS: Record<string, string> = {
  chat: "Coach chat",
  meal: "Meal photo check",
  prescription: "Prescription check",
  form: "Form check",
  planner: "Planner generation",
  api: "Internal API",
};

function fmtDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value.replace(" ", "T").replace(/\+00$/, "+00:00"));
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return parsed.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

function Sparkline({ values }: { values: number[] }) {
  if (values.length === 0) return null;
  const max = Math.max(1, ...values);
  const step = 100 / Math.max(1, values.length - 1);
  const points = values
    .map((v, i) => `${(i * step).toFixed(1)},${(26 - (v / max) * 24).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox="0 0 100 28" className="mt-2 h-7 w-full" preserveAspectRatio="none" aria-hidden>
      <polyline points={points} fill="none" strokeWidth="2" className="stroke-orange" />
    </svg>
  );
}

function DeltaChip({ changePct }: { changePct: number | null }) {
  if (changePct === null) {
    return <span className="text-[11px] text-muted-foreground">— vs prev</span>;
  }
  const arrow = changePct > 0 ? "▲" : changePct < 0 ? "▼" : "—";
  return (
    <span
      className={cn(
        "text-[11px] font-semibold",
        changePct > 0 ? "text-orange" : changePct < 0 ? "text-red-500" : "text-muted-foreground",
      )}
    >
      {arrow} {Math.abs(changePct)}% vs prev
    </span>
  );
}

function AdminPage() {
  const getOverview = useServerFn(proxyAdminOverview);
  const getUsers = useServerFn(proxyAdminUsers);
  const getDetail = useServerFn(proxyAdminUserDetail);
  const userAction = useServerFn(proxyAdminUserAction);
  const deleteUserFn = useServerFn(proxyAdminDeleteUser);
  const exportUserFn = useServerFn(proxyAdminExportUser);
  const getBroadcasts = useServerFn(proxyAdminBroadcasts);
  const createBroadcastFn = useServerFn(proxyAdminCreateBroadcast);
  const cancelBroadcastFn = useServerFn(proxyAdminCancelBroadcast);
  const getAudit = useServerFn(proxyAdminAudit);
  const runCleanup = useServerFn(proxyAdminCleanup);
  const unlockStatusFn = useServerFn(proxyAdminUnlockStatus);
  const unlockFn = useServerFn(proxyAdminUnlock);
  const unlockVerifyFn = useServerFn(proxyAdminUnlockVerify);
  const lockFn = useServerFn(proxyAdminLock);
  const [unlocked, setUnlocked] = useState<boolean | null>(null);
  const [lockUser, setLockUser] = useState("");
  const [lockPass, setLockPass] = useState("");
  const [lockCode, setLockCode] = useState("");
  const [lockChallenge, setLockChallenge] = useState<string | null>(null);
  const [lockError, setLockError] = useState("");
  const [lockBusy, setLockBusy] = useState(false);
  useEffect(() => {
    let active = true;
    unlockStatusFn()
      .then((r) => {
        if (active) setUnlocked(Boolean(r?.valid));
      })
      .catch(() => {
        if (active) setUnlocked(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const submitUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setLockError("");
    setLockBusy(true);
    try {
      if (lockChallenge) {
        const r: any = await unlockVerifyFn({ data: { code: lockCode.trim(), challenge: lockChallenge } });
        if (r?.ok) {
          setUnlocked(true);
        } else {
          setLockError(r?.error ?? "Invalid code");
        }
      } else {
        const r: any = await unlockFn({ data: { username: lockUser.trim(), password: lockPass } });
        if (!r?.ok) {
          setLockError(r?.error ?? "Invalid username or password");
        } else if (r.requiresTotp) {
          setLockChallenge(r.challenge);
          setLockPass("");
        } else {
          setUnlocked(true);
        }
      }
    } catch {
      setLockError("Could not unlock admin");
    } finally {
      setLockBusy(false);
    }
  };

  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [rangeDays, setRangeDays] = useState(30);
  const [lastUpdated, setLastUpdated] = useState("");

  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [usersTotal, setUsersTotal] = useState(0);
  const [usersLoading, setUsersLoading] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  const [appliedQuery, setAppliedQuery] = useState("");
  const [sort, setSort] = useState("joined");
  const [planFilter, setPlanFilter] = useState("all");
  const [kindFilter, setKindFilter] = useState("all");
  const [offset, setOffset] = useState(0);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<AdminUserDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState("");
  const [grantAmount, setGrantAmount] = useState(10);
  const [compTier, setCompTier] = useState("premium");
  const [banConfirm, setBanConfirm] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState("");

  const [previewPosts, setPreviewPosts] = useState<CommunityPost[] | null>(null);

  const [broadcasts, setBroadcasts] = useState<AdminBroadcast[]>([]);
  const [broadcastText, setBroadcastText] = useState("");
  const [broadcastHours, setBroadcastHours] = useState(168);
  const [broadcastBusy, setBroadcastBusy] = useState(false);

  const [auditRows, setAuditRows] = useState<
    { id: string; action: string; target: string; createdAt: string }[]
  >([]);

  const [cleanupReport, setCleanupReport] = useState<CleanupReport | null>(null);
  const [confirmText, setConfirmText] = useState("");
  const [cleanupBusy, setCleanupBusy] = useState(false);

  const loadUsers = async (q: string, nextOffset: number, nextSort: string, nextPlan: string, nextKind: string) => {
    setUsersLoading(true);
    try {
      const data = await getUsers({
        data: { q, limit: PAGE_SIZE, offset: nextOffset, sort: nextSort, plan: nextPlan, kind: nextKind },
      });
      setUsers(data?.users ?? []);
      setUsersTotal(data?.total ?? 0);
    } catch {
      setUsers([]);
      setUsersTotal(0);
    } finally {
      setUsersLoading(false);
    }
  };

  const reloadUsers = () =>
    void loadUsers(appliedQuery, offset, sort, planFilter, kindFilter);

  const toggleBanRow = async (user: AdminUserRow) => {
    try {
      const res: any = await userAction({
        data: { id: user.id, action: user.banned ? "unban" : "ban" },
      });
      if (res?.error) throw new Error("action failed");
      toast.success(user.banned ? `Unbanned ${user.name}` : `Banned ${user.name}`);
      reloadUsers();
    } catch {
      toast.error("Action failed");
    }
  };

  const togglePersonalBlock = async (user: AdminUserRow) => {
    if (!user.sub) return;
    try {
      const { community } = await import("@/utils/community");
      if (user.blockedByMe) await community.unblockUser(user.sub);
      else await community.blockUser(user.sub);
      toast.success(user.blockedByMe ? `Unblocked ${user.name}` : `Blocked ${user.name}`);
      reloadUsers();
    } catch {
      toast.error("Could not update block");
    }
  };

  const loadOverview = async (days: number) => {
    setLoading(true);
    try {
      const data = await getOverview({ data: { days } });
      setOverview(data ?? null);
      setLastUpdated(new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }));
      void loadUsers(appliedQuery, offset, sort, planFilter, kindFilter);
      if (data?.isAdmin) {
        const [b, a] = await Promise.all([
          getBroadcasts().catch(() => null),
          getAudit({ data: { limit: 20 } }).catch(() => null),
        ]);
        setBroadcasts(b?.broadcasts ?? []);
        setAuditRows(a?.audit ?? []);
      }
    } catch {
      setOverview(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (unlocked !== true) return;
    void loadOverview(rangeDays);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rangeDays, unlocked]);

  useEffect(() => {
    if (overview) {
      void loadUsers(appliedQuery, offset, sort, planFilter, kindFilter);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sort, planFilter, kindFilter, offset]);

  useEffect(() => {
    if (!selectedId) {
      setDetail(null);
      setBanConfirm(false);
      setDeleteConfirm("");
      return;
    }
    let active = true;
    setDetailLoading(true);
    getDetail({ data: { id: selectedId } })
      .then((data) => {
        if (active) setDetail(data ?? null);
      })
      .catch(() => {
        if (active) setDetail(null);
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  const refreshAll = async () => {
    await loadOverview(rangeDays);
    if (selectedId) {
      const data = await getDetail({ data: { id: selectedId } }).catch(() => null);
      setDetail(data ?? null);
    }
  };

  const doAction = async (action: string, extra: Record<string, unknown> = {}) => {
    if (!detail) return;
    setActionBusy(action);
    try {
      const res: any = await userAction({
        data: { id: detail.user.id, action: action as never, ...extra },
      });
      if (res?.error) throw new Error("action failed");
      toast.success(`${action.replace("-", " ")} done`);
      await refreshAll();
    } catch {
      toast.error("Action failed");
    } finally {
      setActionBusy("");
    }
  };

  const downloadUserData = async () => {
    if (!detail) return;
    setActionBusy("export");
    try {
      const data = await exportUserFn({ data: { id: detail.user.id } });
      if (!data) throw new Error("export failed");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `fitmentor-user-${detail.user.email}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("User data downloaded");
    } catch {
      toast.error("Export failed");
    } finally {
      setActionBusy("");
    }
  };

  const openPreview = async () => {
    if (!detail) return;
    setActionBusy("preview");
    try {
      await userAction({ data: { id: detail.user.id, action: "preview" } });
      const { community } = await import("@/utils/community");
      const data = await community.postsByUser(detail.user.sub, 10, "posts", "new");
      setPreviewPosts(data.postsByUser);
    } catch {
      toast.error("Could not load preview");
    } finally {
      setActionBusy("");
    }
  };

  const deleteSelectedUser = async () => {
    if (!detail) return;
    setActionBusy("delete");
    try {
      await deleteUserFn({ data: { id: detail.user.id } });
      toast.success("User deleted");
      setSelectedId(null);
      await refreshAll();
    } catch {
      toast.error("Delete failed");
    } finally {
      setActionBusy("");
    }
  };

  const sendBroadcast = async () => {
    const text = broadcastText.trim();
    if (!text) return;
    setBroadcastBusy(true);
    try {
      const res: any = await createBroadcastFn({
        data: { text, expiresInHours: broadcastHours },
      });
      if (!res?.broadcast) throw new Error("send failed");
      setBroadcastText("");
      const data = await getBroadcasts().catch(() => null);
      setBroadcasts(data?.broadcasts ?? []);
      toast.success("Broadcast sent");
    } catch {
      toast.error("Could not send broadcast");
    } finally {
      setBroadcastBusy(false);
    }
  };

  const cancelBroadcast = async (id: string) => {
    try {
      await cancelBroadcastFn({ data: { id } });
      setBroadcasts((prev) => prev.map((b) => (b.id === id ? { ...b, active: false } : b)));
      toast.success("Broadcast cancelled");
    } catch {
      toast.error("Could not cancel broadcast");
    }
  };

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
        toast.success(`Deleted ${report.users.length} test account(s) and ${report.posts} post(s)`);
        setCleanupReport(null);
        setConfirmText("");
        await refreshAll();
      } else {
        toast.error("Cleanup failed");
      }
    } catch {
      toast.error("Cleanup failed");
    } finally {
      setCleanupBusy(false);
    }
  };

  const chartMax = overview
    ? Math.max(1, ...overview.activity.flatMap((d) => [d.signups, d.active]))
    : 1;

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

  if (unlocked === null) {
    return (
      <MobileShell wide>
        <div className="flex min-h-[60vh] items-center justify-center">
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader className="h-4 w-4 animate-spin text-orange" /> Checking admin session…
          </p>
        </div>
      </MobileShell>
    );
  }
  if (!unlocked) {
    return (
      <MobileShell wide>
        <div className="flex min-h-[70vh] items-center justify-center px-5">
          <form
            onSubmit={submitUnlock}
            className="w-full max-w-sm rounded-[2rem] border border-border bg-card p-6 sm:p-8"
          >
            <span className="inline-flex rounded-full bg-orange/15 p-3">
              <Lock className="h-5 w-5 text-orange" aria-hidden />
            </span>
            <h1 className="mt-4 text-xl font-semibold tracking-tight">Admin locked</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              Enter the admin username and password to continue.
            </p>
            {lockChallenge ? (
              <label className="mt-6 block">
                <span className="label-micro text-muted-foreground">Authenticator code</span>
                <input
                  value={lockCode}
                  onChange={(e) => setLockCode(e.target.value)}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={6}
                  placeholder="123456"
                  className="mt-1.5 h-11 w-full rounded-xl border border-border bg-background px-3.5 text-center text-lg tracking-[0.3em] outline-none focus:border-orange"
                />
              </label>
            ) : (
              <div className="mt-6 space-y-3">
                <label className="block">
                  <span className="label-micro text-muted-foreground">Username</span>
                  <input
                    value={lockUser}
                    onChange={(e) => setLockUser(e.target.value)}
                    autoComplete="username"
                    autoFocus
                    className="mt-1.5 h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm outline-none focus:border-orange"
                  />
                </label>
                <label className="block">
                  <span className="label-micro text-muted-foreground">Password</span>
                  <input
                    type="password"
                    value={lockPass}
                    onChange={(e) => setLockPass(e.target.value)}
                    autoComplete="current-password"
                    className="mt-1.5 h-11 w-full rounded-xl border border-border bg-background px-3.5 text-sm outline-none focus:border-orange"
                  />
                </label>
              </div>
            )}
            {lockError ? (
              <p role="alert" className="mt-3 text-sm text-destructive">
                {lockError}
              </p>
            ) : null}
            <button
              type="submit"
              disabled={lockBusy}
              className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-orange text-sm font-semibold text-ink disabled:pointer-events-none disabled:opacity-60"
            >
              {lockBusy ? <Loader className="h-4 w-4 animate-spin" /> : null}
              {lockChallenge ? "Verify code" : "Unlock admin"}
            </button>
          </form>
        </div>
      </MobileShell>
    );
  }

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
              Growth analytics — full details for the owner.
              {lastUpdated ? ` Updated ${lastUpdated}.` : ""}
            </p>
          </div>
          <div className="ml-auto flex items-center gap-2">
            <div className="flex gap-1 rounded-full border border-border bg-background p-1">
              {[7, 30, 90].map((days) => (
                <button
                  key={days}
                  type="button"
                  onClick={() => setRangeDays(days)}
                  aria-pressed={rangeDays === days}
                  className={cn(
                    "rounded-full px-3 py-1 text-[11px] font-semibold transition-colors",
                    rangeDays === days
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {days}D
                </button>
              ))}
            </div>
            {overview ? (
              <span
                className={cn(
                  "hidden rounded-full px-3 py-1 text-[11px] font-semibold sm:block",
                  overview.isAdmin
                    ? "bg-orange text-ink"
                    : "border border-border text-muted-foreground",
                )}
              >
                {overview.isAdmin ? "Owner access" : "Public overview"}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => void refreshAll()}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"
              aria-label="Refresh analytics"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={async () => {
                await lockFn().catch(() => undefined);
                setUnlocked(false);
                setOverview(null);
                setDetail(null);
                setSelectedId(null);
              }}
              className="flex h-8 w-8 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground"
              aria-label="Lock admin"
              title="Lock admin"
            >
              <Lock className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {loading ? (
          <div className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <div key={i} className="h-32 animate-pulse rounded-[2rem] bg-secondary" />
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
              <section aria-label="Activity chart" className="rounded-[2rem] border border-border bg-card p-5">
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

              <section aria-label="Signup funnel" className="rounded-[2rem] border border-border bg-card p-5">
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
                            {step.value} · {pctOfTotal}%
                            {i > 0 ? ` of prev ${pctOfPrev}%` : ""}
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
                      <div className="bg-foreground/25" style={{ width: `${(overview.planCounts.free / planTotal) * 100}%` }} />
                      <div className="bg-orange/50" style={{ width: `${(overview.planCounts.pro / planTotal) * 100}%` }} />
                      <div className="bg-orange/80" style={{ width: `${(overview.planCounts.premium / planTotal) * 100}%` }} />
                      <div className="bg-foreground" style={{ width: `${(overview.planCounts.unlimited / planTotal) * 100}%` }} />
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
                  <p>Est. AI cost this month: <span className="font-semibold text-foreground">₹{overview.estimatedAiCostMonth}</span> · ₹{overview.costPerUserInr} per real user</p>
                  <p>Assumes ₹{overview.unitCostInr} per AI action — update `AI_COST_PER_ACTION_INR` from the AWS bill.</p>
                  <p>Quota denials ({overview.rangeDays}d): <span className="font-semibold text-foreground">{overview.aiDenialsRange}</span></p>
                </div>
                <div className="mt-2">
                  <div className="flex items-baseline justify-between text-[11px]">
                    <span className="text-muted-foreground">Global monthly AI budget</span>
                    <span className="font-semibold">{overview.budgetUsedPct}% used</span>
                  </div>
                  <div className="mt-1 h-2 overflow-hidden rounded-full bg-secondary">
                    <div
                      className={cn("h-full rounded-full", overview.budgetUsedPct >= 90 ? "bg-red-500" : "bg-orange")}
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
                        <span className="font-semibold tabular-nums">{f.total.toLocaleString("en-IN")}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-muted-foreground">No AI actions recorded yet in this range.</p>
                )}
              </section>
            </div>

            <section aria-label="Retention by signup week" className="mt-4 overflow-x-auto rounded-[2rem] border border-border bg-card p-5">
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
                    You can browse users and Block/Unblock them for your own view below. Emails,
                    Ban, quota changes, broadcasts and cleanup are owner-only.
                  </p>
                </div>
              </div>
            ) : null}

            <section aria-label="Users" className="mt-4 rounded-[2rem] border border-border bg-card p-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="text-sm font-semibold">Users</p>
                    <span className="text-xs text-muted-foreground">{usersTotal} total</span>
                    <form
                      className="ml-auto flex items-center gap-2"
                      onSubmit={(e) => {
                        e.preventDefault();
                        setOffset(0);
                        setAppliedQuery(searchInput);
                        void loadUsers(searchInput, 0, sort, planFilter, kindFilter);
                      }}
                    >
                      <div className="flex items-center gap-2 rounded-full border border-border bg-background px-3">
                        <Search className="h-3.5 w-3.5 text-muted-foreground" />
                        <input
                          value={searchInput}
                          onChange={(e) => setSearchInput(e.target.value)}
                          placeholder={overview.isAdmin ? "Search name or email…" : "Search by name…"}
                          className="h-9 w-40 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
                        />
                      </div>
                      <select
                        value={sort}
                        onChange={(e) => {
                          setSort(e.target.value);
                          setOffset(0);
                        }}
                        aria-label="Sort users"
                        className="h-9 rounded-full border border-border bg-background px-2.5 text-xs outline-none"
                      >
                        <option value="joined">Newest joined</option>
                        <option value="name">Name A–Z</option>
                        <option value="posts">Most posts</option>
                        <option value="lastActive">Recently active</option>
                      </select>
                      <select
                        value={planFilter}
                        onChange={(e) => {
                          setPlanFilter(e.target.value);
                          setOffset(0);
                        }}
                        aria-label="Filter by plan"
                        className="h-9 rounded-full border border-border bg-background px-2.5 text-xs outline-none"
                      >
                        <option value="all">All plans</option>
                        <option value="free">Free</option>
                        <option value="pro">Plus</option>
                        <option value="premium">Pro</option>
                        <option value="unlimited">Max</option>
                      </select>
                      <select
                        value={kindFilter}
                        onChange={(e) => {
                          setKindFilter(e.target.value);
                          setOffset(0);
                        }}
                        aria-label="Filter by account type"
                        className="h-9 rounded-full border border-border bg-background px-2.5 text-xs outline-none"
                      >
                        <option value="all">All accounts</option>
                        <option value="real">Real users</option>
                        <option value="team">Team</option>
                        <option value="test">Test</option>
                      </select>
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
                    <>
                      <div className="mt-3 divide-y divide-border">
                        {users.map((user) => (
                          <button
                            key={user.id}
                            type="button"
                            onClick={() => {
                              if (overview.isAdmin) setSelectedId(user.id);
                            }}
                            className={cn(
                              "flex w-full items-center gap-3 py-3 text-left transition-colors",
                              overview.isAdmin && "hover:bg-secondary/60",
                            )}
                          >
                            <Avatar name={user.name} className="h-9 w-9" textClassName="text-[10px]" />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-semibold">
                                {user.name}
                                {user.accountKind !== "real" ? (
                                  <span className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                                    {user.accountKind}
                                  </span>
                                ) : null}
                              </span>
                              <span className="block truncate text-xs text-muted-foreground">
                                {overview.isAdmin ? user.email : "Signed-in user"}
                              </span>
                            </span>
                            <span className="hidden text-right text-xs text-muted-foreground md:block">
                              <span className="block">Joined {fmtDate(user.createdAt)}</span>
                              <span className="block">
                                {user.postCount} posts · Last active {fmtDate(user.lastActive)}
                              </span>
                            </span>
                            <span className="shrink-0 rounded-full bg-orange px-2.5 py-0.5 text-[11px] font-semibold text-ink">
                              {getPlanName(user.plan as PlanTier)}
                            </span>
                            {overview.isAdmin ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void toggleBanRow(user);
                                }}
                                className={
                                  user.banned
                                    ? "shrink-0 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold text-muted-foreground"
                                    : "shrink-0 rounded-full bg-destructive px-2.5 py-1 text-[10px] font-semibold text-white"
                                }
                              >
                                {user.banned ? "Unban" : "Ban"}
                              </button>
                            ) : user.sub ? (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void togglePersonalBlock(user);
                                }}
                                className={
                                  user.blockedByMe
                                    ? "shrink-0 rounded-full border border-border px-2.5 py-1 text-[10px] font-semibold text-muted-foreground"
                                    : "shrink-0 rounded-full border border-orange px-2.5 py-1 text-[10px] font-semibold text-orange"
                                }
                              >
                                {user.blockedByMe ? "Unblock" : "Block"}
                              </button>
                            ) : null}
                            {overview.isAdmin ? (
                              <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
                            ) : null}
                          </button>
                        ))}
                      </div>
                      <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                        <span>
                          Showing {users.length === 0 ? 0 : offset + 1}–{offset + users.length} of {usersTotal}
                        </span>
                        <span className="flex gap-2">
                          <button
                            type="button"
                            disabled={offset === 0}
                            onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}
                            className="flex items-center gap-1 rounded-full border border-border px-3 py-1 font-semibold disabled:opacity-40"
                          >
                            <ChevronLeft className="h-3 w-3" /> Prev
                          </button>
                          <button
                            type="button"
                            disabled={offset + PAGE_SIZE >= usersTotal}
                            onClick={() => setOffset(offset + PAGE_SIZE)}
                            className="flex items-center gap-1 rounded-full border border-border px-3 py-1 font-semibold disabled:opacity-40"
                          >
                            Next <ChevronRight className="h-3 w-3" />
                          </button>
                        </span>
                      </div>
                    </>
                  ) : (
                    <p className="mt-4 text-sm text-muted-foreground">No users match.</p>
                  )}
                </section>

                {overview.isAdmin ? (
                  <>
                <div className="mt-4 grid gap-4 lg:grid-cols-2">
                  <section aria-label="Broadcasts" className="rounded-[2rem] border border-border bg-card p-5">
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
                          <div key={b.id} className="flex items-start justify-between gap-3 rounded-xl border border-border bg-background p-3">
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

                  <section aria-label="Admin audit log" className="rounded-[2rem] border border-border bg-card p-5">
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
                            <span className="shrink-0 text-muted-foreground">{fmtDate(row.createdAt)}</span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-3 text-sm text-muted-foreground">No admin actions recorded yet.</p>
                    )}
                  </section>
                </div>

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
                </section>
                  </>
                ) : null}
          </>
        )}
      </div>

      {detail ? (
        <div className="fixed inset-0 z-50 flex justify-end" role="dialog" aria-label={`User details for ${detail.user.name}`}>
          <button
            type="button"
            aria-label="Close user details"
            className="absolute inset-0 bg-black/50"
            onClick={() => setSelectedId(null)}
          />
          <div className="relative flex h-full w-full max-w-md flex-col overflow-y-auto bg-card p-5 shadow-card">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <Avatar name={detail.user.name} className="h-12 w-12" textClassName="text-sm" />
                <div className="min-w-0">
                  <p className="truncate text-base font-semibold">
                    {detail.user.name}
                    {detail.user.accountKind !== "real" ? (
                      <span className="ml-1.5 rounded-full bg-secondary px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-muted-foreground">
                        {detail.user.accountKind}
                      </span>
                    ) : null}
                    {detail.user.banned ? (
                      <span className="ml-1.5 rounded-full bg-destructive px-2 py-0.5 align-middle text-[9px] font-bold uppercase tracking-wide text-white">
                        Banned
                      </span>
                    ) : null}
                  </p>
                  <p className="truncate text-xs text-muted-foreground">{detail.user.email}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedId(null)}
                aria-label="Close"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {detailLoading ? (
              <p className="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
                <Loader className="h-4 w-4 animate-spin text-orange" /> Loading…
              </p>
            ) : (
              <>
                <div className="mt-4 grid grid-cols-2 gap-2 text-center">
                  {[
                    ["Joined", fmtDate(detail.user.createdAt)],
                    ["Plan", getPlanName(detail.user.plan as PlanTier)],
                    ["Posts", String(detail.postCount)],
                    ["Comments", String(detail.commentCount)],
                    ["Workouts (30d)", String(detail.workoutDays30)],
                    ["Last active", fmtDate(detail.lastActive)],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-2xl border border-border bg-background p-3">
                      <p className="truncate text-sm font-semibold">{value}</p>
                      <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">{label}</p>
                    </div>
                  ))}
                </div>

                {detail.subscription ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    Subscription: {detail.subscription.status} · renews{" "}
                    {fmtDate(detail.subscription.currentPeriodEnd)}
                    {detail.subscription.paymentMethod ? ` · ${detail.subscription.paymentMethod}` : ""}
                  </p>
                ) : null}

                {detail.quota ? (
                  <div className="mt-4 space-y-2">
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      AI quota windows
                    </p>
                    {detail.quota.windows.map((w) => {
                      const pct = w.limit > 0 ? (w.used / w.limit) * 100 : 0;
                      return (
                        <div key={w.window}>
                          <div className="flex items-baseline justify-between text-[11px]">
                            <span className="font-medium">{w.window}</span>
                            <span className="tabular-nums text-muted-foreground">
                              {w.used}/{w.limit}
                            </span>
                          </div>
                          <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                            <div
                              className={cn("h-full rounded-full", pct >= 90 ? "bg-red-500" : "bg-orange")}
                              style={{ width: `${Math.min(100, pct)}%` }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                <div className="mt-5 space-y-2 border-t border-border pt-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                    Actions
                  </p>
                  <div className="flex flex-wrap gap-2">
                    {detail.user.banned ? (
                      <button
                        type="button"
                        disabled={actionBusy !== ""}
                        onClick={() => void doAction("unban")}
                        className="rounded-full bg-foreground px-3.5 py-1.5 text-[11px] font-semibold text-background disabled:opacity-50"
                      >
                        Unban user
                      </button>
                    ) : banConfirm ? (
                      <>
                        <button
                          type="button"
                          disabled={actionBusy !== ""}
                          onClick={() => {
                            setBanConfirm(false);
                            void doAction("ban", { reason: "Admin moderation" });
                          }}
                          className="rounded-full bg-destructive px-3.5 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                        >
                          Confirm ban
                        </button>
                        <button
                          type="button"
                          onClick={() => setBanConfirm(false)}
                          className="rounded-full border border-border px-3.5 py-1.5 text-[11px] font-semibold text-muted-foreground"
                        >
                          Cancel
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setBanConfirm(true)}
                        className="rounded-full bg-destructive px-3.5 py-1.5 text-[11px] font-semibold text-white"
                      >
                        Ban user
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={actionBusy !== ""}
                      onClick={() => void doAction("reset-quota")}
                      className="rounded-full border border-border px-3.5 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      Reset quota
                    </button>
                    <span className="flex items-center gap-1">
                      <select
                        value={grantAmount}
                        onChange={(e) => setGrantAmount(Number(e.target.value))}
                        aria-label="Grant amount"
                        className="h-8 rounded-full border border-border bg-background px-2 text-[11px] outline-none"
                      >
                        <option value={10}>+10</option>
                        <option value={50}>+50</option>
                        <option value={100}>+100</option>
                      </select>
                      <button
                        type="button"
                        disabled={actionBusy !== ""}
                        onClick={() => void doAction("grant-quota", { amount: grantAmount })}
                        className="rounded-full border border-border px-3.5 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
                      >
                        Grant quota
                      </button>
                    </span>
                    <span className="flex items-center gap-1">
                      <select
                        value={compTier}
                        onChange={(e) => setCompTier(e.target.value)}
                        aria-label="Comp plan tier"
                        className="h-8 rounded-full border border-border bg-background px-2 text-[11px] outline-none"
                      >
                        <option value="pro">Plus</option>
                        <option value="premium">Pro</option>
                        <option value="unlimited">Max</option>
                      </select>
                      <button
                        type="button"
                        disabled={actionBusy !== ""}
                        onClick={() => void doAction("comp-plan", { tier: compTier, days: 30 })}
                        className="rounded-full border border-border px-3.5 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
                      >
                        Comp 30 days
                      </button>
                    </span>
                    <button
                      type="button"
                      disabled={actionBusy !== ""}
                      onClick={downloadUserData}
                      className="flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <Download className="h-3 w-3" /> Download data
                    </button>
                    <button
                      type="button"
                      disabled={actionBusy !== ""}
                      onClick={openPreview}
                      className="flex items-center gap-1.5 rounded-full border border-border px-3.5 py-1.5 text-[11px] font-semibold text-muted-foreground hover:text-foreground disabled:opacity-50"
                    >
                      <Eye className="h-3 w-3" /> Preview as user
                    </button>
                  </div>
                </div>

                {detail.recentPosts.length > 0 ? (
                  <div className="mt-5 border-t border-border pt-4">
                    <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                      Recent posts
                    </p>
                    <div className="mt-2 space-y-2">
                      {detail.recentPosts.map((post) => (
                        <div key={post.id} className="rounded-2xl border border-border bg-background p-3">
                          <p className="line-clamp-2 text-sm">{post.text || "Media post"}</p>
                          <p className="mt-1 text-[11px] text-muted-foreground">
                            {fmtDate(post.created_at)}
                            {post.community_id ? ` · ${post.community_id.replace(/-/g, " ")}` : ""}
                          </p>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                <div className="mt-5 border-t border-border pt-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.12em] text-destructive">
                    Danger zone
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    Permanently deletes this account and all of its data. Type their email to
                    confirm.
                  </p>
                  <div className="mt-2 flex gap-2">
                    <input
                      value={deleteConfirm}
                      onChange={(e) => setDeleteConfirm(e.target.value)}
                      placeholder={detail.user.email}
                      className="h-9 min-w-0 flex-1 rounded-full border border-border bg-background px-3.5 text-xs outline-none focus:border-destructive"
                    />
                    <button
                      type="button"
                      disabled={actionBusy !== "" || deleteConfirm !== detail.user.email}
                      onClick={deleteSelectedUser}
                      className="shrink-0 rounded-full bg-destructive px-4 py-1.5 text-[11px] font-semibold text-white disabled:opacity-40"
                    >
                      Delete account
                    </button>
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      ) : null}

      {previewPosts ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4" role="dialog" aria-label="User preview">
          <button
            type="button"
            aria-label="Close preview"
            className="absolute inset-0 bg-black/60"
            onClick={() => setPreviewPosts(null)}
          />
          <div className="relative max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-[2rem] border border-border bg-card p-5">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-semibold">
                Previewing {detail?.user.name} — read-only admin preview
              </p>
              <button
                type="button"
                onClick={() => setPreviewPosts(null)}
                aria-label="Close preview"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-secondary"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              This preview is logged in the audit trail. Actions you take stay on your own admin
              account.
            </p>
            <div className="mt-4 space-y-3">
              {previewPosts.length > 0 ? (
                previewPosts.map((post) => (
                  <div key={post.id} className="rounded-2xl border border-border bg-background p-4">
                    <p className="text-[11px] text-muted-foreground">
                      {fmtDate(post.created_at)}
                      {post.community_id ? ` · ${post.community_id.replace(/-/g, " ")}` : ""}
                      {typeof post.score === "number" ? ` · score ${post.score}` : ""}
                    </p>
                    <p className="mt-1.5 whitespace-pre-wrap text-sm leading-relaxed">
                      {post.body?.text || "Media post"}
                    </p>
                  </div>
                ))
              ) : (
                <p className="py-6 text-center text-sm text-muted-foreground">No posts yet.</p>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </MobileShell>
  );
}
