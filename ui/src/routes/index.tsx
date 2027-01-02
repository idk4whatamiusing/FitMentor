import { createFileRoute, Link, redirect } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  motion,
  MotionConfig,
  useMotionValue,
  useReducedMotion,
  useScroll,
  useSpring,
  useTransform,
} from "framer-motion";
import { Apple, ArrowRight, Check, Dumbbell, Flame, Play, Sparkles, X } from "lucide-react";
import { checkSession } from "@/utils/oauth";
import { isNative } from "@/utils/platform";
import { restoreSavedTheme } from "@/utils/theme";
import type { PlanTier } from "@/utils/subscription";
import { FAQ_STRUCTURED_DATA, LANDING_STRUCTURED_DATA, OG_IMAGE_URL, pageHead } from "@/utils/seo";
import { Pill, PrimaryLink, SectionLabel, Wordmark } from "@/components/editorial";
import { cn } from "@/utils/cn";
import gymImg from "@/assets/photos/gym-rack.webp";
import communityImg from "@/assets/photos/community-class.webp";
import heroImg from "@/assets/photos/hero-ropes-bright.webp";
import trainImg from "@/assets/photos/train-ropes.webp";
import fuelImg from "@/assets/photos/fuel-thali.webp";
import coachImg from "@/assets/photos/coach-portrait.webp";
import progressImg from "@/assets/photos/progress-track.webp";

// The pricing modal pulls in checkout/sync code; load it only when opened.
const PaywallDialog = lazy(() =>
  import("@/components/Paywall").then((module) => ({ default: module.PaywallDialog })),
);

