import { useEffect, useState } from "react";
import { reviewVision } from "@/services/api-proxy";
import { ensureToday, saveLog } from "@/utils/habits";

type Meal = { name: string; calories: number; protein: number; carbs: number; fat: number };
const fields = [
  ["calories", "Calories (kcal)", 6000],
  ["protein", "Protein (g)", 400],
  ["carbs", "Carbs (g)", 900],
  ["fat", "Fat (g)", 500],
] as const;

async function preparePhoto(file: File) {
  if (file.size > 15 * 1024 * 1024) throw new Error("Choose a photo under 15 MB.");
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 960 / Math.max(image.width, image.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Photo processing is unavailable.");
    context.fillStyle = "white";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.72);
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function MealPhotoLog({ account }: { account: string }) {
  const [draft, setDraft] = useState<Meal | null>(null);
  const [saved, setSaved] = useState<Meal[]>([]);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const key = () => `fitmentor.photo-meals.${account}.${ensureToday().date}`;

  useEffect(() => {
    try {
      setSaved(JSON.parse(localStorage.getItem(key()) ?? "[]"));
    } catch {
      setSaved([]);
    }
  }, [account]);

  async function scan(file: File) {
    setBusy(true);
    setDraft(null);
    setStatus("Estimating meal macros…");
    try {
      const result = await reviewVision({ data: { kind: "meal", image: await preparePhoto(file) } });
      if (result.meal) {
        setDraft(result.meal);
        setStatus("");
      } else setStatus(result.error ?? "Couldn’t scan this photo.");
    } catch {
      setStatus("Couldn’t read this photo. Try a JPEG or PNG under 15 MB.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mb-6 rounded-2xl border border-border p-5">
      <h2 className="font-semibold">Log a meal photo</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Your photo is sent to Workers AI for an estimate. Review portions and macros before saving.
      </p>
      <div className="my-3 grid gap-3 text-sm sm:grid-cols-2">
        {(
          [
            ["Take a photo", "environment"],
            ["Choose a photo", undefined],
          ] as const
        ).map(([label, capture]) => (
          <label key={label}>
            {label}
            <input
              className="block max-w-full"
              type="file"
              accept="image/*"
              capture={capture}
              disabled={busy}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void scan(file);
                event.currentTarget.value = "";
              }}
            />
          </label>
        ))}
      </div>
      <p role="status" className="text-sm">
        {status}
      </p>
      {draft && (
        <form
          className="my-4 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            const meal = { ...draft, name: draft.name.trim() };
            if (!meal.name) return;
            try {
              const storageKey = key();
              const previous: Meal[] = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
              const next = [...previous, meal];
              localStorage.setItem(storageKey, JSON.stringify(next));
              const log = ensureToday();
              saveLog({ ...log, proteinG: log.proteinG + meal.protein });
              setSaved(next);
              setDraft(null);
              setStatus("Meal logged.");
            } catch {
              setStatus("Couldn’t save this meal on this device.");
            }
          }}
        >
          <label className="grid text-sm">
            Meal
            <input
              className="rounded border border-border bg-background p-2"
              value={draft.name}
              required
              maxLength={120}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            {fields.map(([field, label, max]) => (
              <label className="grid min-w-0 text-sm" key={field}>
                {label}
                <input
                  className="min-w-0 rounded border border-border bg-background p-2"
                  type="number"
                  min={field === "calories" ? 1 : 0}
                  max={max}
                  required
                  value={Number.isFinite(draft[field]) ? draft[field] : ""}
                  onChange={(event) =>
                    setDraft({ ...draft, [field]: event.currentTarget.valueAsNumber })
                  }
                />
              </label>
            ))}
          </div>
          <button
            className="min-h-11 justify-self-start rounded-full bg-foreground px-4 text-background"
            type="submit"
          >
            Save meal
          </button>
        </form>
      )}
      {saved.length > 0 && (
        <>
          <h3 className="mt-4 text-sm font-semibold">Photo meals saved on this device</h3>
          <ul className="mt-2 space-y-1 text-sm">
            {saved.map((meal, index) => (
              <li key={index}>
                {meal.name} · {meal.calories} kcal · {meal.protein} g P · {meal.carbs} g C ·{" "}
                {meal.fat} g F
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
