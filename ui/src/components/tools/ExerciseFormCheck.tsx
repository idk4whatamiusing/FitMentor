import { useEffect, useRef, useState } from "react";

export function ExerciseFormCheck({ exercises }: { exercises: string[] }) {
  const video = useRef<HTMLVideoElement>(null);
  const [exercise, setExercise] = useState("");
  const [source, setSource] = useState<File | "camera" | null>(null);
  const [status, setStatus] = useState("");
  const selected = exercise || exercises[0] || "";

  useEffect(() => {
    const player = video.current;
    if (!source || !player) return;

    if (source === "camera") {
      let stream: MediaStream | undefined;
      let cancelled = false;
      setStatus("Starting camera…");
      navigator.mediaDevices
        .getUserMedia({ video: true, audio: false })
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
          if (!cancelled) setStatus("Camera preview is on. Video stays on this device.");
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
    setStatus("Play the clip to review your form. Video stays on this device.");
    const handleError = () => setStatus("Couldn’t open this video. Try an MP4 or WebM clip.");
    player.addEventListener("error", handleError);
    return () => {
      player.removeEventListener("error", handleError);
      URL.revokeObjectURL(url);
      player.removeAttribute("src");
      player.load();
    };
  }, [source]);

  return (
    <section className="rounded-2xl border border-border p-5">
      <h2 className="text-lg font-semibold">Exercise form check</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Keep your full body in frame. Automatic form feedback is unavailable, but you can still
        use the camera or a recorded clip on this device to check your movement yourself or with
        a trusted coach.
      </p>
      <p className="mt-4 rounded-xl border border-border bg-secondary p-3 text-sm">
        AI form analysis is unavailable. Camera preview and video playback stay on this device and
        are not uploaded.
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
          className="mt-4 max-h-80 w-full rounded-xl bg-black"
        />
      )}
      <p role="status" className="mt-3 text-sm">
        {status}
      </p>
    </section>
  );
}
