import { useEffect, useRef, useState } from "react";
import { Camera, Sparkles, Video, X } from "lucide-react";
import {
  deleteAiUpload,
  reviewAiMedia,
  uploadAiBlob,
  type AiAttachment,
} from "@/services/ai-media";

type FormFeedback = {
  summary: string;
  observations: Array<{ frame: number; issue: string; tip: string }>;
};

export function ExerciseFormCheck({ exercises }: { exercises: string[] }) {
  const video = useRef<HTMLVideoElement>(null);
  const [exercise, setExercise] = useState("");
  const [source, setSource] = useState<File | "camera" | null>(null);
  const [status, setStatus] = useState("");
  const [frames, setFrames] = useState<AiAttachment[]>([]);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<FormFeedback | null>(null);
  const selected = exercise || exercises[0] || "";

  useEffect(() => {
    const player = video.current;
    if (!source || !player) return;

    if (source === "camera") {
      let stream: MediaStream | undefined;
      let cancelled = false;
      setStatus("Starting camera…");
      navigator.mediaDevices
        .getUserMedia({ video: { facingMode: "user" }, audio: false })
        .then((media) => {
          if (cancelled) {
            media.getTracks().forEach((track) => track.stop());
            return;
          }
          stream = media;
          player.srcObject = media;
          return player.play();
        })
        .then(() => {
          if (!cancelled) setStatus("Camera preview is on. Only frames you capture are uploaded.");
        })
        .catch(() => {
          if (cancelled) return;
          setStatus(
            "Couldn’t start the camera. Check browser permissions or choose a video instead.",
          );
          setSource(null);
        });

      return () => {
        cancelled = true;
        stream?.getTracks().forEach((track) => track.stop());
        player.srcObject = null;
        player.load();
      };
    }

    const url = URL.createObjectURL(source);
    player.src = url;
    setStatus("Play the clip to review your form. Capture frames to send them for AI feedback.");
    const handleError = () => setStatus("Couldn’t open this video. Try an MP4 or WebM clip.");
    player.addEventListener("error", handleError);
    return () => {
      player.removeEventListener("error", handleError);
      URL.revokeObjectURL(url);
      player.removeAttribute("src");
      player.load();
    };
  }, [source]);

  async function captureFrame() {
    const player = video.current;
    if (!player?.videoWidth) {
      setStatus("Play the clip or start the camera first, then capture a frame.");
      return;
    }
    setBusy(true);
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1280 / player.videoWidth);
      canvas.width = Math.max(1, Math.round(player.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(player.videoHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Frame capture is unavailable on this device.");
      context.drawImage(player, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas.toBlob(resolve, "image/jpeg", 0.82),
      );
      if (!blob) throw new Error("Could not capture this frame.");
      const attachment = await uploadAiBlob(blob);
      setFrames((prev) => [...prev, attachment].slice(0, 4));
      setFeedback(null);
      setStatus("Frame captured. Capture up to 4 frames from different moments, then analyse.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Frame capture failed. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function analyseFrames() {
    if (frames.length === 0 || busy) return;
    setBusy(true);
    setStatus("Analysing your form with AI… this can take a minute.");
    try {
      const reviewed = await reviewAiMedia(
        "form",
        frames,
        `Exercise: ${selected}. Review the user's form for this exercise.`,
      );
      setFeedback(reviewed.result as unknown as FormFeedback);
      setStatus("");
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "AI form analysis is unavailable right now.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-2xl border border-border p-5">
      <h2 className="text-lg font-semibold">Exercise form check</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Keep your full body in frame. Preview your movement with the camera or a recorded clip,
        capture up to 4 frames, and FitMentor AI will review them.
      </p>
      <p className="mt-4 rounded-xl border border-border bg-secondary p-3 text-sm">
        Captured frames are uploaded to FitMentor AI for feedback, then deleted. Frames you remove
        or discard are deleted too, and unused uploads auto-delete within a day. The live video
        itself is not uploaded. This is not medical advice.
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
            if (source) frames.forEach((frame) => void deleteAiUpload(frame.key));
            setSource(source ? null : "camera");
            setFrames([]);
            setFeedback(null);
            setStatus("");
          }}
        >
          {source ? "Close check" : "Start live camera"}
        </button>
        <label
          className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-full border border-border px-5 text-sm font-semibold transition-colors hover:border-foreground/40 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-orange ${
            !selected ? "pointer-events-none opacity-50" : ""
          }`}
        >
          <Video className="h-4 w-4" aria-hidden="true" />
          Record or choose a video
          <input
            className="sr-only"
            type="file"
            accept="video/*"
            disabled={!selected}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) {
                if (file.size <= 100 * 1024 * 1024) {
                  setStatus("");
                  setSource(file);
                } else {
                  setStatus("Choose a video under 100 MB.");
                }
              }
              event.currentTarget.value = "";
            }}
          />
        </label>
      </div>
      {source && (
        <video
          ref={video}
          muted
          playsInline
          controls={source !== "camera"}
          className={`mt-4 max-h-80 w-full rounded-xl bg-black ${source === "camera" ? "-scale-x-100" : ""}`}
        />
      )}
      {source ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => void captureFrame()}
            disabled={busy || frames.length >= 4}
            className="inline-flex min-h-11 items-center gap-2 rounded-full border border-border px-5 text-sm font-semibold disabled:opacity-50"
          >
            <Camera className="h-4 w-4" aria-hidden="true" />
            Capture frame ({frames.length}/4)
          </button>
          <button
            type="button"
            onClick={() => void analyseFrames()}
            disabled={busy || frames.length === 0}
            className="inline-flex min-h-11 items-center gap-2 rounded-full bg-orange px-5 text-sm font-semibold text-white disabled:opacity-50"
          >
            <Sparkles className="h-4 w-4" aria-hidden="true" />
            {busy ? "Analysing…" : "Analyse form with AI"}
          </button>
          {frames.map((frame, index) => (
            <span
              key={`${frame.key}-${index}`}
              className="inline-flex items-center gap-1 rounded-full bg-secondary px-3 py-1 text-xs font-medium"
            >
              Frame {index + 1}
              <button
                type="button"
                aria-label={`Remove frame ${index + 1}`}
                onClick={() => {
                  void deleteAiUpload(frame.key);
                  setFrames((prev) => prev.filter((_, i) => i !== index));
                }}
                className="text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            </span>
          ))}
        </div>
      ) : null}
      {feedback ? (
        <div className="mt-4 rounded-xl border border-border bg-secondary p-4 text-sm leading-relaxed">
          <p className="font-semibold">{feedback.summary}</p>
          <ul className="mt-2 list-disc space-y-2 pl-5">
            {feedback.observations.map((item, index) => (
              <li key={index}>
                <span className="font-medium">Frame {item.frame}:</span>{" "}
                {item.issue ? `${item.issue} ` : ""}
                <span className="text-muted-foreground">{item.tip}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <p role="status" className="mt-3 text-sm">
        {status}
      </p>
    </section>
  );
}
