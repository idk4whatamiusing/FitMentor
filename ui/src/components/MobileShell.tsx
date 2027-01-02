import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { Home, Dumbbell, Sparkles, Apple, Users } from "lucide-react";
import { type ReactNode, useCallback, useEffect } from "react";
import { toast } from "sonner";
import { cn } from "@/utils/cn";
import { Wordmark } from "@/components/editorial";
import { fetchLogRange, syncLocalLogs, upsertTodayLog } from "@/services/sync";
import { allLogs, ensureToday, mergeServerLogs, todayKey } from "@/utils/habits";
import { milestoneLabel, type MilestoneAward } from "@/utils/milestones";

const TABS = [
  { to: "/home", label: "Home", icon: Home },
  { to: "/train", label: "Train", icon: Dumbbell },
  { to: "/food", label: "Food", icon: Apple },
  { to: "/coach", label: "Coach", icon: Sparkles, accent: true },
  { to: "/community", label: "Community", icon: Users },
] as const;

function isActive(pathname: string, to: string) {
  return pathname === to || pathname.startsWith(`${to}/`);
}

let logsHydrated = false;

function daysAgo(days: number) {
  const date = new Date();
  date.setDate(date.getDate() - days);
  return date.toISOString().slice(0, 10);
}

export function MobileShell({
  children,
  wide,
  bare = false,
}: {
  children: ReactNode;
  wide?: boolean;
  /** Console-style pages (admin): no app header/dock chrome or log sync. */
  bare?: boolean;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const fetchRange = useServerFn(fetchLogRange);
  const syncLogs = useServerFn(syncLocalLogs);
  const upsertLog = useServerFn(upsertTodayLog);

  const announceAwards = useCallback(
    (awarded?: MilestoneAward[] | null) => {
      if (!awarded?.length) return;
      toast.success(`New milestone: ${milestoneLabel(awarded[0])}`, {
        description:
          awarded.length > 1
            ? `${awarded.length} new awards. Share them from Progress.`
            : "Share it from Progress whenever you're ready.",
        action: { label: "View", onClick: () => navigate({ to: "/home", hash: "progress" }) },
      });
    },
    [navigate],
  );

  useEffect(() => {
    if (bare || logsHydrated) return;
    logsHydrated = true;
    const local = allLogs();
    syncLogs({ data: { logs: local } })
      .then((result) => announceAwards(result?.awarded))
      .catch(() => null)
      .then(() => fetchRange({ data: { from: daysAgo(120), to: todayKey() } }))
      .then((remote) => mergeServerLogs(remote as Parameters<typeof mergeServerLogs>[0]))
      .catch(() => null);
  }, [bare, syncLogs, fetchRange, announceAwards]);

  useEffect(() => {
    if (bare) return;
    const syncToday = () => {
      const log = ensureToday();
      if (!log.water && !log.sleep && !log.steps && !log.proteinG && !log.workoutDone) return;
      upsertLog({ data: log })
        .then((result) => announceAwards(result?.awarded))
        .catch(() => undefined);
    };
    window.addEventListener("fitmentor:logs", syncToday);
    return () => window.removeEventListener("fitmentor:logs", syncToday);
  }, [bare, upsertLog, announceAwards]);

  return (
    <div className="relative min-h-screen bg-background text-foreground">
      {bare ? null : (
        <header className="sticky top-[env(safe-area-inset-top,0px)] z-40 bg-background/80 backdrop-blur-xl">
          <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-6 px-5 lg:h-16 lg:px-8">
            <Wordmark href="/home" />

            <nav className="hidden items-center gap-7 md:flex" aria-label="Primary">
              {TABS.map((tab) => {
                const active = isActive(pathname, tab.to);
                return (
                  <Link
                    key={tab.to}
                    to={tab.to}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "label-micro relative py-2 transition-colors",
                      active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
                    )}
                  >
                    {tab.label}
                    {active ? (
                      <span
                        className="absolute -bottom-0.5 left-0 h-0.5 w-full bg-orange"
                        aria-hidden
                      />
                    ) : null}
                  </Link>
                );
              })}
            </nav>
          </div>
        </header>
      )}

      <main
        id="main-content"
        tabIndex={-1}
        className={cn(
          "mx-auto w-full",
          wide ? "max-w-7xl" : "max-w-6xl",
          bare ? "pb-16" : "pb-28 md:pb-16",
        )}
      >
        {children}
      </main>

      {bare ? null : (
        <nav
          className="fixed inset-x-0 bottom-0 z-50 px-4 pb-[max(0.9rem,env(safe-area-inset-bottom))] md:hidden"
          aria-label="Primary"
        >
          <div className="mx-auto flex max-w-md items-center justify-between rounded-[1.9rem] bg-card/95 px-1.5 py-2 shadow-dock ring-1 ring-black/[0.04] backdrop-blur-xl dark:ring-white/[0.06]">
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = isActive(pathname, tab.to);
              const accent = "accent" in tab && tab.accent;
              return (
                <Link
                  key={tab.to}
                  to={tab.to}
                  aria-current={active ? "page" : undefined}
                  className="flex min-w-0 flex-1 flex-col items-center gap-1 py-0.5"
                >
                  <span
                    className={cn(
                      "flex h-9 w-9 items-center justify-center rounded-full transition-all",
                      active
                        ? accent
                          ? "bg-orange text-white"
                          : "bg-foreground text-background"
                        : "text-muted-foreground",
                    )}
                  >
                    <Icon className="h-[18px] w-[18px]" strokeWidth={1.9} />
                  </span>
                  <span
                    className={cn(
                      "text-[9px] font-semibold uppercase tracking-[0.04em] min-[360px]:tracking-[0.09em]",
                      active ? "text-foreground" : "text-muted-foreground/70",
                    )}
                  >
                    {tab.label}
                  </span>
                </Link>
              );
            })}
          </div>
        </nav>
      )}
    </div>
  );
}

export const AppShell = MobileShell;
