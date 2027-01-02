import { createFileRoute, Link } from "@tanstack/react-router";
import { MobileShell } from "@/components/MobileShell";
import { EXERCISE_LIBRARY } from "@/utils/workouts";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { SectionLabel } from "@/components/editorial";
import videos from "@/data/exercise-videos.json";
import { useEffect, useState } from "react";
import { isNative } from "@/utils/platform";
import { pageHead } from "@/utils/seo";

export const Route = createFileRoute("/exercise/$name")({
  head: ({ params }) => {
    const exercise = EXERCISE_LIBRARY.find((item) => item.name === params.name);
    return pageHead({
      title: `${params.name} — FitMentor`,
      description: exercise
        ? `Learn ${params.name}: form cues, common mistakes, and a video demonstration in the FitMentor exercise library.`
        : "Exercise form cues and a video demonstration in the FitMentor library.",
      noindex: true,
    });
  },
  component: ExerciseDetail,
});

function ExerciseDetail() {
  const [videoFailed, setVideoFailed] = useState(false);
  const { name } = Route.useParams();
  const ex = EXERCISE_LIBRARY.find((e) => e.name === name);
  const tutorial = videos.find((video) => video.name === name);
  const index = EXERCISE_LIBRARY.findIndex((e) => e.name === name);

  // A failed video on one exercise must not mark the next exercise failed.
  useEffect(() => {
    setVideoFailed(false);
  }, [name]);

  if (!ex) {
    return (
      <MobileShell>
        <div className="flex min-h-[50vh] flex-col items-center justify-center gap-4">
          <p className="text-sm text-muted-foreground">Exercise not found.</p>
          <Link
            to="/train"
            className="inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-2.5 text-sm font-semibold text-background"
          >
            Back to library <ArrowUpRight className="h-4 w-4 text-orange" />
          </Link>
        </div>
      </MobileShell>
    );
  }

  return (
    <MobileShell>
      <div className="px-5 pt-8 lg:px-8 lg:pt-12">
        <Link
          to="/train"
          className="inline-flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Library
        </Link>

        <div className="relative mt-6 overflow-hidden rounded-[2rem] bg-ink px-7 py-10 text-cream lg:px-10 lg:py-14">
          <div className="absolute -right-12 -top-12 h-48 w-48 rounded-full bg-orange/15 blur-3xl" />
          <div className="relative">
            <p className="label-micro text-orange">Exercise {String(index + 1).padStart(2, "0")}</p>
            <h1 className="mt-4 text-5xl font-semibold leading-[0.92] tracking-[-0.045em] sm:text-7xl">
              {ex.name}
            </h1>
            <p className="mt-4 text-sm text-cream/55">{ex.muscles.join(" · ")}</p>
          </div>
        </div>

        {tutorial && (
          <section
            aria-labelledby="exercise-video-title"
            className="mt-4 overflow-hidden rounded-[1.75rem] border border-border bg-card"
          >
            <div className="px-6 pt-6">
              <SectionLabel index="00">Watch the movement</SectionLabel>
              <h2 id="exercise-video-title" className="mt-3 text-xl font-semibold">
                {tutorial.variant ?? ex.name} tutorial
              </h2>
              <p className="mt-1 text-sm text-muted-foreground">
                Watch the movement, then use the form cues below as you practise.
              </p>
            </div>
            {videoFailed ? (
              <p role="status" className="px-6 py-12 text-sm text-muted-foreground">
                Video is unavailable right now. The form cues below are still available.
              </p>
            ) : (
              <video
                key={tutorial.slug}
                className="mt-5 aspect-video w-full bg-ink object-contain"
                controls
                playsInline
                preload="metadata"
                poster={`${isNative() ? "https://app.fitmentor.gt.tc" : ""}/videos/exercises/${tutorial.slug}.jpg`}
                onError={() => setVideoFailed(true)}
                aria-label={`${tutorial.variant ?? ex.name} demonstration`}
              >
                <source
                  src={`${isNative() ? "https://app.fitmentor.gt.tc" : ""}/videos/exercises/${tutorial.slug}.mp4`}
                  type="video/mp4"
                />
                <track
                  kind="captions"
                  src={`${isNative() ? "https://app.fitmentor.gt.tc" : ""}/videos/exercises/${tutorial.slug}.vtt`}
                  srcLang="en"
                  label="English"
                />
                Your browser cannot play this video.
              </video>
            )}
            <p className="px-6 py-4 text-xs text-muted-foreground">
              Video:{" "}
              <a
                className="underline underline-offset-2"
                href={tutorial.sourcePage}
                target="_blank"
                rel="noopener noreferrer"
              >
                {tutorial.credit}
              </a>
              {" · "}
              <a
                className="underline underline-offset-2"
                href={tutorial.licenseUrl}
                target="_blank"
                rel="noopener noreferrer"
              >
                {tutorial.license}
              </a>
              {tutorial.format === "webm" ? " · Converted to MP4 for playback" : ""}
              {" · Spoken coaching cues added"}
            </p>
          </section>
        )}

        <div className="mt-4 grid gap-4 pb-4 lg:grid-cols-3">
          <Section index="01" title="How to do it">
            {ex.tips}
          </Section>
          <Section index="02" title="Common mistake">
            {ex.mistakes}
          </Section>
          <Section index="03" title="Muscles worked">
            {ex.muscles.join(", ")}
          </Section>
        </div>

        <Link
          to="/train"
          className="group mb-4 inline-flex items-center gap-3 rounded-full bg-foreground py-2 pl-6 pr-2 text-sm font-semibold text-background"
        >
          Back to the week
          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-orange text-white">
            <ArrowUpRight className="h-4 w-4 transition-transform group-hover:rotate-45" />
          </span>
        </Link>
      </div>
    </MobileShell>
  );
}

function Section({
  index,
  title,
  children,
}: {
  index: string;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <section className="rounded-[1.75rem] border border-border bg-card p-6">
      <SectionLabel index={index}>{title}</SectionLabel>
      <p className="mt-4 text-sm leading-relaxed text-muted-foreground">{children}</p>
    </section>
  );
}
