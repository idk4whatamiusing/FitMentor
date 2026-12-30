import { createFileRoute, Link, redirect, useLocation, useNavigate } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { loadProfile, saveProfile, calcTargets, type Profile } from "@/utils/profile";
import { ensureToday, computeStreak, last7, saveLog, type DailyLog } from "@/utils/habits";
import { generateWorkoutPlan } from "@/utils/workouts";
import { readWorkoutPlan, todayWorkoutIndex } from "@/utils/workout-plan";
import { useServerFn } from "@tanstack/react-start";
import { proxyMe, proxyWorkoutPlan } from "@/services/api-proxy";
import { MobileShell } from "@/components/MobileShell";
import { DailyTimetable } from "@/components/DailyTimetable";
import {
  CoachPromptCard,
  FuelCard,
  HomeHeader,
  LoadCard,
  ReadinessCard,
  SleepCard,
  VerdictHero,
} from "@/components/home";
import { computeReadiness } from "@/utils/readiness";
import { SharePostDialog } from "@/components/SharePostDialog";
import { PaywallDialog, WELCOME_PAYWALL_KEY, storedPlanIntent } from "@/components/Paywall";
import { SecuritySetupDialog } from "@/components/SecuritySetup";
import { fetchPasskeys, fetchTotpStatus, useAuth } from "@/utils/oauth";
import {
  getPlanName,
  loadSubscription,
  saveSubscription,
  type PlanTier,
} from "@/utils/subscription";
import { fetchSubscription } from "@/services/sync";
import { toast } from "sonner";
import { isPlayBuild } from "@/utils/distribution";
import type { ShareCard } from "@/utils/community";
import { cn } from "@/utils/cn";

const ProgressPanel = lazy(() => import("@/components/ProgressPanel"));

export const Route = createFileRoute("/home")({
  beforeLoad: ({ location }) => {
    if (new URLSearchParams(location.searchStr).get("view") === "progress") {
      throw redirect({ to: "/home", hash: "progress", replace: true, statusCode: 308 });
    }
  },
  head: () => ({ meta: [{ title: "Home — FitMentor" }] }),
  component: HomePage,
});

