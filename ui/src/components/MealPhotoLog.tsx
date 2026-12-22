import { useEffect, useState } from "react";
import { Camera, ImagePlus, Trash2 } from "lucide-react";
import { reviewVision } from "@/services/api-proxy";
import { createMeal, deleteMeal, listMeals } from "@/services/meal-entries";
import { ensureToday, saveLog } from "@/utils/habits";
import type { MealAmounts, MealEntry } from "@/utils/meal-entries";

type Meal = MealAmounts;
type LegacyMeal = Meal & { id?: string; photo?: string };

const fields = [
  ["calories", "Calories (kcal)", 6000],
  ["protein", "Protein (g)", 400],
  ["carbs", "Carbs (g)", 900],
  ["fat", "Fat (g)", 500],
] as const;
const MAX_ANALYSIS_IMAGE_LENGTH = 700_000;
const MAX_MEALS_PER_DAY = 12;

function mealStorageKey(account: string, date: string) {
  return `fitmentor.photo-meals.${account}.${date}`;
}

function isMeal(value: unknown): value is Meal {
  if (!value || typeof value !== "object") return false;
  const meal = value as Partial<Meal>;
  return (
    typeof meal.name === "string" &&
    meal.name.trim().length > 0 &&
    meal.name.trim().length <= 120 &&
    fields.every(([field, , max]) => {
      const amount = meal[field];
      return (
        Number.isInteger(amount) && amount! >= (field === "calories" ? 1 : 0) && amount! <= max
      );
    })
  );
}

function readMeals(key: string): LegacyMeal[] {
  try {
    const data: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (!Array.isArray(data)) return [];
    return data
      .filter(isMeal)
      .slice(0, MAX_MEALS_PER_DAY)
      .map((meal) => {
        const stored = meal as LegacyMeal;
        return {
          ...meal,
          id: typeof stored.id === "string" ? stored.id : undefined,
          photo:
            typeof stored.photo === "string" && stored.photo.startsWith("data:image/jpeg;base64,")
              ? stored.photo
              : undefined,
        };
      });
  } catch {
    return [];
  }
}

