import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import Lenis from "lenis";
import {
  motion,
  MotionConfig,
  useMotionValue,
  useMotionValueEvent,
  type MotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
import { Apple, ArrowRight, Check, Dumbbell, Flame, Play, Sparkles, X } from "lucide-react";
import { checkSession } from "@/utils/oauth";
import { isNative } from "@/utils/platform";
import { restoreSavedTheme } from "@/utils/theme";
import { PaywallDialog } from "@/components/Paywall";
import { fetchSubscription } from "@/services/sync";
import { recordLandingVisit } from "@/services/api-proxy";
import { getPlanName, saveSubscription, type PlanTier } from "@/utils/subscription";
import { toast } from "sonner";
import { useServerFn } from "@tanstack/react-start";
import {
  Pill,
  PrimaryLink,
  SectionLabel,
  Wordmark,
} from "@/components/editorial";
import { cn } from "@/utils/cn";
import gymImg from "@/assets/photos/gym-rack.jpg";
import communityImg from "@/assets/photos/community-class.jpg";
import heroImg from "@/assets/photos/train-ropes.jpg";
import trainImg from "@/assets/photos/train-ropes.jpg";
import fuelImg from "@/assets/photos/fuel-thali.jpg";
import coachImg from "@/assets/photos/coach-portrait.jpg";
import progressImg from "@/assets/photos/progress-track.jpg";

export const Route = createFileRoute("/")({
  // The native shell opens the app, not the marketing page.
  beforeLoad: () => {
    if (isNative()) throw redirect({ to: "/signin", replace: true });
  },
  head: () => ({
    meta: [
      { title: "FitMentor — Train like you mean it" },
      {
        name: "description",
        content:
          "Transform your body with personalized workouts, meals from your own kitchen, and an AI coach that keeps you consistent — anywhere in the world.",
      },
    ],
  }),
  component: Landing,
});

const EASE = [0.16, 1, 0.3, 1] as const;

/** Staggered entrance: children cascade instead of the block moving as one. */
const staggerContainer = {
  hidden: {},
  show: { transition: { staggerChildren: 0.09, delayChildren: 0.04 } },
};
const staggerItem = {
  hidden: { opacity: 0, y: 26 },
  show: { opacity: 1, y: 0, transition: { duration: 0.65, ease: EASE } },
};
/** Headline lines slide up inside an overflow mask, one beat at a time. */
const maskedLine = {
  hidden: { y: "115%" },
  show: { y: "0%", transition: { duration: 0.85, ease: EASE } },
};
const revealProps = {
  initial: "hidden",
  whileInView: "show",
  viewport: { once: true, margin: "-80px" },
} as const;

/** One headline line inside its mask (padding keeps descenders unclipped). */
function Mask({
  children,
  className,
  innerClassName,
}: {
  children: React.ReactNode;
  className?: string;
  innerClassName?: string;
}) {
  return (
    <span className={cn("block overflow-hidden pb-[0.12em] -mb-[0.12em]", className)}>
      <motion.span variants={maskedLine} className={cn("block", innerClassName)}>
        {children}
      </motion.span>
    </span>
  );
}

const useIsoLayoutEffect =
  typeof window !== "undefined" ? useLayoutEffect : useEffect;

/**
 * One giant block letter: an SVG glyph stretched to fill its cell edge to
 * edge, filled with this block's slice of the hero photo (pattern offset).
 */
function BlockLetterSVG({ ch, i, uid }: { ch: string; i: number; uid: string }) {
  const pid = `${uid}-slice-${i}`;
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      className="h-full w-full"
      aria-hidden="true"
    >
      <defs>
        <pattern
          id={pid}
          patternUnits="userSpaceOnUse"
          width="900"
          height="100"
          x={-i * 100}
          y="0"
        >
          <image
            href={heroImg}
            width="900"
            height="100"
            preserveAspectRatio="xMidYMid slice"
          />
        </pattern>
      </defs>
      <text
        x="50"
        y="54"
        textAnchor="middle"
        dominantBaseline="central"
        textLength="100"
        lengthAdjust="spacingAndGlyphs"
        fontSize="108"
        fontWeight={900}
        fontFamily="Onest, sans-serif"
        fill={`url(#${pid})`}
      >
        {ch}
      </text>
    </svg>
  );
}

/** Fixed stage letter: photo fill brightens as overall progress passes it. */
function StageLetter({
  ch,
  i,
  progress,
}: {
  ch: string;
  i: number;
  progress: MotionValue<number>;
}) {
  const opacity = useTransform(
    progress,
    [i / 9, Math.min(1, (i + 1) / 9)],
    [0.3, 1],
  );
  return (
    <div className="relative overflow-hidden border-r border-white/20 bg-[#0E1506]/95 shadow-[inset_0_0_44px_rgba(0,0,0,0.65)] last:border-r-0">
      <motion.div className="h-full w-full" style={{ opacity }}>
        <BlockLetterSVG ch={ch} i={i} uid="stage" />
      </motion.div>
    </div>
  );
}