function HomePage() {
  const hash = useLocation({ select: (location) => location.hash });
  const progress = hash === "progress";
  const navigate = useNavigate();

  // Settings used to be a dialog on this page; it now lives at /settings.
  useEffect(() => {
    if (hash === "settings") {
      void navigate({ to: "/settings", replace: true });
    }
  }, [hash, navigate]);

  return (
    <MobileShell wide>
      <div className="px-5 pt-5 lg:px-8 lg:pt-8">
        <nav aria-label="Home views" className="mx-auto max-w-md lg:max-w-4xl">
          <div className="inline-flex rounded-full border border-border bg-card p-1">
            {[
              { label: "Today", hash: "" },
              { label: "Progress", hash: "progress" },
            ].map(({ label, hash }) => {
              const active = progress === (hash === "progress");
              return (
                <Link
                  key={label}
                  to="/home"
                  hash={hash}
                  hashScrollIntoView={false}
                  aria-current={active ? "page" : undefined}
                  className={cn(
                    "rounded-full px-4 py-2 text-sm font-semibold transition-colors",
                    active
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {label}
                </Link>
              );
            })}
          </div>
        </nav>
      </div>
      {progress ? (
        <section id="progress" aria-label="Progress" className="scroll-mt-20">
          <Suspense
            fallback={<p className="px-5 py-8 text-sm text-muted-foreground">Loading progress…</p>}
          >
            <ProgressPanel />
          </Suspense>
        </section>
      ) : (
        <TodayPanel />
      )}
    </MobileShell>
  );
}

function TodayPanel() {
  const navigate = useNavigate();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [log, setLog] = useState<DailyLog | null>(null);
  const [streak, setStreak] = useState(0);
  const [week, setWeek] = useState<DailyLog[]>([]);
  const [apiPlan, setApiPlan] = useState<ReturnType<typeof generateWorkoutPlan>>([]);
  const [share, setShare] = useState<{ card: ShareCard; caption: string } | null>(null);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [securityOpen, setSecurityOpen] = useState(false);
  const welcomePendingRef = useRef(false);
  const authUser = useAuth();
  const [paywallTier, setPaywallTier] = useState<PlanTier | null>(null);
  const meFn = useServerFn(proxyMe);
  const workoutFn = useServerFn(proxyWorkoutPlan);

  useEffect(() => {
    workoutFn()
      .then((data) => setApiPlan(readWorkoutPlan(data)))
      .catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const init = async () => {
      let p = loadProfile();
      if (!p) {
        try {
          const data = (await meFn()) as { profile?: Profile | null; error?: string };
          if (data?.error) {
            navigate({ to: "/signin", replace: true });
            return;
          }
          const profile = data?.profile;
          if (profile && profile.name) {
            saveProfile(profile);
            p = profile;
          } else {
            navigate({ to: "/onboarding", replace: true });
            return;
          }
        } catch {
          navigate({ to: "/signin", replace: true });
          return;
        }
      }
      setProfile(p);
      setLog(ensureToday());
      setStreak(computeStreak());
      setWeek(last7());
      // First-run sequence: security setup prompt (once) → welcome paywall.
      let welcomePending = false;
      try {
        if (localStorage.getItem(WELCOME_PAYWALL_KEY) === "1") {
          localStorage.removeItem(WELCOME_PAYWALL_KEY);
          const sub = loadSubscription();
          const paid =
            sub && sub.tier !== "free" && new Date(sub.expiryDate) > new Date();
          welcomePending = !paid && !isPlayBuild;
        }
      } catch {
        // storage unavailable — prompts just won't auto-open
      }
      let needsSecurity = false;
      const subKey = authUser?.sub ?? "anon";
      try {
        if (localStorage.getItem(`fitmentor.securityPromptSeen.${subKey}`) !== "1") {
          const [ts, pk] = await Promise.all([
            fetchTotpStatus().catch(() => ({ enabled: false })),
            fetchPasskeys().catch(() => ({ passkeys: [] })),
          ]);
          needsSecurity = !ts.enabled && pk.passkeys.length === 0;
        }
      } catch {
        needsSecurity = false;
      }
      if (needsSecurity) {
        welcomePendingRef.current = welcomePending;
        setSecurityOpen(true);
      } else if (welcomePending) {
        setPaywallTier(storedPlanIntent() ?? "premium");
        setPaywallOpen(true);
      }
    };
    init();
    const onChange = () => {
      setProfile(loadProfile());
      setLog(ensureToday());
      setStreak(computeStreak());
      setWeek(last7());
    };
    window.addEventListener("fitmentor:logs", onChange);
    window.addEventListener("fitmentor:profile", onChange);
    return () => {
      window.removeEventListener("fitmentor:logs", onChange);
      window.removeEventListener("fitmentor:profile", onChange);
    };
  }, []);

  // Polar returns here after payment (?checkout=success) — poll until the
  // webhook lands and toast the activation (e.g. from the welcome paywall).
  const getSub = useServerFn(fetchSubscription);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    let attempts = 6;
    const poll = () => {
      getSub()
        .then((json: any) => {
          const srv = json?.data?.subscription;
          if (srv?.tier && srv.tier !== "free") {
            const now = new Date();
            saveSubscription({
              tier: srv.tier as PlanTier,
              startDate: now.toISOString(),
              expiryDate: srv.currentPeriodEnd || now.toISOString(),
              paymentMethod: "polar",
            });
            toast.success(`${getPlanName(srv.tier as PlanTier)} plan activated`);
          } else if (attempts > 0) {
            attempts -= 1;
            setTimeout(poll, 2000);
          } else {
            toast.message(
              "Payment received — refresh in a moment if your plan hasn't updated.",
            );
          }
        })
        .catch(() => {
          if (attempts > 0) {
            attempts -= 1;
            setTimeout(poll, 2000);
          }
        });
    };
    poll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!profile || !log || week.length === 0) {
    return (
      <div className="flex h-[60vh] items-center justify-center text-sm text-muted-foreground">
        Loading your day…
      </div>
    );
  }

  const t = calcTargets(profile);
  const plan = apiPlan.length > 0 ? apiPlan : generateWorkoutPlan(profile);
  const todayIdx = todayWorkoutIndex(plan.length);
  const todays = plan[todayIdx];
  const firstName = profile.name.trim().split(/\s+/)[0];
  const initial = firstName.charAt(0).toUpperCase();

  const yesterday = week[week.length - 2] ?? null;
  const hasYesterday =
    !!yesterday &&
    (yesterday.water > 0 ||
      yesterday.sleep > 0 ||
      yesterday.steps > 0 ||
      yesterday.proteinG > 0 ||
      yesterday.workoutDone);
  const readiness = computeReadiness(log, {
    proteinTarget: t.protein,
    trainedYesterday: hasYesterday && yesterday ? yesterday.workoutDone : null,
  });
  const readinessHistory = week.map((entry, index) => {
    const previous = index > 0 ? week[index - 1] : null;
    const hasPrevious =
      !!previous &&
      (previous.water > 0 ||
        previous.sleep > 0 ||
        previous.steps > 0 ||
        previous.proteinG > 0 ||
        previous.workoutDone);
    return computeReadiness(entry, {
      proteinTarget: t.protein,
      trainedYesterday: hasPrevious && previous ? previous.workoutDone : null,
    }).score;
  });
  const sessions = week.filter((entry) => entry.workoutDone).length;
  const workoutDays = week.map((entry) => entry.workoutDone);
  const sleepHistory = week.map((entry) => entry.sleep);
  const dayLabels = week.map((entry) =>
    new Date(`${entry.date}T00:00:00`).toLocaleDateString("en-IN", { weekday: "narrow" }),
  );

  const dateLabel = new Date()
    .toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })
    .toUpperCase();
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  function updateLog(patch: Partial<DailyLog>) {
    saveLog({ ...ensureToday(), ...patch });
  }

  const shareReadiness = () => {
    const hasScore = readiness.score !== null;
    setShare({
      card: {
        kind: "insight",
        title: hasScore ? `${readiness.verdict} today.` : "Today's check-in.",
        subtitle: hasScore
          ? `Readiness ${readiness.score}% from today's sleep, water, protein, and steps.`
          : "Readiness is derived from today's logs, never guessed.",
        stats: [
          { label: "Sleep", value: log.sleep > 0 ? `${log.sleep} h` : "—" },
          { label: "Protein", value: `${log.proteinG} g` },
          { label: "Water", value: `${log.water}/8` },
          { label: "Steps", value: log.steps > 0 ? log.steps.toLocaleString("en-IN") : "—" },
        ],
        date: dateLabel,
        footnote: "From today's logs",
      },
      caption: hasScore
        ? `Readiness ${readiness.score}% — ${readiness.verdict.toLowerCase()} today.`
        : "Today's check-in: sleep, water, protein, steps.",
    });
  };

  const scrollToFuel = () => {
    document.getElementById("home-fuel")?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  return (
    <>
      <div className="px-5 pb-4 pt-5 lg:px-8 lg:pt-8">
        <div className="mx-auto grid min-w-0 max-w-md gap-3.5 lg:max-w-6xl lg:grid-cols-2 lg:gap-4">
          <div className="min-w-0 lg:col-span-2">
            <HomeHeader
              date={dateLabel}
              name={firstName}
              initial={initial}
              streak={streak}
              greeting={greeting}
              avatarUrl={profile?.avatarUrl}
              onSettings={() => void navigate({ to: "/settings" })}
            />
          </div>

          <div className="min-w-0 lg:col-span-2">
            <VerdictHero
              verdict={readiness.verdict}
              title={todays.title}
              focus={`${todays.focus} · ${todays.exercises.length} moves`}
              meta="~45 min"
              done={log.workoutDone}
              sleep={log.sleep}
              protein={log.proteinG}
              water={log.water}
            />
          </div>

          <div className="min-w-0 lg:col-span-2">
            <DailyTimetable plan={plan} />
          </div>

          <div className="grid min-w-0 grid-cols-1 gap-3.5 min-[380px]:grid-cols-5 lg:col-span-2">
            <div className="min-w-0 min-[380px]:col-span-3">
              <ReadinessCard
                readiness={readiness}
                history={readinessHistory}
                onShare={shareReadiness}
                onLog={scrollToFuel}
              />
            </div>
            <div className="min-w-0 min-[380px]:col-span-2">
              <LoadCard sessions={sessions} target={profile.daysPerWeek} days={workoutDays} />
            </div>
          </div>

          <div id="home-fuel" className="min-w-0 scroll-mt-24">
            <FuelCard
              protein={log.proteinG}
              proteinTarget={t.protein}
              water={log.water}
              calories={t.calories}
              onWater={() => updateLog({ water: log.water + 1 })}
              onProtein={() => updateLog({ proteinG: log.proteinG + 20 })}
            />
          </div>

          <SleepCard
            hours={log.sleep}
            history={sleepHistory}
            labels={dayLabels}
            onLogSleep={(hours) => updateLog({ sleep: hours })}
          />

          <div className="min-w-0 lg:col-span-2">
            <CoachPromptCard />
          </div>
        </div>
      </div>

      {share ? (
        <SharePostDialog
          open
          onOpenChange={(open) => {
            if (!open) setShare(null);
          }}
          card={share.card}
          caption={share.caption}
        />
      ) : null}

      <SecuritySetupDialog
        open={securityOpen}
        onClose={() => {
          setSecurityOpen(false);
          try {
            localStorage.setItem(
              `fitmentor.securityPromptSeen.${authUser?.sub ?? "anon"}`,
              "1",
            );
          } catch {
            // storage unavailable — prompt may show again next launch
          }
          if (welcomePendingRef.current) {
            welcomePendingRef.current = false;
            setPaywallTier(storedPlanIntent() ?? "premium");
            setPaywallOpen(true);
          }
        }}
      />
      <PaywallDialog
        open={paywallOpen}
        source="welcome"
        preselected={paywallTier}
        onClose={() => {
          setPaywallOpen(false);
          setPaywallTier(null);
        }}
      />
    </>
  );
}
