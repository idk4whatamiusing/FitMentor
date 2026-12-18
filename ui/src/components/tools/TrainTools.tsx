import { useEffect, useState } from "react";
import { ExerciseFormCheck } from "./ExerciseFormCheck";
import { cn } from "@/utils/cn";

export function TrainTools({ exercises }: { exercises: string[] }) {
  const [tab, setTab] = useState<"form" | "prescription">("form");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");

  useEffect(() => {
    if (!file) {
      setPreview("");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <section className="mt-6 rounded-[1.75rem] border border-border bg-card p-5 sm:p-7">
      <div className="flex flex-wrap gap-2" aria-label="Injury and form tools">
        {(
          [
            ["form", "Form check"],
            ["prescription", "Prescription"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
            className={cn(
              "min-h-11 rounded-full px-5 text-sm font-semibold",
              tab === key
                ? "bg-foreground text-background"
                : "border border-border text-muted-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "form" ? (
        <div className="mt-6">
          <ExerciseFormCheck exercises={exercises} />
        </div>
      ) : (
        <div className="mt-7">
          <h2 className="text-xl font-semibold">Prescription image</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Choose a photo to review on this device. It is not saved, uploaded, or analyzed.
          </p>
          <label htmlFor="prescription-image" className="mt-5 block text-sm font-semibold">
            Choose an image
          </label>
          <input
            id="prescription-image"
            type="file"
            accept="image/*,.heic,.heif"
            className="mt-2 block w-full rounded-xl border border-border bg-background p-3 text-sm"
            onChange={(event) => {
              const selected = event.target.files?.[0] ?? null;
              setFile(null);
              setError("");
              if (!selected) return;
              if (!(selected.type.startsWith("image/") || /\.(heic|heif)$/i.test(selected.name))) {
                setError("Choose an image file.");
              } else if (selected.size > 10 * 1024 * 1024) {
                setError("Choose an image smaller than 10 MB.");
              } else {
                setFile(selected);
              }
            }}
          />
          {error && (
            <p role="alert" className="mt-2 text-sm text-destructive">
              {error}
            </p>
          )}
          {file && <p className="mt-3 text-sm text-muted-foreground">Selected: {file.name}</p>}
          {preview && !/\.(heic|heif)$/i.test(file?.name ?? "") && (
            <img
              src={preview}
              alt="Selected prescription preview"
              className="mt-4 max-h-96 max-w-full rounded-xl border border-border object-contain"
            />
          )}
        </div>
      )}
    </section>
  );
}
