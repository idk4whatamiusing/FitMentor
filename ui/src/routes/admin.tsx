import { createFileRoute, Link, Outlet, useLocation, useNavigate } from "@tanstack/react-router";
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
import { fmtDate } from "@/components/admin-ui";
import { AdminDataContext, type AdminDataValue } from "@/components/admin-context";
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
  const [lockChallenge, setLockChallenge] = useState<string | null>(null);
  const [lockCode, setLockCode] = useState("");
  const [lockError, setLockError] = useState("");
  const [lockBusy, setLockBusy] = useState(false);
  useEffect(() => {
    try {
      const stored = localStorage.getItem("fitmentor.adminChallenge");
      if (stored) setLockChallenge(stored);
    } catch {
      // storage unavailable — TOTP step cannot be prefilled
    }
  }, []);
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
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (location.pathname === "/admin") {
      void navigate({ to: "/admin/overview", replace: true });
    }
  }, [location.pathname, navigate]);

  const submitUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    setLockError("");
    setLockBusy(true);
    try {
      const r = await unlockFn({ data: { username: lockUser.trim(), password: lockPass } });
      if (!r?.ok) {
        setLockError(r?.error ?? "Invalid username or password");
      } else if (r.requiresTotp && r.challenge) {
        const challenge = String(r.challenge);
        setLockChallenge(challenge);
        setLockCode("");
        setLockPass("");
        try {
          localStorage.setItem("fitmentor.adminChallenge", challenge);
        } catch {
          // storage unavailable — challenge stays in memory
        }
      } else {
        setUnlocked(true);
      }
    } catch {
      setLockError("Could not unlock admin");
    } finally {
      setLockBusy(false);
    }
  };

  const submitUnlockVerify = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lockChallenge) return;
    setLockError("");
    setLockBusy(true);
    try {
      const r = await unlockVerifyFn({
        data: { code: lockCode.trim(), challenge: lockChallenge },
      });
      if (r?.ok) {
        try {
          localStorage.removeItem("fitmentor.adminChallenge");
        } catch {
          // ignore
        }
        setLockChallenge(null);
        setLockCode("");
        setUnlocked(true);
      } else {
        setLockError(r?.error ?? "Invalid code");
      }
    } catch {
      setLockError("Could not verify the code");
    } finally {
      setLockBusy(false);
    }
  };

  const cancelTotpUnlock = () => {
    try {
      localStorage.removeItem("fitmentor.adminChallenge");
    } catch {
      // ignore
    }
    setLockChallenge(null);
    setLockCode("");
    setLockError("");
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

  const loadUsers = async (
    q: string,
    nextOffset: number,
    nextSort: string,
    nextPlan: string,
    nextKind: string,
  ) => {
    setUsersLoading(true);
    try {
      const data = await getUsers({
        data: {
          q,
          limit: PAGE_SIZE,
          offset: nextOffset,
          sort: nextSort,
          plan: nextPlan,
          kind: nextKind,
        },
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

  const reloadUsers = () => void loadUsers(appliedQuery, offset, sort, planFilter, kindFilter);

  const toggleBanRow = async (user: AdminUserRow) => {
    try {
      const res = await userAction({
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
      setLastUpdated(
        new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" }),
      );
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
      const res = await userAction({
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
      const res = await createBroadcastFn({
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

  if (unlocked === null) {
    return (
      <MobileShell wide bare>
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
      <MobileShell wide bare>
        <div className="flex min-h-[70vh] items-center justify-center px-5">
          {lockChallenge ? (
            <form
              onSubmit={submitUnlockVerify}
              className="w-full max-w-sm rounded-[2rem] border border-border bg-card p-6 sm:p-8"
            >
              <span className="inline-flex rounded-full bg-orange/15 p-3">
                <Shield className="h-5 w-5 text-orange" aria-hidden />
              </span>
              <h1 className="mt-4 text-xl font-semibold tracking-tight">Two-factor check</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                Enter the 6-digit code from your authenticator app to unlock admin.
              </p>
              <div className="mt-6 space-y-3">
                <label className="block">
                  <span className="label-micro text-muted-foreground">Authenticator code</span>
                  <input
                    value={lockCode}
                    onChange={(e) => setLockCode(e.target.value)}
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={6}
                    placeholder="123456"
                    className="mt-1.5 h-11 w-full rounded-xl border border-border bg-background px-3.5 text-center text-sm tracking-[0.2em] outline-none focus:border-orange"
                  />
                </label>
              </div>
              {lockError ? (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {lockError}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={lockBusy || lockCode.trim().length < 6}
                className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-orange text-sm font-semibold text-white disabled:pointer-events-none disabled:opacity-60"
              >
                {lockBusy ? <Loader className="h-4 w-4 animate-spin" /> : null}
                Verify code
              </button>
              <button
                type="button"
                onClick={cancelTotpUnlock}
                className="mt-3 w-full text-center text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                Start over
              </button>
            </form>
          ) : (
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
              {lockError ? (
                <p role="alert" className="mt-3 text-sm text-destructive">
                  {lockError}
                </p>
              ) : null}
              <button
                type="submit"
                disabled={lockBusy}
                className="mt-6 flex min-h-12 w-full items-center justify-center gap-2 rounded-full bg-orange text-sm font-semibold text-white disabled:pointer-events-none disabled:opacity-60"
              >
                {lockBusy ? <Loader className="h-4 w-4 animate-spin" /> : null}
                Unlock admin
              </button>
            </form>
          )}
        </div>
      </MobileShell>
    );
  }

  const ctx = {
    overview,
    loading,
    rangeDays,
    setRangeDays,
    lastUpdated,
    refreshAll,
    users,
    usersTotal,
    usersLoading,
    searchInput,
    setSearchInput,
    appliedQuery,
    setAppliedQuery,
    sort,
    setSort,
    planFilter,
    setPlanFilter,
    kindFilter,
    setKindFilter,
    offset,
    setOffset,
    loadUsers,
    setSelectedId,
    toggleBanRow,
    togglePersonalBlock,
    broadcasts,
    broadcastText,
    setBroadcastText,
    broadcastHours,
    setBroadcastHours,
    broadcastBusy,
    sendBroadcast,
    cancelBroadcast,
    auditRows,
    cleanupReport,
    confirmText,
    setConfirmText,
    cleanupBusy,
    previewCleanup,
    executeCleanup,
    chartMax,
    PAGE_SIZE,
  };

  return (
    <MobileShell wide bare>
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
                    ? "bg-orange text-white"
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

        <nav aria-label="Admin pages" className="mt-5 flex flex-wrap gap-1.5">
          {(
            [
              ["/admin/overview", "Overview"],
              ["/admin/traffic", "Traffic"],
              ["/admin/retention", "Retention"],
              ["/admin/revenue", "Revenue"],
              ["/admin/features", "Features"],
              ["/admin/community", "Community"],
              ["/admin/users", "Users"],
            ] as const
          ).map(([to, label]) => (
            <Link
              key={to}
              to={to}
              className={cn(
                "rounded-full px-4 py-2 text-xs font-semibold transition-colors",
                location.pathname.startsWith(to)
                  ? "bg-foreground text-background"
                  : "border border-border text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </Link>
          ))}
        </nav>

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
            <AdminDataContext.Provider value={ctx as unknown as AdminDataValue}>
              <Outlet />
            </AdminDataContext.Provider>
          </>
        )}
      </div>
      {detail ? (
        <div
          className="fixed inset-0 z-50 flex justify-end"
          role="dialog"
          aria-label={`User details for ${detail.user.name}`}
        >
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
                      <p className="text-[10px] uppercase tracking-[0.12em] text-muted-foreground">
                        {label}
                      </p>
                    </div>
                  ))}
                </div>

                {detail.subscription ? (
                  <p className="mt-3 text-xs text-muted-foreground">
                    Subscription: {detail.subscription.status} · renews{" "}
                    {fmtDate(detail.subscription.currentPeriodEnd)}
                    {detail.subscription.paymentMethod
                      ? ` · ${detail.subscription.paymentMethod}`
                      : ""}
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
                              className={cn(
                                "h-full rounded-full",
                                pct >= 90 ? "bg-red-500" : "bg-orange",
                              )}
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
                        <div
                          key={post.id}
                          className="rounded-2xl border border-border bg-background p-3"
                        >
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
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center p-4"
          role="dialog"
          aria-label="User preview"
        >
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
