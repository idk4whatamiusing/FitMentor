import { Link } from "@tanstack/react-router";
import { Flame, Image as ImageIcon, Mic, Square, Video } from "lucide-react";
import { getPlanName, tierRank, type PlanTier, type Subscription } from "@/utils/subscription";
import { calcTargets, type Profile } from "@/utils/profile";
import { computeStreak, last7, loadLogs, todayKey } from "@/utils/habits";
import type { DailyLog } from "@fitmentor/shared";
import { cn } from "@/utils/cn";
import {
  COACH_TIPS,
  WINDOW_LABELS,
  windowResetLabel,
  type QuotaInfo,
  type QuotaWindow,
  type SessionListItem,
} from "./coach-shared";

export function CoachSidebarInfo({
  quota,
  pillSub,
  sessions,
  profile,
  weekLogsVersion,
  loading,
  uploading,
  recording,
  toggleRecording,
  onOpenPaywall,
}: {
  quota: QuotaInfo | null;
  pillSub: Subscription | null;
  sessions: SessionListItem[];
  profile: Profile | null;
  weekLogsVersion: number;
  loading: boolean;
  uploading: boolean;
  recording: boolean;
  toggleRecording: () => void | Promise<void>;
  onOpenPaywall: () => void;
}) {
  const setPaywallTier = (_tier: PlanTier | null) => undefined;
  const setPaywallOpen = (_open: boolean) => onOpenPaywall();
  const quotaPctRaw = quota && quota.limit > 0 ? (quota.used / quota.limit) * 100 : 0;
  const quotaPct = Math.min(100, Math.round(quotaPctRaw));
  const formatPct = (value: number) =>
    String(parseFloat(Math.max(0, Math.min(100, value)).toFixed(2)));
  const tightestWindow = quota?.windows?.length
    ? quota.windows.reduce((a, b) =>
        b.used / Math.max(1, b.limit) > a.used / Math.max(1, a.limit) ? b : a,
      )
    : null;
  const totalMessages = sessions.reduce((n, s) => n + s.messageCount, 0);
  const tipOfDay = COACH_TIPS[Math.floor(Date.now() / 86_400_000) % COACH_TIPS.length];
  void weekLogsVersion;
  const todayTargets = profile ? calcTargets(profile) : null;
  const todayLog = loadLogs()[todayKey()] ?? {
    date: todayKey(),
    water: 0,
    sleep: 0,
    steps: 0,
    proteinG: 0,
    workoutDone: false,
  };
  const weekLogs = last7();
  const weekWorkouts = weekLogs.filter((log) => log.workoutDone).length;
  const proteinPct = todayTargets
    ? Math.min(100, Math.round((todayLog.proteinG / Math.max(1, todayTargets.protein)) * 100))
    : 0;
  const sidebarInfo = (
    <div className="space-y-4">
      <section
        aria-label="AI usage today"
        className="rounded-2xl border border-border bg-background p-4"
      >
        <div className="flex items-center justify-between">
          <p className="label-micro text-muted-foreground">AI usage today</p>
          {quota?.tier ? (
            <button
              type="button"
              onClick={() => {
                setPaywallTier(null);
                setPaywallOpen(true);
              }}
              title="View plans"
              aria-label="View plans"
              className="rounded-full bg-orange px-2.5 py-0.5 text-[11px] font-semibold text-white transition-opacity hover:opacity-85"
            >
              {getPlanName(quota.tier as PlanTier)}
            </button>
          ) : null}
        </div>
        {quota ? (
          <>
            <p className="mt-2 text-2xl font-semibold" title={`${quota.used} / ${quota.limit}`}>
              {formatPct(quotaPctRaw)}%
              <span className="text-sm font-normal text-muted-foreground"> used</span>
            </p>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-secondary">
              <div
                className={`h-full rounded-full transition-all ${quotaPct >= 90 ? "bg-red-500" : "bg-orange"}`}
                style={{ width: `${quotaPct}%` }}
              />
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              {quotaPctRaw >= 100
                ? `Limit reached — ${tightestWindow ? windowResetLabel(tightestWindow) : "resets soon"}`
                : tightestWindow
                  ? `${formatPct(100 - (tightestWindow.used / Math.max(1, tightestWindow.limit)) * 100)}% left · ${windowResetLabel(tightestWindow)}`
                  : `${formatPct(100 - quotaPctRaw)}% left · resets midnight UTC`}
            </p>
            {quotaPctRaw >= 90 && quota?.tier !== "unlimited" ? (
              <button
                type="button"
                onClick={() => setPaywallOpen(true)}
                className="mt-3 inline-flex items-center rounded-full bg-orange px-4 py-1.5 text-[11px] font-semibold text-white transition-transform hover:-translate-y-0.5"
              >
                {quotaPctRaw >= 100 ? "Limit reached — view plans" : "Running low — view plans"}
              </button>
            ) : null}
            {(() => {
              if (!pillSub || pillSub.tier === "free" || pillSub.tier !== quota?.tier) return null;
              const ms = new Date(pillSub.expiryDate).getTime() - Date.now();
              if (ms <= 0 || ms > 3 * 86_400_000) return null;
              const days = Math.ceil(ms / 86_400_000);
              return (
                <p className="mt-2 text-[11px] font-medium text-orange">
                  {getPlanName(pillSub.tier)} ends in {days} day{days > 1 ? "s" : ""} — renew in
                  Settings → Manage or cancel billing
                </p>
              );
            })()}
            {quota.windows?.length ? (
              <div className="mt-3 space-y-2 border-t border-border pt-3">
                {quota.windows.map((w) => {
                  const pct = w.limit > 0 ? (w.used / w.limit) * 100 : 0;
                  return (
                    <div key={w.window}>
                      <div className="flex items-baseline justify-between text-[11px]">
                        <span className="font-medium">{WINDOW_LABELS[w.window] ?? w.window}</span>
                        <span className="text-muted-foreground">
                          {formatPct(pct)}% · {windowResetLabel(w)}
                        </span>
                      </div>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-secondary">
                        <div
                          className={`h-full rounded-full transition-all ${pct >= 90 ? "bg-red-500" : "bg-orange"}`}
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </>
        ) : (
          <p className="mt-2 text-sm text-muted-foreground">Usage unavailable right now.</p>
        )}
        <div className="mt-3 grid grid-cols-2 gap-2 border-t border-border pt-3 text-center">
          <div>
            <p className="text-base font-semibold">{sessions.length}</p>
            <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">Chats</p>
          </div>
          <div>
            <p className="text-base font-semibold">{totalMessages}</p>
            <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
              Messages
            </p>
          </div>
        </div>
      </section>

      <section
        aria-label="What your coach knows"
        className="rounded-2xl border border-border bg-background p-4"
      >
        <p className="text-sm font-semibold">Your coach knows</p>
        <ul className="mt-2 list-disc space-y-1.5 pl-5 text-sm leading-relaxed text-muted-foreground">
          <li>Your goal, diet, budget and training place</li>
          <li>Your recent workouts and meal logs</li>
          <li>Facts you mention — injuries, equipment, schedule</li>
        </ul>
      </section>

      <section
        aria-label="Today so far"
        className="rounded-2xl border border-border bg-background p-4"
      >
        <p className="text-sm font-semibold">Today so far</p>
        {profile && todayTargets ? (
          <>
            <div className="mt-3 flex items-baseline justify-between text-xs">
              <span className="text-muted-foreground">Protein</span>
              <span className="font-semibold">
                {todayLog.proteinG}g{" "}
                <span className="font-normal text-muted-foreground">/ {todayTargets.protein}g</span>
              </span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-secondary">
              <div
                className="h-full rounded-full bg-orange transition-all"
                style={{ width: `${proteinPct}%` }}
              />
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div>
                <p className="text-sm font-semibold">{todayLog.workoutDone ? "Done" : "Pending"}</p>
                <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                  Workout
                </p>
              </div>
              <div>
                <p className="text-sm font-semibold">{todayLog.water}</p>
                <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                  Water
                </p>
              </div>
              <div>
                <p className="text-sm font-semibold">{todayLog.steps.toLocaleString("en-IN")}</p>
                <p className="text-[11px] uppercase tracking-[0.12em] text-muted-foreground">
                  Steps
                </p>
              </div>
            </div>
            <div className="mt-3 flex gap-2 border-t border-border pt-3">
              <Link
                to="/food"
                className="flex-1 rounded-full border border-border py-1.5 text-center text-xs font-semibold transition-colors hover:border-foreground/30"
              >
                Log food
              </Link>
              <Link
                to="/train"
                className="flex-1 rounded-full bg-foreground py-1.5 text-center text-xs font-semibold text-background transition-opacity hover:opacity-85"
              >
                Today’s workout
              </Link>
            </div>
          </>
        ) : (
          <div className="mt-2">
            <p className="text-sm text-muted-foreground">Finish setup to see today’s targets.</p>
            <Link
              to="/onboarding"
              className="mt-2 inline-block text-xs font-semibold text-orange hover:underline"
            >
              Set up profile
            </Link>
          </div>
        )}
      </section>

      <section
        aria-label="Your week"
        className="rounded-2xl border border-border bg-background p-4"
      >
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold">Your week</p>
          <span className="flex items-center gap-1 text-xs font-semibold text-orange">
            <Flame className="h-3.5 w-3.5" /> {computeStreak()} day streak
          </span>
        </div>
        <div className="mt-3 flex items-center justify-between">
          {weekLogs.map((log) => {
            const dayLetter = "SMTWTFS"[new Date(`${log.date}T00:00:00`).getDay()];
            const isToday = log.date === todayKey();
            return (
              <span
                key={log.date}
                title={log.date}
                className={cn(
                  "flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-bold",
                  log.workoutDone
                    ? "bg-orange text-white"
                    : log.water >= 6 || log.proteinG > 0
                      ? "bg-secondary text-foreground"
                      : "border border-border text-muted-foreground",
                  isToday && "ring-2 ring-orange ring-offset-2 ring-offset-background",
                )}
              >
                {dayLetter}
              </span>
            );
          })}
        </div>
        <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
          {profile
            ? weekWorkouts >= profile.daysPerWeek
              ? `Plan complete: ${weekWorkouts} of ${profile.daysPerWeek} workouts done this week.`
              : todayLog.workoutDone
                ? `Today’s workout is done — ${weekWorkouts} of ${profile.daysPerWeek} this week.`
                : `${weekWorkouts} of ${profile.daysPerWeek} workouts this week. Today still counts.`
            : `${weekWorkouts} workout${weekWorkouts === 1 ? "" : "s"} in the last 7 days.`}
        </p>
      </section>

      <section
        aria-label="Coach tools"
        className="rounded-2xl border border-border bg-background p-4"
      >
        <p className="text-sm font-semibold">Coach tools</p>
        <div className="mt-2 grid gap-2">
          <button
            type="button"
            disabled={loading || uploading}
            onClick={() => document.getElementById("coach-attach-input")?.click()}
            className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5 disabled:opacity-50"
          >
            <ImageIcon className="h-4 w-4 shrink-0 text-orange" />
            Check a meal photo
          </button>
          <Link
            to="/train"
            className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5"
          >
            <Video className="h-4 w-4 shrink-0 text-orange" />
            Check exercise form
          </Link>
          <button
            type="button"
            disabled={loading}
            onClick={() => void toggleRecording()}
            className="flex items-center gap-2.5 rounded-xl border border-border bg-card px-3 py-2 text-left text-sm transition-colors hover:border-orange hover:bg-orange/5 disabled:opacity-50"
          >
            {recording ? (
              <Square className="h-4 w-4 shrink-0 text-orange" />
            ) : (
              <Mic className="h-4 w-4 shrink-0 text-orange" />
            )}
            {recording ? "Stop recording" : "Ask by voice note"}
          </button>
        </div>
      </section>

      <section
        aria-label="Tip of the day"
        className="rounded-2xl border border-border bg-background p-4"
      >
        <p className="label-micro text-muted-foreground">Tip of the day</p>
        <p className="mt-2 text-sm leading-relaxed">{tipOfDay}</p>
      </section>
    </div>
  );

  return sidebarInfo;
}