async function preparePhoto(file: File): Promise<{ image: string; thumbnail: string }> {
  if (!file.type.startsWith("image/")) throw new Error("Choose an image file.");
  if (file.size > 15 * 1024 * 1024) throw new Error("Choose a photo under 15 MB.");

  const url = URL.createObjectURL(file);
  try {
    const photo = new Image();
    await new Promise<void>((resolve, reject) => {
      photo.onload = () => resolve();
      photo.onerror = () => reject(new Error("This photo could not be opened. Try JPEG or PNG."));
      photo.src = url;
    });
    if (!photo.naturalWidth || !photo.naturalHeight) throw new Error("This photo is empty.");

    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Photo processing is unavailable on this device.");
    let edge = 960;
    let image = "";
    for (let attempt = 0; attempt < 5; attempt++) {
      const scale = Math.min(1, edge / Math.max(photo.naturalWidth, photo.naturalHeight));
      canvas.width = Math.max(1, Math.round(photo.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(photo.naturalHeight * scale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(photo, 0, 0, canvas.width, canvas.height);
      image = canvas.toDataURL("image/jpeg", Math.max(0.42, 0.72 - attempt * 0.07));
      if (image.length <= MAX_ANALYSIS_IMAGE_LENGTH) break;
      edge = Math.round(edge * 0.78);
    }
    if (image.length > MAX_ANALYSIS_IMAGE_LENGTH) {
      throw new Error("This photo is too detailed to analyze. Try a closer, simpler shot.");
    }

    let thumbEdge = 320;
    let thumbnail = "";
    for (let attempt = 0; attempt < 4; attempt++) {
      const thumbScale = Math.min(1, thumbEdge / Math.max(photo.naturalWidth, photo.naturalHeight));
      canvas.width = Math.max(1, Math.round(photo.naturalWidth * thumbScale));
      canvas.height = Math.max(1, Math.round(photo.naturalHeight * thumbScale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(photo, 0, 0, canvas.width, canvas.height);
      thumbnail = canvas.toDataURL("image/jpeg", 0.55 - attempt * 0.08);
      if (thumbnail.length <= 90_000) break;
      thumbEdge = Math.round(thumbEdge * 0.75);
    }
    if (thumbnail.length > 90_000) throw new Error("Photo preview is too large. Try another shot.");
    return { image, thumbnail };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function MealPhotoLog({
  account,
  onProteinChange,
}: {
  account: string;
  onProteinChange?: (proteinG: number) => void;
}) {
  const [draft, setDraft] = useState<Meal | null>(null);
  const [photo, setPhoto] = useState<{ image: string; thumbnail: string } | null>(null);
  const [saved, setSaved] = useState<MealEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [analysisFailed, setAnalysisFailed] = useState(false);
  const [foodOnlyConfirmed, setFoodOnlyConfirmed] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const date = ensureToday().date;
        const response = await listMeals({ data: date });
        if (!active) return;
        if (!response.ok) {
          setStatus(response.error);
          return;
        }
        const key = mealStorageKey(account, date);
        const legacy = readMeals(key).map((meal) => ({
          ...meal,
          id: meal.id ?? crypto.randomUUID(),
        }));
        if (legacy.length) localStorage.setItem(key, JSON.stringify(legacy));
        const remaining: LegacyMeal[] = [];
        for (const meal of legacy) {
          const imported = await createMeal({
            data: { ...meal, id: meal.id, date, photoThumbnail: meal.photo, imported: true },
          });
          if (!imported.ok) remaining.push(meal);
        }
        if (legacy.length) {
          if (remaining.length) localStorage.setItem(key, JSON.stringify(remaining));
          else localStorage.removeItem(key);
        }
        const latest = legacy.length ? await listMeals({ data: date }) : response;
        if (!active) return;
        if (latest.ok) setSaved(latest.data.meals);
        if (remaining.length)
          setStatus("Some meals saved on this device could not sync. Try reopening Quick log.");
      } catch {
        if (active) setStatus("Couldn’t load your meals. Please reopen Quick log.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [account]);

  async function scan(file: File) {
    const confirmed = foodOnlyConfirmed;
    setFoodOnlyConfirmed(false);
    setBusy(true);
    setDraft(null);
    setPhoto(null);
    setAnalysisFailed(false);
    setStatus("Estimating your meal from the photo…");
    try {
      const prepared = await preparePhoto(file);
      setPhoto(prepared);
      const result = await reviewVision({
        data: { kind: "meal", image: prepared.image, food_only_confirmed: confirmed },
      });
      if (!isMeal(result.meal)) {
        setStatus(result.error ?? "Couldn’t estimate this meal. Try a clearer photo.");
        setAnalysisFailed(true);
        return;
      }
      setDraft(result.meal);
      setStatus("Review the estimate and portions, then save your meal.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Couldn’t analyze this photo.");
      setAnalysisFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function updateLocalProtein(proteinG: number) {
    const log = { ...ensureToday(), proteinG };
    saveLog(log);
    onProteinChange?.(proteinG);
  }

  async function saveMeal() {
    if (!isMeal(draft) || saving || loading) {
      setStatus("Check the meal name and macro amounts before saving.");
      return;
    }
    setSaving(true);
    try {
      if (saved.length >= MAX_MEALS_PER_DAY) {
        setStatus("Today’s photo log is full. Remove a meal before adding another.");
        return;
      }
      const result = await createMeal({
        data: {
          ...draft,
          id: crypto.randomUUID(),
          date: ensureToday().date,
          name: draft.name.trim(),
          photoThumbnail: photo?.thumbnail,
        },
      });
      if (!result.ok) {
        setStatus(result.error);
        return;
      }
      setSaved([...saved, result.data.meal]);
      setDraft(null);
      setPhoto(null);
      updateLocalProtein(ensureToday().proteinG + result.data.meal.protein);
      setStatus("Meal saved to your account.");
    } catch {
      setStatus("Couldn’t save this meal to your account. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function removeMeal(index: number) {
    if (saving) return;
    const meal = saved[index];
    if (!meal) return;
    setSaving(true);
    try {
      const result = await deleteMeal({ data: meal.id });
      if (!result.ok) {
        setStatus(result.error);
        return;
      }
      setSaved(saved.filter((_, itemIndex) => itemIndex !== index));
      updateLocalProtein(Math.max(0, ensureToday().proteinG - meal.protein));
      setStatus("Meal removed from your account.");
    } catch {
      setStatus("Couldn’t remove this meal. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const totals = saved.reduce(
    (sum, meal) => ({
      calories: sum.calories + meal.calories,
      protein: sum.protein + meal.protein,
      carbs: sum.carbs + meal.carbs,
      fat: sum.fat + meal.fat,
    }),
    { calories: 0, protein: 0, carbs: 0, fat: 0 },
  );

  return (
    <section className="rounded-[2rem] border border-border bg-card p-5 sm:p-7">
      <h2 className="text-xl font-semibold">Log a meal with a photo</h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-muted-foreground">
        Take a clear photo of your plate or choose one. AI estimates the meal and macros; adjust
        them before saving. A food-only image goes to OpenRouter and NVIDIA for analysis. NVIDIA
        may retain it to improve its services, so keep people, names and other personal details out
        of frame. Your meals and a small photo preview sync to your account.
      </p>
      <label className="mt-4 flex min-h-11 items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={foodOnlyConfirmed}
          onChange={(event) => setFoodOnlyConfirmed(event.target.checked)}
          disabled={busy || saving}
          className="size-5"
        />
        This photo shows food only and contains no personal information.
      </label>
      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        {(
          [
            ["Take a photo", "environment", Camera],
            ["Choose a photo", undefined, ImagePlus],
          ] as const
        ).map(([label, capture, Icon]) => (
          <label
            key={label}
            className="flex min-h-14 cursor-pointer items-center gap-3 rounded-2xl border border-border bg-background px-5 text-sm font-semibold transition-colors hover:border-foreground/40 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-orange"
          >
            <Icon className="h-5 w-5 text-orange" aria-hidden="true" />
            {label}
            <input
              className="sr-only"
              type="file"
              accept="image/*"
              capture={capture}
              disabled={busy || saving || !foodOnlyConfirmed}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void scan(file);
                event.currentTarget.value = "";
              }}
            />
          </label>
        ))}
      </div>
      {status && (
        <p role="status" className="mt-4 text-sm">
          {status}
        </p>
      )}

      {analysisFailed && photo && !draft && (
        <button
          type="button"
          className="mt-3 min-h-11 rounded-full border border-border px-5 text-sm font-semibold"
          onClick={() => {
            setDraft({
              name: "",
              calories: Number.NaN,
              protein: Number.NaN,
              carbs: Number.NaN,
              fat: Number.NaN,
            });
            setStatus("Enter the meal name and your estimated amounts, then save the photo.");
          }}
        >
          Enter macros manually
        </button>
      )}

      {draft && (
        <form
          className="mt-5 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveMeal();
          }}
        >
          {photo && (
            <img
              src={photo.thumbnail}
              alt="Meal photo to be logged"
              className="h-48 w-full rounded-2xl object-cover sm:w-72"
            />
          )}
          <label className="grid gap-1.5 text-sm font-medium">
            Meal name
            <input
              className="min-h-11 rounded-xl border border-border bg-background px-3"
              value={draft.name}
              required
              maxLength={120}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <div className="grid grid-cols-2 gap-3">
            {fields.map(([field, label, max]) => (
              <label className="grid min-w-0 gap-1.5 text-sm font-medium" key={field}>
                {label}
                <input
                  className="min-h-11 min-w-0 rounded-xl border border-border bg-background px-3 tabular-nums"
                  type="number"
                  min={field === "calories" ? 1 : 0}
                  max={max}
                  step={1}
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
            className="min-h-11 justify-self-start rounded-full bg-foreground px-6 text-sm font-semibold text-background disabled:opacity-50"
            type="submit"
            disabled={saving || loading}
          >
            {saving ? "Saving…" : "Save meal"}
          </button>
        </form>
      )}

      <div className="mt-8 border-t border-border pt-6">
        <h3 className="text-lg font-semibold">Today’s meals</h3>
        {loading ? (
          <p className="mt-2 text-sm text-muted-foreground">Loading your meals…</p>
        ) : saved.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">
            No meals logged yet. Start with a photo of your next meal.
          </p>
        ) : (
          <>
            <dl className="mt-4 grid grid-cols-2 gap-3 rounded-2xl bg-secondary p-4 text-sm tabular-nums sm:grid-cols-4">
              {fields.map(([field, label]) => (
                <div key={field}>
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1 font-semibold">{totals[field]}</dd>
                </div>
              ))}
            </dl>
            <ul className="mt-4 space-y-3">
              {saved.map((meal, index) => (
                <li
                  key={index}
                  className="flex items-center gap-4 rounded-2xl border border-border bg-background p-3"
                >
                  {meal.photoUrl ? (
                    <img
                      src={meal.photoUrl}
                      alt={`Photo of ${meal.name}`}
                      className="h-16 w-16 shrink-0 rounded-xl object-cover"
                    />
                  ) : (
                    <div
                      className="h-16 w-16 shrink-0 rounded-xl bg-secondary"
                      aria-hidden="true"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{meal.name}</p>
                    <p className="mt-1 text-xs tabular-nums text-muted-foreground">
                      {meal.calories} kcal · {meal.protein} g protein · {meal.carbs} g carbs ·{" "}
                      {meal.fat} g fat
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label={`Remove ${meal.name}`}
                    onClick={() => void removeMeal(index)}
                    disabled={saving}
                    className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground hover:text-foreground disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </section>
  );
}
