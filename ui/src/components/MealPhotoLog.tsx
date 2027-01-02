import { useEffect, useState } from "react";
import { Camera, ImagePlus, Lock, Sparkles, Trash2 } from "lucide-react";
import { PaywallDialog, useCurrentTier } from "@/components/Paywall";
import { tierRank } from "@/utils/subscription";
import { createMeal, deleteMeal, listMeals } from "@/services/meal-entries";
import { reviewAiMedia, uploadAiBlob } from "@/services/ai-media";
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
const MAX_THUMBNAIL_LENGTH = 90_000;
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

async function preparePhoto(file: File): Promise<string> {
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
      if (thumbnail.length <= MAX_THUMBNAIL_LENGTH) return thumbnail;
      thumbEdge = Math.round(thumbEdge * 0.75);
    }
    throw new Error("Photo preview is too large. Try another shot.");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function blankDraft(): Meal {
  return {
    name: "",
    calories: Number.NaN,
    protein: Number.NaN,
    carbs: Number.NaN,
    fat: Number.NaN,
  };
}

export function MealPhotoLog({
  account,
  onProteinChange,
}: {
  account: string;
  onProteinChange?: (proteinG: number) => void;
}) {
  const [draft, setDraft] = useState<Meal | null>(null);
  const [photo, setPhoto] = useState<string | null>(null);
  const [photoFile, setPhotoFile] = useState<File | null>(null);
  const [estimating, setEstimating] = useState(false);
  const [saved, setSaved] = useState<MealEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState("");
  const tier = useCurrentTier();
  const [paywallOpen, setPaywallOpen] = useState(false);
  const aiLocked = tierRank(tier) < 1;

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

  async function stagePhoto(file: File) {
    setBusy(true);
    setDraft(null);
    setPhoto(null);
    setPhotoFile(null);
    setStatus("Preparing your photo…");
    try {
      const thumbnail = await preparePhoto(file);
      setPhoto(thumbnail);
      setPhotoFile(file);
      setDraft(blankDraft());
      setStatus("Photo ready. Enter the meal name and macros, or tap Estimate with AI, then save.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "Couldn’t prepare this photo.");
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
          photoThumbnail: photo ?? undefined,
        },
      });
      if (!result.ok) {
        setStatus(result.error);
        return;
      }
      setSaved([...saved, result.data.meal]);
      setDraft(null);
      setPhoto(null);
      setPhotoFile(null);
      updateLocalProtein(ensureToday().proteinG + result.data.meal.protein);
      setStatus("Meal saved to your account.");
    } catch {
      setStatus("Couldn’t save this meal to your account. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function estimateFromPhoto() {
    if (aiLocked) {
      setPaywallOpen(true);
      return;
    }
    if (!draft || estimating) return;
    setEstimating(true);
    setStatus("Estimating with AI… this can take a minute.");
    try {
      const blob = photoFile ?? (photo ? await (await fetch(photo)).blob() : null);
      if (!blob) throw new Error("Add a photo first.");
      const attachment = await uploadAiBlob(blob);
      const reviewed = await reviewAiMedia("meal", [attachment]);
      const result = reviewed.result;
      const num = (value: unknown) => (typeof value === "number" ? value : Number.NaN);
      setDraft({
        ...draft,
        name: typeof result.name === "string" && result.name.trim() ? result.name : draft.name,
        calories: num(result.kcal),
        protein: num(result.protein),
        carbs: num(result.carbs),
        fat: num(result.fat),
      });
      setStatus("AI estimate filled in — check and edit the amounts before saving.");
    } catch (error) {
      setStatus(error instanceof Error ? error.message : "AI estimate is unavailable right now.");
    } finally {
      setEstimating(false);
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
        Take a clear photo of your plate or choose one, then enter the meal name and macros yourself
        — or tap Estimate with AI to prefill a suggestion you can edit before saving. Only attach
        photos you have the right to share. A small preview may be saved with the meal in your
        account; AI-estimate uploads are processed once by FitMentor AI, then deleted.
      </p>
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
              disabled={busy || saving}
              onChange={(event) => {
                const file = event.currentTarget.files?.[0];
                if (file) void stagePhoto(file);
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
              src={photo}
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
          <div className="flex flex-wrap gap-3">
            <button
              className="min-h-11 inline-flex items-center gap-2 rounded-full bg-orange px-5 text-sm font-semibold text-white disabled:opacity-50"
              type="button"
              onClick={() => void estimateFromPhoto()}
              disabled={estimating || saving || loading || !photo}
            >
              {aiLocked ? (
                <Lock className="h-4 w-4" aria-hidden="true" />
              ) : (
                <Sparkles className="h-4 w-4" aria-hidden="true" />
              )}
              {estimating
                ? "Estimating…"
                : aiLocked
                  ? "Estimate with AI · Plus"
                  : "Estimate with AI"}
            </button>
            <button
              className="min-h-11 rounded-full bg-foreground px-6 text-sm font-semibold text-background disabled:opacity-50"
              type="submit"
              disabled={saving || loading}
            >
              {saving ? "Saving…" : "Save meal"}
            </button>
            <button
              type="button"
              className="min-h-11 rounded-full border border-border px-5 text-sm font-semibold"
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setPhoto(null);
                setPhotoFile(null);
                setStatus("");
              }}
            >
              Cancel
            </button>
          </div>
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
      <PaywallDialog open={paywallOpen} preselected="pro" onClose={() => setPaywallOpen(false)} />
    </section>
  );
}