/** Panel photo with sideways counter-drift inside its segment of the journey. */
function PanelPhoto({
  src,
  alt,
  index,
  progress,
}: {
  src: string;
  alt: string;
  index: number;
  progress: MotionValue<number>;
}) {
  const x = useTransform(
    progress,
    [Math.max(0, (index - 1) / 4), Math.min(1, (index + 1) / 4)],
    [36, -36],
  );
  return (
    <motion.img
      src={src}
      alt={alt}
      loading={index === 0 ? "eager" : "lazy"}
      decoding="async"
      style={{ x, scale: 1.15 }}
      className="absolute inset-0 h-full w-full object-cover will-change-transform"
    />
  );
}

/** Full-screen photo layer with a gentle scroll drift (ends cropped by scale). */
function ScenePhoto({ src, alt }: { src: string; alt: string }) {
  const ref = useRef<HTMLImageElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start end", "end start"],
  });
  const y = useTransform(scrollYProgress, [0, 1], [-34, 34]);
  return (
    <motion.img
      ref={ref}
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      style={reduce ? { scale: 1.12 } : { y, scale: 1.12 }}
      className="absolute inset-0 h-full w-full object-cover will-change-transform"
    />
  );
}

/**
 * One full-screen slide: its photo, its scrim, its text + features — all of
 * it swaps together as the reader scrolls from one scene to the next.
 */
function PhotoScene({
  id,
  photo,
  alt,
  sceneLabel,
  children,
}: {
  id: string;
  photo: string;
  alt: string;
  sceneLabel: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      className="relative flex min-h-svh scroll-mt-0 flex-col justify-end overflow-hidden bg-[#141A0B] text-white"
    >
      <ScenePhoto src={photo} alt={alt} />
      <div
        aria-hidden
        className="absolute inset-0 bg-gradient-to-t from-[#141A0B]/92 via-[#141A0B]/38 to-[#141A0B]/30"
      />
      <div
        aria-hidden
        className="absolute inset-0 bg-gradient-to-r from-[#141A0B]/55 via-transparent to-transparent"
      />
      <p className="absolute left-5 top-24 z-20 font-mono text-[10px] uppercase tracking-[0.22em] text-white/70 lg:left-8">
        {sceneLabel}
      </p>
      <div className="relative z-10 mx-auto w-full max-w-7xl px-5 pb-20 pt-44 lg:px-8 lg:pb-24">
        <motion.div
          {...revealProps}
          variants={staggerContainer}
          className="grid items-end gap-10 lg:grid-cols-2 lg:gap-16"
        >
          {children}
        </motion.div>
      </div>
    </section>
  );
}