export const Route = createFileRoute("/")({
  // The native shell opens the app, not the marketing page.
  beforeLoad: () => {
    if (isNative()) throw redirect({ to: "/signin", replace: true });
  },
  head: () => {
    const seo = pageHead({
      title: "FitMentor — Train like you mean it",
      description:
        "Transform your body with personalized workouts, meals from your own kitchen, and an AI coach that keeps you consistent — anywhere in the world.",
      path: "/",
      image: OG_IMAGE_URL,
      structuredData: [LANDING_STRUCTURED_DATA, FAQ_STRUCTURED_DATA],
    });
    return {
      meta: seo.meta,
      links: seo.links,
      scripts: seo.scripts,
    };
  },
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

const useIsoLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

function StackCard({
  id,
  style,
  children,
}: {
  id: string;
  style?: React.CSSProperties;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const reduce = useReducedMotion();
  const { scrollYProgress } = useScroll({
    target: ref,
    offset: ["start start", "end start"],
  });
  const scale = useTransform(scrollYProgress, [0, 1], [1, 0.96]);
  const shade = useTransform(scrollYProgress, [0, 1], [0, 0.35]);
  const backgroundColor = useTransform(shade, (v) => `rgba(0,0,0,${v})`);
  return (
    <div
      ref={ref}
      id={id}
      style={style}
      className="sticky top-0 flex h-svh flex-col overflow-hidden rounded-t-[2rem] bg-[#141A0B] text-white shadow-[0_-18px_50px_rgba(0,0,0,0.45)]"
    >
      <motion.div style={reduce ? undefined : { scale }} className="absolute inset-0 origin-center">
        {children}
      </motion.div>
      <motion.div
        aria-hidden
        style={reduce ? undefined : { backgroundColor }}
        className="pointer-events-none absolute inset-0"
      />
    </div>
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

  const startTo = loggedIn ? "/home" : "/signup";

  const trainContent = (
    <>
      <motion.div variants={staggerItem}>
        <motion.h2
          variants={staggerContainer}
          className="text-white text-3xl font-semibold uppercase leading-[0.98] tracking-[-0.04em] sm:text-5xl sm:leading-[0.95] lg:text-6xl"
        >
          <Mask>Carve the physique.</Mask>
          <Mask>Week by week.</Mask>
        </motion.h2>
        <motion.p
          variants={staggerItem}
          className="mt-5 max-w-md text-sm leading-relaxed text-white/75"
        >
          Tell us your equipment, schedule, and experience. FitMentor builds the week around what
          you actually have — and adapts when life gets in the way.
        </motion.p>
      </motion.div>
      <motion.div
        variants={staggerContainer}
        className="w-full min-w-0 max-w-full justify-self-stretch lg:max-w-[560px] lg:justify-self-end"
      >
        <motion.ul
          variants={staggerContainer}
          className="divide-y divide-white/15 border-y border-white/15"
        >
          {[
            ["01", "Home or gym", "Dumbbells, bands, or a full floor. No 6 a.m. commute required."],
            [
              "02",
              "Adapts to missed days",
              "Skip a session and the plan reshuffles instead of guilt-tripping.",
            ],
            [
              "03",
              "Form-first cues",
              "Every move includes a setup note, tempo, and a simpler swap.",
            ],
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
            <motion.div
              variants={staggerItem}
              key={label}
              className="rounded-3xl border border-white/15 bg-white/10 p-5 backdrop-blur"
            >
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
          className="text-white text-3xl font-semibold uppercase leading-[0.98] tracking-[-0.04em] sm:text-5xl sm:leading-[0.95] lg:text-6xl"
        >
          <Mask>Fuel the body</Mask>
          <Mask>you're building.</Mask>
        </motion.h2>
        <motion.p
          variants={staggerItem}
          className="mt-5 max-w-md text-sm leading-relaxed text-white/75"
        >
          No imported superfoods. Meals are built from local staples, your budget, and your protein
          target — with vegetarian and eggetarian options that still hit the number.
        </motion.p>
      </motion.div>
      <motion.div
        variants={staggerContainer}
        className="w-full min-w-0 max-w-full justify-self-stretch lg:max-w-[560px] lg:justify-self-end"
      >
        <motion.div variants={staggerContainer} className="grid grid-cols-3 gap-3 sm:gap-4">
          {[
            ["148g", "Protein"],
            ["2,100", "kcal"],
            ["₹180", "per day"],
          ].map(([value, label]) => (
            <motion.div
              variants={staggerItem}
              key={label}
              className="rounded-2xl border border-white/15 bg-white/10 p-4 backdrop-blur"
            >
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
          className="text-white text-3xl font-semibold uppercase leading-[0.98] tracking-[-0.04em] sm:text-5xl sm:leading-[0.95] lg:text-6xl"
        >
          <Mask>A coach that keeps</Mask>
          <Mask>you transforming.</Mask>
        </motion.h2>
        <motion.p
          variants={staggerItem}
          className="mt-5 max-w-md text-sm leading-relaxed text-white/75"
        >
          The coach sees your profile, targets, and training history. Ask about a missed week, a
          sore knee, or what to eat before a late shift.
        </motion.p>
        <motion.ul variants={staggerContainer} className="mt-7 space-y-3">
          {[
            "Injury-aware substitutions",
            "Budget meals and local ingredients",
            "In your language, your call",
          ].map((item) => (
            <motion.li
              variants={staggerItem}
              key={item}
              className="flex items-center gap-3 text-sm text-white/85"
            >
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
      <motion.div
        variants={staggerItem}
        className="w-full min-w-0 max-w-full justify-self-stretch lg:max-w-[560px] lg:justify-self-end"
      >
        <div className="rounded-3xl border border-white/15 bg-[#141A0B]/80 p-5 shadow-2xl backdrop-blur">
          <p className="label-micro text-[#FF7AB0]">FitMentor coach</p>
          <p className="mt-3 text-sm leading-relaxed text-white/90">
            "I missed three days. Should I restart the week?"
          </p>
          <div className="my-4 h-px bg-white/10" />
          <p className="text-sm leading-relaxed text-white/70">
            No. Keep the rotation and drop the missed sessions. Your next push day is today — start
            with the dumbbell press, leave two reps in reserve.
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
          className="text-white text-3xl font-semibold uppercase leading-[0.98] tracking-[-0.04em] sm:text-5xl sm:leading-[0.95] lg:text-6xl"
        >
          <Mask>This is what transformation</Mask>
          <Mask>looks like, day to day.</Mask>
        </motion.h2>
        <motion.p
          variants={staggerItem}
          className="mt-5 max-w-md text-sm leading-relaxed text-white/75"
        >
          See your workout and meal plan on one timetable, with suggested times for each.
        </motion.p>
        <motion.div variants={staggerItem} className="mt-7">
          <PrimaryLink
            to={loggedIn ? "/train" : "/signup"}
            arrow="right"
            className="bg-white text-ink"
          >
            {loggedIn ? "Open Train" : "Start free"}
          </PrimaryLink>
        </motion.div>
      </motion.div>
      <motion.div
        variants={staggerItem}
        className="w-full max-w-[560px] justify-self-end overflow-hidden rounded-[2rem] border border-white/20 bg-[#FBFAF6]/95 text-ink shadow-2xl"
      >
        <img
          src={trainImg}
          alt="Athlete training with battle ropes"
          width={1200}
          height={900}
          loading="lazy"
          decoding="async"
          className="aspect-[16/9] w-full object-cover sm:aspect-[3/1]"
        />
        <div className="space-y-2 p-4 sm:p-5">
          <p className="text-sm font-medium text-ink/60">Sample timetable</p>
          {[
            ["08:00", "Breakfast", "bg-secondary"],
            ["18:00", "Full-body strength", "bg-orange/15"],
            ["20:00", "Dinner", "bg-secondary"],
          ].map(([time, label, tone]) => (
            <div key={time} className="flex items-center gap-4 text-sm">
              <time
                dateTime={time}
                className="w-12 shrink-0 font-semibold tabular-nums text-ink/50"
              >
                {time}
              </time>
              <p
                className={cn(
                  "flex-1 rounded-xl px-4 py-3 font-medium shadow-sm ring-1 ring-black/5",
                  tone,
                )}
              >
                {label}
              </p>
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
          className="text-white text-3xl font-semibold uppercase leading-[0.98] tracking-[-0.04em] sm:text-5xl sm:leading-[0.95] lg:text-6xl"
        >
          <Mask>Proof you're</Mask>
          <Mask>becoming different.</Mask>
        </motion.h2>
        <motion.p
          variants={staggerItem}
          className="mt-5 max-w-md text-sm leading-relaxed text-white/75"
        >
          Water, steps, protein, workouts, streaks. One place, no spreadsheet. Build it, then keep
          it — when life gets busy, your plan adapts so the progress you make doesn't evaporate.
          Export a clean report when you want to show your progress to a trainer.
        </motion.p>
        <motion.div variants={staggerItem} className="mt-7">
          <PrimaryLink to={startTo} arrow="right" className="bg-white text-ink">
            Track my first week
          </PrimaryLink>
        </motion.div>
      </motion.div>
      <motion.div
        variants={staggerContainer}
        className="w-full min-w-0 max-w-full justify-self-stretch lg:max-w-[560px] lg:justify-self-end"
      >
        <motion.div
          variants={staggerItem}
          className="rounded-3xl border border-white/15 bg-white/10 p-6 backdrop-blur"
        >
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
    {
      id: "train",
      photo: gymImg,
      width: 1200,
      height: 900,
      alt: "Strength training equipment",
      content: trainContent,
    },
    {
      id: "fuel",
      photo: fuelImg,
      width: 1200,
      height: 900,
      alt: "A home-cooked meal spread",
      content: fuelContent,
    },
    {
      id: "coach",
      photo: coachImg,
      width: 900,
      height: 1100,
      alt: "Athlete training with free weights",
      content: coachContent,
    },
    {
      id: "timetable",
      photo: communityImg,
      width: 1200,
      height: 800,
      alt: "A group training together",
      content: timetableContent,
    },
    {
      id: "progress",
      photo: progressImg,
      width: 1200,
      height: 800,
      alt: "Runners on a track",
      content: progressContent,
    },
  ];

  return (
    <MotionConfig reducedMotion="user">
      <div className="landing-bg relative min-h-screen text-ink [color-scheme:light]">
        <div aria-hidden className="grain-overlay" />
        <header className="fixed inset-x-0 top-0 z-50 text-white">
          <div className="mx-auto flex h-16 max-w-7xl items-center justify-between px-5 lg:px-8">
            <Wordmark href="/" />
            <nav className="hidden items-center gap-8 md:flex" aria-label="Sections">
              {[
                ["Train", 1],
                ["Fuel", 2],
                ["Coach", 3],
              ].map(([label, idx]) => (
                <a
                  key={label}
                  href={`#${["train", "fuel", "coach"][idx as number]}`}
                  className="label-micro text-white/85 transition-colors hover:text-white"
                >
                  {label}
                </a>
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

        {/* Card stack: each full-screen card sticks; the next covers it. */}
        <main id="main-content" tabIndex={-1} className="relative">
          <section
            id="hero"
            aria-label="FitMentor overview"
            ref={heroRef}
            onMouseMove={onHeroMouse}
            className="sticky top-0 flex h-svh flex-col justify-end overflow-hidden rounded-t-[2rem] bg-slate-500 text-white shadow-[0_-18px_50px_rgba(0,0,0,0.45)]"
          >
            <motion.div
              className="absolute inset-0"
              style={reduceMotion ? undefined : { y: photoScrollY }}
              aria-hidden="true"
            >
              <motion.img
                src={heroImg}
                alt="Athlete training with battle ropes"
                width={1200}
                height={900}
                fetchPriority="high"
                decoding="async"
                style={
                  reduceMotion
                    ? { filter: "brightness(1.12) saturate(1.05)" }
                    : {
                        x: photoX,
                        y: photoY,
                        scale: 1.12,
                        filter: "brightness(1.12) saturate(1.05)",
                      }
                }
                className="absolute inset-0 h-full w-full object-cover object-[62%_center] will-change-transform"
              />
            </motion.div>
            <div
              className="absolute inset-0 bg-gradient-to-b from-[#141A0B]/35 via-[#141A0B]/10 to-[#141A0B]/55"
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
              className="relative z-20 grid w-full flex-1 grid-cols-1 items-start gap-6 px-5 pt-24 sm:px-8 sm:pt-32 lg:grid-cols-2 lg:gap-16 lg:px-10"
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
                    className="max-w-full text-balance text-white text-[clamp(2.4rem,11vw,6.75rem)] font-medium uppercase leading-[0.92] tracking-[-0.05em] sm:text-[clamp(2.9rem,6.5vw,6.75rem)]"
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
          </section>
          {panels.map((panel, i) => (
            <StackCard key={panel.id} id={panel.id} style={{ top: `${i * 12}px` }}>
              <img
                src={panel.photo}
                alt={panel.alt}
                width={panel.width}
                height={panel.height}
                loading="lazy"
                decoding="async"
                className="absolute inset-0 h-full w-full scale-[1.15] object-cover"
              />
              <div
                aria-hidden
                className="absolute inset-0 bg-gradient-to-t from-[#141A0B]/92 via-[#141A0B]/45 to-[#141A0B]/55"
              />
              <div
                aria-hidden
                className="absolute inset-0 bg-gradient-to-r from-[#141A0B]/55 via-transparent to-transparent"
              />
              <div className="relative z-10 flex h-full w-full flex-col justify-start overflow-y-auto px-5 pb-16 pt-24 sm:pt-28 lg:px-10 lg:pb-0">
                <motion.div
                  initial="hidden"
                  animate="show"
                  variants={staggerContainer}
                  className="grid grid-cols-1 items-start gap-6 lg:grid-cols-2 lg:gap-16"
                >
                  {panel.content}
                </motion.div>
              </div>
            </StackCard>
          ))}

          {/* Pricing panel */}
          <section
            id="pricing"
            aria-labelledby="pricing-title"
            className="sticky top-[48px] flex h-svh flex-col overflow-hidden rounded-t-[2rem] bg-[#141A0B] text-white shadow-[0_-18px_50px_rgba(0,0,0,0.45)]"
          >
            <img
              src={trainImg}
              alt=""
              width={1200}
              height={900}
              loading="lazy"
              decoding="async"
              className="absolute inset-0 h-full w-full scale-[1.15] object-cover"
            />
            <div
              aria-hidden
              className="absolute inset-0 bg-gradient-to-b from-[#141A0B]/88 via-[#141A0B]/82 to-[#141A0B]/92"
            />
            <div className="relative flex h-full flex-col items-center justify-center gap-10 overflow-y-auto px-5 pb-16 pt-24 sm:pt-28 lg:px-8">
              <motion.div
                initial={{ opacity: 0, y: 40 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.6, ease: EASE }}
                className="relative w-full max-w-5xl shrink-0 overflow-hidden rounded-[2.5rem] px-2 py-6 text-center sm:px-8"
              >
                <div
                  aria-hidden
                  className="pointer-events-none absolute -right-24 -top-24 h-72 w-72 rounded-full bg-orange/25 blur-3xl"
                />
                <div
                  aria-hidden
                  className="pointer-events-none absolute -bottom-32 -left-24 h-72 w-72 rounded-full bg-orange/15 blur-3xl"
                />
                <div className="relative">
                  <SectionLabel className="justify-center text-white/60">Plans</SectionLabel>
                  <h2
                    id="pricing-title"
                    className="mx-auto mt-5 max-w-2xl text-balance text-white text-3xl font-semibold uppercase leading-[0.98] tracking-[-0.04em] sm:text-5xl sm:leading-[0.95] lg:text-6xl"
                  >
                    Simple plans from ₹99/month.
                  </h2>
                  <p className="mx-auto mt-4 max-w-md text-sm leading-relaxed text-white/70">
                    Start free. Upgrade when it sticks — cancel anytime.
                  </p>
                  <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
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
                      className="inline-flex min-h-12 items-center gap-2 rounded-full border border-white/40 px-7 text-sm font-semibold text-white transition-colors hover:bg-white hover:text-ink"
                    >
                      View plans
                    </button>
                  </div>
                </div>
              </motion.div>
            </div>
          </section>

          {/* FAQ panel */}
          <section
            id="faq"
            aria-labelledby="faq-title"
            className="sticky top-[72px] flex h-svh flex-col overflow-hidden rounded-t-[2rem] bg-[#141A0B] text-white shadow-[0_-18px_50px_rgba(0,0,0,0.45)]"
          >
            <div className="relative z-10 mx-auto flex h-full w-full max-w-3xl flex-col overflow-y-auto px-5 pb-16 pt-24 sm:pt-28">
              <SectionLabel className="text-white/60">Questions</SectionLabel>
              <h2
                id="faq-title"
                className="mt-5 text-balance text-white text-3xl font-semibold uppercase leading-[0.98] tracking-[-0.04em] sm:text-5xl sm:leading-[0.95]"
              >
                Before you start.
              </h2>
              <div className="mt-10">
                {[
                  [
                    "Is FitMentor free to start?",
                    "Yes. You can create a free account and use the core workouts, meal tracking, and habits. Paid plans start at ₹99/month and you can cancel anytime from Settings — no calls, chats, or guilt trips required.",
                  ],
                  [
                    "Is this medical or dietitian advice?",
                    "No. FitMentor is a fitness logging and coaching tool. AI-generated plans and summaries are estimates, not medical, dietetic, or physiotherapy advice. Talk to a qualified professional before starting a program, especially if you have a health condition.",
                  ],
                  [
                    "What happens to my health information?",
                    "Health details are optional extras. If you choose to share them we ask for explicit consent first, record that consent, and let you withdraw it anytime by clearing the field in onboarding or Settings. Deleting your account removes it permanently.",
                  ],
                  [
                    "Which companies process my data?",
                    "Application data and media are stored with AWS in Mumbai (ap-south-1). Google handles sign-in if you choose it, Resend sends account-security email, and Polar processes payments. Media is never public — it uses short-lived signed links.",
                  ],
                  [
                    "Can I export or delete my data?",
                    "Yes. Settings → Privacy & your data lets you export everything we hold about you and permanently delete your account and data. If you have a paid plan, cancel it in the billing portal first — deleting the account does not cancel Polar billing by itself.",
                  ],
                ].map(([question, answer]) => (
                  <details
                    key={question}
                    className="group border-t border-white/15 py-5 last:border-b"
                  >
                    <summary className="flex cursor-pointer items-center justify-between gap-4 text-base font-semibold text-white sm:text-lg">
                      {question}
                      <span
                        aria-hidden
                        className="text-orange transition-transform group-open:rotate-45"
                      >
                        +
                      </span>
                    </summary>
                    <p className="mt-3 max-w-2xl text-sm leading-relaxed text-white/70">{answer}</p>
                  </details>
                ))}
              </div>
              <p className="mt-8 text-sm text-white/60">
                Still stuck? Email{" "}
                <a
                  href="mailto:support@fitmentor.gt.tc"
                  className="font-medium text-white underline underline-offset-2 hover:text-white/80"
                >
                  support@fitmentor.gt.tc
                </a>{" "}
                or read our{" "}
                <Link
                  to="/privacy"
                  className="font-medium text-white underline underline-offset-2 hover:text-white/80"
                >
                  Privacy Policy
                </Link>
                .
              </p>
            </div>
          </section>

          <section
            id="footer"
            className="starfield sticky top-[96px] flex h-svh flex-col overflow-hidden rounded-t-[2rem] px-5 pt-24 text-white shadow-[0_-18px_50px_rgba(0,0,0,0.45)] lg:px-8"
          >
            <div className="relative z-10 mx-auto flex w-full max-w-5xl flex-1 flex-col justify-between gap-8 overflow-y-auto pb-10 pt-4">
              <div className="border-t border-white/15 pt-6">
                <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-start">
                  <div>
                    <Wordmark className="text-white" />
                    <p className="mt-3 max-w-xs text-sm leading-relaxed text-white/65">
                      Fitness coaching that fits home kitchens, small gyms, and busy weeks —
                      everywhere.
                    </p>
                    <ul className="mt-4 space-y-1.5 text-xs font-semibold text-white/75">
                      <li>✓ Workouts that adapt to your equipment</li>
                      <li>✓ Meals from your own kitchen</li>
                      <li>✓ A coach that knows your plan</li>
                      <li>✓ Free to start — no card needed</li>
                    </ul>
                    <Link
                      to={startTo}
                      className="mt-5 inline-flex min-h-11 items-center gap-2 rounded-full bg-orange px-5 text-xs font-semibold uppercase tracking-[0.1em] text-white transition-transform hover:-translate-y-0.5"
                    >
                      {loggedIn ? "Open app" : "Start free"} <ArrowRight className="h-4 w-4" />
                    </Link>
                  </div>
                  <div className="flex gap-12">
                    <div>
                      <p className="label-micro text-white/50">Product</p>
                      <ul className="mt-3 space-y-2 text-sm text-white/75">
                        <li>
                          <a href="#train" className="hover:text-white">
                            Training
                          </a>
                        </li>
                        <li>
                          <a href="#fuel" className="hover:text-white">
                            Nutrition
                          </a>
                        </li>
                        <li>
                          <a href="#coach" className="hover:text-white">
                            Coach
                          </a>
                        </li>
                      </ul>
                    </div>
                    <div>
                      <p className="label-micro text-white/50">Account</p>
                      <ul className="mt-3 space-y-2 text-sm text-white/75">
                        <li>
                          <Link to={startTo} className="hover:text-white">
                            {loggedIn ? "Dashboard" : "Create account"}
                          </Link>
                        </li>
                        <li>
                          <Link to="/signin" className="hover:text-white">
                            Sign in
                          </Link>
                        </li>
                      </ul>
                    </div>
                  </div>
                </div>
              </div>
            </div>
            <div
              aria-hidden
              className="pointer-events-none relative z-0 select-none whitespace-nowrap pl-5 font-wordmark text-[13vw] font-bold leading-none text-white/[0.08] lg:pl-8"
            >
              FITMENTOR
            </div>
            <div className="relative z-10 mx-auto flex w-full max-w-5xl flex-col pb-16 pt-2">
              <div className="border-t border-white/15 pt-6">
                <div className="flex flex-col justify-between gap-6 sm:flex-row sm:items-start">
                  <div>
                    <p className="text-[11px] text-white/55">
                      © {new Date().getFullYear()} FitMentor. All rights reserved.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-white/55">
                    <Link to="/privacy" className="hover:text-white">
                      Privacy Policy
                    </Link>
                    <Link to="/terms" className="hover:text-white">
                      Terms of Service
                    </Link>
                    <a href="mailto:support@fitmentor.gt.tc" className="hover:text-white">
                      support@fitmentor.gt.tc
                    </a>
                    <a href="mailto:privacy@fitmentor.gt.tc" className="hover:text-white">
                      privacy@fitmentor.gt.tc
                    </a>
                    <span>Train · Fuel · Recover · Repeat</span>
                  </div>
                </div>
              </div>
            </div>
          </section>
        </main>

        {downloadUrl && !dlBarDismissed ? (
          <aside
            aria-label="Get the FitMentor app"
            className="fixed inset-x-3 bottom-5 z-40 flex items-center gap-3 rounded-full border border-ink/10 bg-white/95 py-2.5 pl-5 pr-2.5 text-ink shadow-xl backdrop-blur sm:inset-x-auto sm:right-5 lg:bottom-5"
          >
            <p className="flex-1 text-sm font-semibold">Get the FitMentor app</p>
            <a
              href={downloadUrl}
              className="inline-flex min-h-10 items-center gap-2 rounded-full bg-orange px-4 text-sm font-semibold text-white"
            >
              {platform === "ios" ? (
                <Apple className="h-4 w-4" aria-hidden />
              ) : (
                <Play className="h-4 w-4" aria-hidden />
              )}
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
              <X className="h-4 w-4" aria-hidden />
            </button>
          </aside>
        ) : null}

        {paywallOpen ? (
          <Suspense fallback={null}>
            <PaywallDialog
              open={paywallOpen}
              preselected={paywallTier}
              onClose={() => {
                setPaywallOpen(false);
                setPaywallTier(null);
              }}
            />
          </Suspense>
        ) : null}
      </div>
    </MotionConfig>
  );
}
