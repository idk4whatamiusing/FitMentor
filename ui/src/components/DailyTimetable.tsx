import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { Link } from "@tanstack/react-router";
import { proxyMealPlan } from "@/services/api-proxy";
import type { WorkoutDay } from "@fitmentor/shared";

const mealTimes = ["08:00", "13:00", "16:30", "20:00"];

export function DailyTimetable({ workout }: { workout?: WorkoutDay }) {
  const getMealPlan = useServerFn(proxyMealPlan);
  const [meals, setMeals] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    getMealPlan()
      .then((result) => {
        const response = result as { data?: { plan?: unknown }; plan?: unknown } | null;
        const plan = response?.data?.plan ?? response?.plan;
        const first = (Array.isArray(plan) ? plan[0] : plan) as { meals?: unknown[] } | undefined;
        const items = Array.isArray(first?.meals) ? first.meals : [];
        if (active)
          setMeals(
            items
              .flatMap((item) => {
                const name = (item as { name?: unknown } | null)?.name;
                return typeof name === "string" && name.trim() ? [name] : [];
              })
              .slice(0, mealTimes.length),
          );
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [getMealPlan]);

  const entries = meals.map((title, index) => ({
    title,
    time: mealTimes[index],
    category: "Meal",
  }));
  if (workout) entries.push({ title: workout.title, time: "18:00", category: "Workout" });
  entries.sort((a, b) => a.time.localeCompare(b.time));

  return (
    <section className="mt-6 rounded-[2rem] border border-border bg-card p-5 sm:p-7">
      <h2 className="text-xl font-semibold">Today’s timetable</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Suggested local times for your workouts and meals.
      </p>
      <ol className="mt-5 divide-y divide-border">
        {entries.map(({ time, title, category }) => (
          <li key={time} className="grid grid-cols-[3.5rem_1fr] gap-3 py-3">
            <time
              dateTime={time}
              className="py-1 text-xs font-semibold tabular-nums text-muted-foreground"
            >
              {time}
            </time>
            <div
              className={
                category === "Workout"
                  ? "rounded-xl bg-orange/15 px-3 py-2"
                  : "rounded-xl bg-secondary px-3 py-2"
              }
            >
              <p className="text-xs text-muted-foreground">{category}</p>
              <p className="font-medium">{title}</p>
            </div>
          </li>
        ))}
      </ol>
      {!meals.length && (
        <p className="mt-3 text-sm text-muted-foreground">
          {loading ? "Loading meals…" : "Your meal plan is not available yet."}
        </p>
      )}
      {!workout && (
        <p className="mt-3 text-sm text-muted-foreground">Save your profile to get a workout.</p>
      )}
      <Link
        to="/food"
        className="mt-4 inline-block text-sm font-semibold underline underline-offset-4"
      >
        View food plan
      </Link>
    </section>
  );
}