function Landing() {
  const [loggedIn, setLoggedIn] = useState(false);
  const [paywallOpen, setPaywallOpen] = useState(false);
  const [platform, setPlatform] = useState<"web" | "android" | "ios">("web");
  const [dlBarDismissed, setDlBarDismissed] = useState(false);
  const androidUrl = import.meta.env.VITE_ANDROID_DOWNLOAD_URL as string | undefined;
  const iosUrl = import.meta.env.VITE_IOS_DOWNLOAD_URL as string | undefined;
  const downloadUrl = platform === "android" ? androidUrl : platform === "ios" ? iosUrl : undefined;
  const [paywallTier, setPaywallTier] = useState<PlanTier | null>(null);

  // Landing is always light: drop any dark class on mount (before paint),
  // restore the user's saved theme when leaving so the app is unaffected.
  useIsoLayoutEffect(() => {
    document.documentElement.classList.remove("dark");
    return () => {
      restoreSavedTheme();
    };
  }, []);

  // Hero depth: mouse tilt (desktop) + scroll drift, springs for smoothness.
  const heroRef = useRef<HTMLElement>(null);
  const lenisRef = useRef<Lenis | null>(null);
  const reduceMotion = useReducedMotion();
  const mouseX = useMotionValue(0);
  const mouseY = useMotionValue(0);
  const smoothX = useSpring(mouseX, { stiffness: 55, damping: 18, mass: 0.6 });
  const smoothY = useSpring(mouseY, { stiffness: 55, damping: 18, mass: 0.6 });
  const { scrollYProgress: heroScroll } = useScroll({
    target: heroRef,
    offset: ["start start", "end start"],
  });
  const photoScrollY = useTransform(heroScroll, [0, 1], [0, 90]);
  const photoX = useTransform(smoothX, (v) => v * -16);
  const photoY = useTransform(smoothY, (v) => v * -10);
  const headlineX = useTransform(smoothX, (v) => v * 10);
  const headlineY = useTransform(smoothY, (v) => v * 7);
  const ctaX = useTransform(smoothX, (v) => v * 18);
  const ctaY = useTransform(smoothY, (v) => v * 12);
  const tiltX = useTransform(smoothY, (v) => v * -2.5);
  const tiltY = useTransform(smoothX, (v) => v * 3);
  const onHeroMouse = (e: React.MouseEvent<HTMLElement>) => {
    if (reduceMotion) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    const r = e.currentTarget.getBoundingClientRect();
    mouseX.set((e.clientX - r.left) / r.width - 0.5);
    mouseY.set((e.clientY - r.top) / r.height - 0.5);
  };

  // Sideways stage: vertical scroll drives a horizontal track of 5 panels.
  const stageRef = useRef<HTMLElement>(null);
  const { scrollYProgress: stageProgress } = useScroll({
    target: stageRef,
    offset: ["start start", "end end"],
  });
  const smoothStage = useSpring(stageProgress, {
    stiffness: 120,
    damping: 30,
    mass: 0.35,
  });
  const trackX = useTransform(smoothStage, (v) =>
    `${Math.max(-400, Math.min(0, v * -400))}vw`,
  );
  const [activeScene, setActiveScene] = useState(0);
  useMotionValueEvent(smoothStage, "change", (v) => {
    setActiveScene(Math.min(4, Math.max(0, Math.round(v * 4))));
  });
  const scrollToScene = (idx: number) => {
    const el = stageRef.current;
    if (!el || reduceMotion) {
      const ids = ["train", "fuel", "coach"];
      document.getElementById(ids[idx])?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    const stageTop = el.getBoundingClientRect().top + window.scrollY;
    const top = stageTop + (idx / 4) * (el.offsetHeight - window.innerHeight);
    if (lenisRef.current) lenisRef.current.scrollTo(top, { duration: 1.4 });
    else window.scrollTo({ top, behavior: "smooth" });
  };

  useEffect(() => {
    checkSession().then((s) => setLoggedIn(s.ok));
    try {
      const utm = new URLSearchParams(window.location.search).get("utm_source");
      if (utm) localStorage.setItem("fitmentor.utmSource", utm.slice(0, 60));
      if (!sessionStorage.getItem("fitmentor.landingCounted")) {
        sessionStorage.setItem("fitmentor.landingCounted", "1");
        void recordLandingVisit({ data: { source: utm ?? undefined } }).catch(() => undefined);
      }
    } catch {
      // storage unavailable — attribution/analytics just stay blank
    }
    try {
      const ua = navigator.userAgent;
      const uaData = (navigator as any).userAgentData?.platform as string | undefined;
      if (/android/i.test(ua) || uaData?.toLowerCase() === "android") {
        setPlatform("android");
      } else if (
        /iphone|ipad|ipod/i.test(ua) ||
        uaData?.toLowerCase() === "ios" ||
        (uaData?.toLowerCase() === "macintel" && navigator.maxTouchPoints > 1)
      ) {
        setPlatform("ios");
      }
      setDlBarDismissed(sessionStorage.getItem("fitmentor.dlBarDismissed") === "1");
    } catch {
      // detection unavailable — desktop web experience
    }
  }, []);

  // Polar returns here after payment (?checkout=success) — poll until the
  // webhook lands, then reopen the popup showing the now-active plan.
  const getSub = useServerFn(fetchSubscription);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("checkout") !== "success") return;
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${window.location.hash}`,
    );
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
            setPaywallTier(srv.tier as PlanTier);
            setPaywallOpen(true);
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

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const lenis = new Lenis({ lerp: 0.08, smoothWheel: true });
    lenisRef.current = lenis;
    let raf = 0;
    const loop = (time: number) => {
      lenis.raf(time);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      lenis.destroy();
      lenisRef.current = null;
    };
  }, []);

  const startTo = loggedIn ? "/home" : "/signup";

  const trainContent = (
    <>
      <motion.div variants={staggerItem}>
        <motion.h2
          variants={staggerContainer}
          className="text-4xl font-semibold uppercase leading-[0.95] tracking-[-0.04em] sm:text-5xl lg:text-6xl"
        >
          <Mask>Carve the physique.</Mask>
          <Mask>Week by week.</Mask>
        </motion.h2>
        <motion.p variants={staggerItem} className="mt-5 max-w-md text-sm leading-relaxed text-white/75">
          Tell us your equipment, schedule, and experience. FitMentor builds the week around
          what you actually have — and adapts when life gets in the way.
        </motion.p>
      </motion.div>
      <motion.div variants={staggerContainer}>
        <motion.ul variants={staggerContainer} className="divide-y divide-white/15 border-y border-white/15">
          {[
            ["01", "Home or gym", "Dumbbells, bands, or a full floor. No 6 a.m. commute required."],
            ["02", "Adapts to missed days", "Skip a session and the plan reshuffles instead of guilt-tripping."],
            ["03", "Form-first cues", "Every move includes a setup note, tempo, and a simpler swap."],
          ].map(([n, title, body]) => (
            <motion.li variants={staggerItem} key={n} className="flex gap-5 py-4">
              <span className="label-micro pt-1 text-orange">{n}</span>
              <div>
                <p className="text-base font-semibold">{title}</p>
                <p className="mt-1 text-sm leading-relaxed text-white/70">{body}</p>
              </div>
            </motion.li>
          ))}
        </motion.ul>
        <motion.div variants={staggerContainer} className="mt-4 grid grid-cols-2 gap-4">
          {[
            ["Session length", "35", "min", "Typical day"],
            ["Equipment", "Minimal", "", "Dumbbells or bands"],
          ].map(([label, value, unit, hint]) => (
            <motion.div variants={staggerItem} key={label} className="rounded-3xl border border-white/15 bg-white/10 p-5 backdrop-blur">
              <p className="label-micro text-white/60">{label}</p>
              <p className="mt-3 text-3xl font-medium leading-none tabular-nums">
                {value}
                {unit ? <span className="ml-1 text-sm text-white/60">{unit}</span> : null}
              </p>
              <p className="mt-2 text-xs text-white/60">{hint}</p>
            </motion.div>
          ))}
        </motion.div>
      </motion.div>
    </>
  );

  const fuelContent = (
    <>
      <motion.div variants={staggerItem}>
        <motion.h2
          variants={staggerContainer}
          className="text-4xl font-semibold uppercase leading-[0.95] tracking-[-0.04em] sm:text-5xl lg:text-6xl"
        >
          <Mask>Fuel the body</Mask>
          <Mask>you're building.</Mask>
        </motion.h2>
        <motion.p variants={staggerItem} className="mt-5 max-w-md text-sm leading-relaxed text-white/75">
          No imported superfoods. Meals are built from local staples, your budget, and your
          protein target — with vegetarian and eggetarian options that still hit the number.
        </motion.p>
      </motion.div>
      <motion.div variants={staggerContainer}>
        <motion.div variants={staggerContainer} className="grid grid-cols-3 gap-3 sm:gap-4">
          {[
            ["148g", "Protein"],
            ["2,100", "kcal"],
            ["₹180", "per day"],
          ].map(([value, label]) => (
            <motion.div variants={staggerItem} key={label} className="rounded-2xl border border-white/15 bg-white/10 p-4 backdrop-blur">
              <p className="text-2xl font-medium tabular-nums sm:text-3xl">{value}</p>
              <p className="label-micro mt-2 text-white/60">{label}</p>
            </motion.div>
          ))}
        </motion.div>
        <motion.p variants={staggerItem} className="mt-3 text-[11px] text-white/60">
          Example targets for a 70 kg beginner. Your plan is calculated from your body and goal.
        </motion.p>
        <motion.div variants={staggerItem} className="mt-6">
          <PrimaryLink to={startTo} arrow="right" className="bg-white text-ink">
            Build my meal plan
          </PrimaryLink>
        </motion.div>
      </motion.div>
    </>
  );

  const coachContent = (
    <>
      <motion.div variants={staggerItem}>
        <motion.h2
          variants={staggerContainer}
          className="text-4xl font-semibold uppercase leading-[0.95] tracking-[-0.04em] sm:text-5xl lg:text-6xl"
        >
          <Mask>A coach that keeps</Mask>
          <Mask>you transforming.</Mask>
        </motion.h2>
        <motion.p variants={staggerItem} className="mt-5 max-w-md text-sm leading-relaxed text-white/75">
          The coach sees your profile, targets, and training history. Ask about a missed week, a
          sore knee, or what to eat before a late shift.
        </motion.p>
        <motion.ul variants={staggerContainer} className="mt-7 space-y-3">
          {[
            "Injury-aware substitutions",
            "Budget meals and local ingredients",
            "In your language, your call",
          ].map((item) => (
            <motion.li variants={staggerItem} key={item} className="flex items-center gap-3 text-sm text-white/85">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-orange text-white">
                <Check className="h-3.5 w-3.5" />
              </span>
              {item}
            </motion.li>
          ))}
        </motion.ul>
        <motion.div variants={staggerItem} className="mt-8">
          <Link
            to={loggedIn ? "/coach" : "/signup"}
            className="group inline-flex items-center gap-3 rounded-full bg-ink py-2 pl-6 pr-2 text-sm font-semibold text-cream transition-transform hover:-translate-y-0.5"
          >
            Ask the coach
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-orange text-white transition-transform group-hover:translate-x-0.5">
              <ArrowRight className="h-4 w-4" />
            </span>
          </Link>
        </motion.div>
      </motion.div>
      <motion.div variants={staggerItem}>
        <div className="rounded-3xl border border-white/15 bg-[#141A0B]/80 p-5 shadow-2xl backdrop-blur">
          <p className="label-micro text-[#FF7AB0]">FitMentor coach</p>
          <p className="mt-3 text-sm leading-relaxed text-white/90">
            "I missed three days. Should I restart the week?"
          </p>
          <div className="my-4 h-px bg-white/10" />
          <p className="text-sm leading-relaxed text-white/70">
            No. Keep the rotation and drop the missed sessions. Your next push day is today —
            start with the dumbbell press, leave two reps in reserve.
          </p>
          <div className="mt-4 flex items-center gap-2">
            <span className="h-1.5 w-1.5 rounded-full bg-orange" />
            <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-white/50">
              Using your week 2 plan
            </span>
          </div>
        </div>
      </motion.div>
    </>
  );

  const timetableContent = (
    <>
      <motion.div variants={staggerItem}>
        <motion.h2
          variants={staggerContainer}
          className="text-4xl font-semibold uppercase leading-[0.95] tracking-[-0.04em] sm:text-5xl lg:text-6xl"
        >
          <Mask>This is what transformation</Mask>
          <Mask>looks like, day to day.</Mask>
        </motion.h2>
        <motion.p variants={staggerItem} className="mt-5 max-w-md text-sm leading-relaxed text-white/75">
          See your workout and meal plan on one timetable, with suggested times for each.
        </motion.p>
        <motion.div variants={staggerItem} className="mt-7">
          <PrimaryLink to={loggedIn ? "/train" : "/signup"} arrow="right" className="bg-white text-ink">
            {loggedIn ? "Open Train" : "Start free"}
          </PrimaryLink>
        </motion.div>
      </motion.div>
      <motion.div variants={staggerItem} className="overflow-hidden rounded-[2rem] border border-white/20 bg-[#FBFAF6]/95 text-ink shadow-2xl">
        <img
          src={trainImg}
          alt="Athlete training with battle ropes"
          loading="lazy"
          decoding="async"
          className="aspect-[3/1] w-full object-cover"
        />
        <div className="space-y-2 p-5">
          <p className="text-sm font-medium text-ink/60">Sample timetable</p>
          {[
            ["08:00", "Breakfast", "bg-secondary"],
            ["18:00", "Full-body strength", "bg-orange/15"],
            ["20:00", "Dinner", "bg-secondary"],
          ].map(([time, label, tone]) => (
            <div key={time} className="flex items-center gap-4 text-sm">
              <time dateTime={time} className="w-12 shrink-0 font-semibold tabular-nums text-ink/50">
                {time}
              </time>
              <p className={cn("flex-1 rounded-xl px-4 py-3 font-medium shadow-sm ring-1 ring-black/5", tone)}>{label}</p>
            </div>
          ))}
        </div>
      </motion.div>
    </>
  );

  const progressContent = (
    <>
      <motion.div variants={staggerItem}>
        <motion.h2
          variants={staggerContainer}
          className="text-4xl font-semibold uppercase leading-[0.95] tracking-[-0.04em] sm:text-5xl lg:text-6xl"
        >
          <Mask>Proof you're</Mask>
          <Mask>becoming different.</Mask>
        </motion.h2>
        <motion.p variants={staggerItem} className="mt-5 max-w-md text-sm leading-relaxed text-white/75">
          Water, steps, protein, workouts, streaks. One place, no spreadsheet. Build it, then
          keep it — when life gets busy, your plan adapts so the progress you make doesn't
          evaporate. Export a clean report when you want to show your progress to a trainer.
        </motion.p>
        <motion.div variants={staggerItem} className="mt-7">
          <PrimaryLink to={startTo} arrow="right" className="bg-white text-ink">
            Track my first week
          </PrimaryLink>
        </motion.div>
      </motion.div>
      <motion.div variants={staggerContainer}>
        <motion.div variants={staggerItem} className="rounded-3xl border border-white/15 bg-white/10 p-6 backdrop-blur">
          <p className="label-micro text-white/60">Current streak</p>
          <p className="mt-3 text-6xl font-semibold leading-none tabular-nums">
            12<span className="ml-2 text-2xl font-medium text-white/60">days</span>
          </p>
          <p className="mt-2 text-sm text-white/70">Habit, not motivation</p>
        </motion.div>
        <motion.div variants={staggerItem} className="mt-4 flex flex-wrap gap-3">
          <Pill tone="cream">
            <Flame className="h-3 w-3 text-orange" /> Streaks
          </Pill>
          <Pill tone="cream">
            <Dumbbell className="h-3 w-3 text-orange" /> Completions
          </Pill>
          <Pill tone="cream">
            <Sparkles className="h-3 w-3 text-orange" /> AI insights
          </Pill>
        </motion.div>
      </motion.div>
    </>
  );

  const panels = [
    { id: "train", photo: gymImg, alt: "Strength training equipment", label: "01 — Train", content: trainContent },
    { id: "fuel", photo: fuelImg, alt: "A home-cooked meal spread", label: "02 — Fuel", content: fuelContent },
    { id: "coach", photo: coachImg, alt: "Athlete training with free weights", label: "03 — Coach", content: coachContent },
    { id: "timetable", photo: communityImg, alt: "A group training together", label: "04 — Timetable", content: timetableContent },
    { id: "progress", photo: progressImg, alt: "Runners on a track", label: "05 — Progress", content: progressContent },
  ];

  return (
    <MotionConfig reducedMotion="user">
    <div className="landing-bg relative min-h-screen text-ink [color-scheme:light]">
      <div aria-hidden className="grain-overlay" />
      <header className="absolute inset-x-0 top-0 z-50 text-white">
        <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-5 lg:px-8">
          <Wordmark href="/" />
          <nav className="hidden items-center gap-8 md:flex" aria-label="Sections">
            {[
              ["Train", 0],
              ["Fuel", 1],
              ["Coach", 2],
            ].map(([label, idx]) => (
              <button
                key={label}
                type="button"
                onClick={() => scrollToScene(idx as number)}
                className="label-micro text-white/85 transition-colors hover:text-white"
              >
                {label}
              </button>
            ))}
            <button
              type="button"
              onClick={() => {
                setPaywallTier("premium");
                setPaywallOpen(true);
              }}
              className="label-micro text-white/85 transition-colors hover:text-white"
            >
              Pricing
            </button>
          </nav>
          <div className="flex items-center gap-2">
            <Link
              to={startTo}
              className="hidden min-h-11 items-center rounded-full border border-white/70 px-5 text-xs font-semibold text-white transition-colors hover:bg-white hover:text-ink sm:inline-flex"
            >
              {loggedIn ? "Open app" : "Start free"}
            </Link>
            <Link
              to={startTo}
              className="inline-flex min-h-11 items-center rounded-full bg-white px-4 text-xs font-semibold text-ink sm:hidden"
            >
              {loggedIn ? "Open" : "Start"}
            </Link>
          </div>
        </div>
      </header>

      {/* Hero */}
      <section ref={heroRef} onMouseMove={onHeroMouse} className="relative flex min-h-svh flex-col justify-end overflow-hidden bg-slate-500 text-white">
        <motion.div
          className="absolute inset-0"
          style={reduceMotion ? undefined : { y: photoScrollY }}
          aria-hidden="true"
        >
          <motion.img
            src={heroImg}
            alt="Athlete training on a Pilates reformer"
            fetchPriority="high"
            style={
              reduceMotion
                ? undefined
                : { x: photoX, y: photoY, scale: 1.12 }
            }
            className="absolute inset-0 h-full w-full object-cover object-[62%_center] will-change-transform"
          />
        </motion.div>
        <div
          className="absolute inset-0 bg-gradient-to-b from-[#141A0B]/50 via-[#141A0B]/20 to-[#141A0B]/85"
          aria-hidden="true"
        />
        <div
          className="pointer-events-none absolute inset-0 hidden lg:grid lg:grid-cols-3"
          aria-hidden="true"
        >
          <span className="border-r border-white/15" />
          <span className="border-r border-white/15" />
          <span />
        </div>
        <motion.div
          initial="hidden"
          animate="show"
          variants={staggerContainer}
          style={
            reduceMotion
              ? undefined
              : { rotateX: tiltX, rotateY: tiltY, transformPerspective: 1200 }
          }
          className="relative z-20 mx-auto grid w-full max-w-[1600px] flex-1 items-end gap-10 px-5 pb-[calc(max(25svh,140px)+72px)] pt-32 sm:px-8 lg:grid-cols-2 lg:gap-16 lg:px-12"
        >
          {/* Headline — left */}
          <div>
            <motion.p
              variants={staggerItem}
              className="text-xs font-semibold uppercase tracking-[0.22em] text-white/90"
            >
              Personal fitness coaching · Worldwide
            </motion.p>
            <motion.div
              style={reduceMotion ? undefined : { x: headlineX, y: headlineY }}
              className="mt-6"
            >
              <motion.h1
                variants={staggerContainer}
                className="max-w-full text-balance text-[clamp(2.9rem,6.5vw,6.75rem)] font-medium uppercase leading-[0.92] tracking-[-0.05em]"
              >
                <Mask>Train like a god.</Mask>
                <Mask innerClassName="bg-gradient-to-r from-[#D81B7A] to-[#FF7AB0] bg-clip-text text-transparent">
                  Eat like a human.
                </Mask>
              </motion.h1>
            </motion.div>
          </div>

          {/* Copy + actions — right */}
          <motion.div
            variants={staggerItem}
            style={reduceMotion ? undefined : { x: ctaX, y: ctaY }}
            className="max-w-md justify-self-start lg:justify-self-end"
          >
            <p className="text-lg leading-snug text-white sm:text-2xl">
              Personalized workouts, meals from your own kitchen, and a coach that keeps you
              consistent — so the body you build actually stays.
            </p>
            <div className="mt-7 flex flex-col items-start gap-3">
              <Link
                to={startTo}
                className="inline-flex min-h-14 items-center gap-5 rounded-full bg-white py-2 pl-7 pr-2 text-sm font-semibold uppercase tracking-wide text-ink transition-transform hover:scale-[1.03] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                {loggedIn ? "Open app" : "Get started"}
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-ink text-white">
                  <ArrowRight className="h-5 w-5" />
                </span>
              </Link>
              {downloadUrl ? (
                <a
                  href={downloadUrl}
                  className="inline-flex min-h-11 items-center gap-2.5 rounded-full border border-white/60 px-5 text-sm font-semibold text-white backdrop-blur transition-colors hover:bg-white hover:text-ink"
                >
                  {platform === "ios" ? (
                    <Apple className="h-4 w-4" />
                  ) : (
                    <Play className="h-4 w-4" />
                  )}
                  Download for {platform === "ios" ? "iOS" : "Android"}
                </a>
              ) : null}
            </div>
          </motion.div>
        </motion.div>

        {/* Tiny mono project details, just above the letter blocks */}
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ delay: 1.7, duration: 0.6 }}
          className="absolute inset-x-0 z-20 flex items-center justify-between gap-4 px-5 font-mono text-[10px] uppercase tracking-[0.18em] text-white/75 [text-shadow:0_1px_8px_rgba(0,0,0,0.5)] lg:px-8"
          style={{ bottom: "calc(max(25svh, 140px) + 12px)" }}
        >
          <span>FitMentor® — Transformation coaching system</span>
          <span className="hidden md:inline">Est. 2026 · Train — Fuel — Coach — Become</span>
          <span>Scroll ↓</span>
        </motion.div>

        {/* FITMENTOR letter blocks: photo cut through the glyphs */}
        <div
          aria-hidden
          className="absolute inset-x-0 bottom-0 z-10 grid h-[25svh] min-h-[140px] grid-cols-9"
        >
          {"FITMENTOR".split("").map((ch, i) => (
            <motion.div
              key={i}
              initial={{ y: "100%" }}
              animate={{ y: "0%" }}
              transition={{ delay: 1 + i * 0.08, duration: 0.7, ease: EASE }}
              className="relative overflow-hidden border-r border-white/20 bg-[#0E1506]/95 shadow-[inset_0_0_44px_rgba(0,0,0,0.65)] last:border-r-0"
            >
              <BlockLetterSVG ch={ch} i={i} uid="hero" />
            </motion.div>
          ))}
        </div>
      </section>

      {/* Sideways photo stage: vertical scroll drives panels sideways.
          Reduced motion falls back to stacked full-screen sections. */}
      {reduceMotion ? (
        <>
          {panels.map((panel) => (
            <PhotoScene
              key={panel.id}
              id={panel.id}
              photo={panel.photo}
              alt={panel.alt}
              sceneLabel={panel.label}
            >
              {panel.content}
            </PhotoScene>
          ))}
        </>
      ) : (
        <section
          ref={stageRef}
          aria-label="FitMentor scenes"
          className="relative h-[500svh] bg-[#141A0B]"
        >
          <div className="sticky top-0 h-svh overflow-hidden">
            <motion.div className="flex h-full w-[500vw]" style={{ x: trackX }}>
              {panels.map((panel, i) => (
                <div
                  key={panel.id}
                  id={panel.id}
                  className="relative h-full w-screen shrink-0 overflow-hidden"
                >
                  <PanelPhoto
                    src={panel.photo}
                    alt={panel.alt}
                    index={i}
                    progress={smoothStage}
                  />
                  <div
                    aria-hidden
                    className="absolute inset-0 bg-gradient-to-t from-[#141A0B]/92 via-[#141A0B]/38 to-[#141A0B]/30"
                  />
                  <div
                    aria-hidden
                    className="absolute inset-0 bg-gradient-to-r from-[#141A0B]/55 via-transparent to-transparent"
                  />
                  <p className="absolute left-5 top-24 z-20 font-mono text-[10px] uppercase tracking-[0.22em] text-white/70 lg:left-8">
                    {panel.label}
                  </p>
                  <div className="relative z-10 mx-auto flex h-full w-full max-w-7xl flex-col justify-end px-5 pb-[calc(max(25svh,140px)+64px)] pt-28 lg:px-8">
                    <motion.div
                      initial="hidden"
                      animate={activeScene === i ? "show" : "hidden"}
                      variants={staggerContainer}
                      className="grid items-end gap-10 lg:grid-cols-2 lg:gap-16"
                    >
                      {panel.content}
                    </motion.div>
                  </div>
                </div>
              ))}
            </motion.div>

            {/* Progress hairline */}
            <motion.div
              aria-hidden
              className="absolute left-0 top-0 z-30 h-[3px] w-full origin-left bg-orange"
              style={{ scaleX: smoothStage }}
            />

            {/* Mono scene line above the fixed blocks */}
            <div
              className="absolute inset-x-0 z-30 flex items-center justify-between gap-4 px-5 font-mono text-[10px] uppercase tracking-[0.18em] text-white/75 lg:px-8"
              style={{ bottom: "calc(max(25svh, 140px) + 12px)" }}
            >
              <span>{panels[activeScene].label}</span>
              <span className="hidden md:inline">Keep scrolling →</span>
              <span>
                {String(activeScene + 1).padStart(2, "0")} / 05
              </span>
            </div>

            {/* Fixed FITMENTOR blocks: letters fill with overall progress */}
            <div
              aria-hidden
              className="absolute inset-x-0 bottom-0 z-30 grid h-[25svh] min-h-[140px] grid-cols-9"
            >
              {"FITMENTOR".split("").map((ch, i) => (
                <StageLetter key={i} ch={ch} i={i} progress={smoothStage} />
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Pricing — soft light card on the continuous background; full paywall lives in the popup */}
      <section id="pricing" className="scroll-mt-20 px-5 py-16 lg:px-8 lg:py-24">
        <div className="relative mx-auto max-w-7xl overflow-hidden rounded-[2.5rem] bg-[#FBFAF6]/85 px-6 py-16 text-center text-ink shadow-[0_30px_70px_-30px_rgba(216,27,122,0.30)] ring-1 ring-ink/5 backdrop-blur sm:px-12 lg:py-20">
          <div aria-hidden className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-orange/20 blur-3xl" />
          <div aria-hidden className="pointer-events-none absolute -bottom-32 -left-24 h-72 w-72 rounded-full bg-orange/10 blur-3xl" />
          <motion.div {...revealProps} variants={staggerContainer} className="relative">
            <motion.div variants={staggerItem}>
              <SectionLabel className="justify-center text-ink/55">Plans</SectionLabel>
            </motion.div>
            <motion.h2
              variants={staggerContainer}
              className="mx-auto mt-5 max-w-2xl text-balance text-4xl font-semibold uppercase leading-[0.95] tracking-[-0.04em] sm:text-5xl lg:text-6xl"
            >
              <Mask>Simple plans from</Mask>
              <Mask>₹99/month.</Mask>
            </motion.h2>
            <motion.p
              variants={staggerItem}
              className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-ink/65"
            >
              Start free. Upgrade when it sticks — cancel anytime.
            </motion.p>
            <motion.div
              variants={staggerItem}
              className="mt-8 flex flex-wrap items-center justify-center gap-3"
            >
              <Link
                to={startTo}
                className="inline-flex min-h-12 items-center gap-3 rounded-full bg-orange px-7 text-sm font-semibold text-white transition-transform hover:-translate-y-0.5"
              >
                Start free
              </Link>
              <button
                type="button"
                onClick={() => {
                  setPaywallTier("premium");
                  setPaywallOpen(true);
                }}
                className="inline-flex min-h-12 items-center gap-2 rounded-full border border-ink/25 px-7 text-sm font-semibold text-ink transition-colors hover:bg-ink hover:text-cream"
              >
                View plans
              </button>
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* Footer */}
      <footer className="overflow-hidden border-t border-ink/10 px-5 pb-8 pt-16 text-ink lg:px-8">
        <div className="mx-auto max-w-7xl">
          <div className="flex flex-col justify-between gap-10 border-b border-ink/10 pb-10 sm:flex-row">
            <div>
              <Wordmark className="text-ink" />
              <p className="mt-4 max-w-xs text-sm leading-relaxed text-ink/60">
                Fitness coaching that fits home kitchens, small gyms, and busy weeks — everywhere.
              </p>
            </div>
            <div className="grid grid-cols-2 gap-10 sm:gap-16">
              <div>
                <p className="label-micro text-ink/50">Product</p>
                <ul className="mt-4 space-y-2 text-sm text-ink/70">
                  <li>
                    <a href="#train" className="hover:text-ink">
                      Training
                    </a>
                  </li>
                  <li>
                    <a href="#fuel" className="hover:text-ink">
                      Nutrition
                    </a>
                  </li>
                  <li>
                    <a href="#coach" className="hover:text-ink">
                      Coach
                    </a>
                  </li>
                  <li>
                    <button
                      type="button"
                      onClick={() => {
                        setPaywallTier("premium");
                        setPaywallOpen(true);
                      }}
                      className="hover:text-ink"
                    >
                      Pricing
                    </button>
                  </li>
                </ul>
              </div>
              <div>
                <p className="label-micro text-ink/50">Account</p>
                <ul className="mt-4 space-y-2 text-sm text-ink/70">
                  <li>
                    <Link to={startTo} className="hover:text-ink">
                      {loggedIn ? "Dashboard" : "Create account"}
                    </Link>
                  </li>
                  <li>
                    <Link to="/signin" className="hover:text-ink">
                      Sign in
                    </Link>
                  </li>
                </ul>
              </div>
            </div>
          </div>
          <div aria-hidden className="pointer-events-none mt-10 select-none text-center font-wordmark text-[13vw] font-bold leading-none text-ink/5">
            FITMENTOR
          </div>
          <div className="flex flex-col justify-between gap-3 border-t border-ink/10 pt-6 text-[11px] text-ink/50 sm:flex-row">
            <p>© {new Date().getFullYear()} FitMentor. All rights reserved.</p>
            <p>Train · Fuel · Recover · Repeat</p>
          </div>
        </div>
      </footer>

      {downloadUrl && !dlBarDismissed ? (
        <div className="fixed inset-x-3 bottom-3 z-40 flex items-center gap-3 rounded-full border border-ink/10 bg-white/95 py-2.5 pl-5 pr-2.5 text-ink shadow-xl backdrop-blur sm:inset-x-auto sm:right-5 sm:bottom-5">
          <p className="flex-1 text-sm font-semibold">Get the FitMentor app</p>
          <a
            href={downloadUrl}
            className="inline-flex min-h-10 items-center gap-2 rounded-full bg-orange px-4 text-sm font-semibold text-white"
          >
            {platform === "ios" ? <Apple className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            Download
          </a>
          <button
            type="button"
            aria-label="Dismiss download bar"
            onClick={() => {
              setDlBarDismissed(true);
              try {
                sessionStorage.setItem("fitmentor.dlBarDismissed", "1");
              } catch {
                // storage unavailable
              }
            }}
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-ink/60 transition-colors hover:bg-ink/5 hover:text-ink"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}

      <PaywallDialog
        open={paywallOpen}
        preselected={paywallTier}
        onClose={() => {
          setPaywallOpen(false);
          setPaywallTier(null);
        }}
      />
    </div>
    </MotionConfig>
  );
}
