import { useEffect, useRef, useState } from "react";
import { reviewVision } from "@/services/api-proxy";

function captureFrame(video: HTMLVideoElement) {
  const canvas = document.createElement("canvas");
  const scale = Math.min(1, 640 / Math.max(video.videoWidth, video.videoHeight));
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Unable to read video frames.");
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.65);
}

function waitForVideo(video: HTMLVideoElement, event: string, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const controller = new AbortController();
    function finish(error?: unknown) {
      clearTimeout(timeout);
      controller.abort();
      signal.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve();
    }
    const abort = () => finish(signal.reason);
    const timeout = window.setTimeout(() => finish(new Error("Video did not load.")), 10000);
    signal.addEventListener("abort", abort, { once: true });
    video.addEventListener(event, () => finish(), { signal: controller.signal });
    video.addEventListener("error", () => finish(new Error("Unsupported video.")), {
      signal: controller.signal,
    });
  });
}

export function ExerciseFormCheck({ exercises }: { exercises: string[] }) {
  const video = useRef<HTMLVideoElement>(null);
  const paused = useRef(false);
  const [canRetry, setCanRetry] = useState(false);
  const voiceEnabled = useRef(true);
  const [voice, setVoice] = useState(true);
  const [exercise, setExercise] = useState("");
  const [source, setSource] = useState<File | "camera" | null>(null);
  const [status, setStatus] = useState("");
  const selected = exercise || exercises[0] || "";

  useEffect(() => {
    const player = video.current;
    if (!source || !player || !selected) return;
    paused.current = false;
    setCanRetry(false);
    const controller = new AbortController();
    const { signal } = controller;
    const live = source === "camera";
    let stream: MediaStream | undefined;
    let objectUrl: string | undefined;
    let timer: number | undefined;
    let previousCue = "";

    async function analyze(frames: string[]) {
      const result = await reviewVision({ data: { kind: "exercise", exercise: selected, frames } });
      if (signal.aborted) return;
      if (!result.feedback) throw new Error(result.error ?? "Form review is unavailable.");
      const { cue, observable } = result.feedback;
      setStatus(cue);
      if (live && observable && voiceEnabled.current && cue !== previousCue) {
        window.speechSynthesis?.speak(new SpeechSynthesisUtterance(cue));
      }
      previousCue = cue;
    }

    function release() {
      controller.abort();
      window.clearInterval(timer);
      stream?.getTracks().forEach((track) => track.stop());
      player!.pause();
      player!.srcObject = null;
      player!.removeAttribute("src");
      player!.load();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      if (live) window.speechSynthesis?.cancel();
    }

    function fail(error: unknown) {
      if (signal.aborted) return;
      setStatus(error instanceof Error ? error.message : "Couldn’t review this video.");
      setSource(null);
    }

    async function start() {
      if (!player || !source) return;
      setStatus(live ? "Starting camera…" : "Reviewing clip…");
      if (source === "camera") {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        if (signal.aborted) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        player.srcObject = stream;
        await player.play();
        if (signal.aborted) return;
        setStatus("Live review is on. Keep your full body in frame.");
        let frames: string[] = [];
        let reviewing = false;
        timer = window.setInterval(() => {
          if (player.readyState < 2 || reviewing || paused.current) return;
          try {
            frames.push(captureFrame(player));
            if (frames.length === 3) {
              reviewing = true;
              setStatus("Reviewing your movement…");
              void analyze(frames)
                .catch((error: unknown) => {
                  if (signal.aborted) return;
                  paused.current = true;
                  setCanRetry(true);
                  setStatus(error instanceof Error ? error.message : "Couldn’t review those frames.");
                })
                .finally(() => {
                  reviewing = false;
                });
              frames = [];
            }
          } catch (error) {
            fail(error);
          }
        }, 1800);
        return;
      }
      objectUrl = URL.createObjectURL(source);
      const loaded = waitForVideo(player, "loadeddata", signal);
      player.src = objectUrl;
      await loaded;
      if (!Number.isFinite(player.duration) || player.duration < 1 || player.duration > 60) {
        throw new Error("Choose a clip between 1 and 60 seconds.");
      }
      const frames: string[] = [];
      for (const fraction of [0.08, 0.28, 0.48, 0.68, 0.9]) {
        const seeked = waitForVideo(player, "seeked", signal);
        player.currentTime = player.duration * fraction;
        await seeked;
        frames.push(captureFrame(player));
      }
      await analyze(frames);
    }

    void start().catch(fail);
    return release;
  }, [source, selected]);

  return (
    <section className="rounded-2xl border border-border p-5">
      <h2 className="text-lg font-semibold">Exercise form check</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Keep your full body in frame. Use the live camera or upload a short clip for feedback.
        Sampled frames go to OpenRouter and Google and may be retained by the provider.
      </p>
      <label className="mt-4 grid gap-1 text-sm">
        Exercise
        <select
          className="rounded-lg border border-border bg-background p-2"
          value={selected}
          disabled={!!source}
          onChange={(event) => setExercise(event.target.value)}
        >
          {exercises.map((name) => (
            <option key={name}>{name}</option>
          ))}
        </select>
      </label>
      <div className="mt-4 flex flex-wrap items-center gap-4">
        <button
          type="button"
          disabled={!selected}
          className="min-h-11 rounded-full bg-foreground px-4 text-background"
          onClick={() => {
            setSource(source ? null : "camera");
            setStatus("");
          }}
        >
          {source ? "Close check" : "Start live camera"}
        </button>
        <label className="text-sm">
          Record or choose a video
          <input
            className="mt-1 block max-w-full"
            type="file"
            accept="video/*"
            disabled={!selected}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) {
                if (file.size <= 100 * 1024 * 1024) setSource(file);
                else setStatus("Choose a video under 100 MB.");
              }
              event.currentTarget.value = "";
            }}
          />
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={voice}
            onChange={(event) => {
              voiceEnabled.current = event.target.checked;
              setVoice(event.target.checked);
              if (!event.target.checked) window.speechSynthesis?.cancel();
            }}
          />
          Speak live cues
        </label>
      </div>
      {source && (
        <video ref={video} muted playsInline className="mt-4 max-h-80 w-full rounded-xl bg-black" />
      )}
      {source === "camera" && canRetry && (
        <button type="button" className="mt-3 min-h-11 rounded-full border px-4"
          onClick={() => {
            paused.current = false;
            setCanRetry(false);
            setStatus("Collecting fresh frames…");
          }}>
          Retry analysis
        </button>
      )}
      <p role="status" className="mt-3 text-sm">
        {status}
      </p>
    </section>
  );
}
