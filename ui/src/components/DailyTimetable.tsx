import { useEffect, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { ChevronLeft, ChevronRight, Dumbbell, Utensils } from "lucide-react";
import { proxyMealPlan } from "@/services/api-proxy";
import type { WorkoutDay } from "@fitmentor/shared";
import { cn } from "@/utils/cn";

const slots = [
  { time: "08:00", meal: 0 },
  { time: "13:00", meal: 1 },
  { time: "16:30", meal: 2 },
  { time: "18:00", workout: true },
  { time: "20:00", meal: 3 },
] as const;

type MealDay = { weekday?: number; meals?: { name?: string }[] };

export function DailyTimetable({ plan }: { plan: WorkoutDay[] }) {
  const getMealPlan = useServerFn(proxyMealPlan);
  const [mealDays, setMealDays] = useState<MealDay[]>([]);
  const [loading, setLoading] = useState(true);
  const [weekOffset, setWeekOffset] = useState(0);
  const [filter, setFilter] = useState<"all" | "workout" | "meal">("all");
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const [selectedDay, setSelectedDay] = useState(() => (today.getDay() + 6) % 7);

  useEffect(() => {
    let active = true;
    getMealPlan()
      .then((result) => {
        const response = result as { data?: { plan?: unknown }; plan?: unknown } | null;
        const value = response?.data?.plan ?? response?.plan;
        if (active) setMealDays(Array.isArray(value) ? value : value ? [value] : []);
      })
      .catch(() => undefined)
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [getMealPlan]);

  const monday = new Date(today);
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7) + weekOffset * 7);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(monday);
    date.setDate(monday.getDate() + index);
    return date;
  });

  const currentWeek = weekOffset === 0;
  return (
    <section
      className="mt-6 overflow-hidden rounded-[2rem] border border-border bg-card p-5 sm:p-7 lg:p-9"
      aria-labelledby="schedule-title"
    >
      <p className="text-center text-xs font-semibold uppercase tracking-[0.2em] text-muted-foreground">
        Schedule
      </p>
      <h2
        id="schedule-title"
        className="mt-3 text-balance text-center text-2xl font-semibold tracking-tight sm:text-4xl"
      >
        Your week, at a glance.
      </h2>
      <p className="mt-2 text-center text-sm text-muted-foreground">
        Suggested local times for your plan. Move through the weeks to see what is ahead.
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2" aria-label="Filter schedule">
        {(
          [
            ["all", "All"],
            ["workout", "Workouts"],
            ["meal", "Meals"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
            className={cn(
              "min-h-11 rounded-full border px-5 text-sm font-medium transition-colors",
              filter === key
                ? "border-foreground bg-foreground text-background"
                : "border-border hover:border-foreground/40",
            )}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="mt-8 flex items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setWeekOffset((n) => n - 1)}
          aria-label="Previous week"
          className="flex h-11 w-11 items-center justify-center rounded-full border border-border hover:border-foreground/50"
        >
          <ChevronLeft className="h-5 w-5" />
        </button>
        <div className="text-center text-sm font-semibold">
          {days[0].toLocaleDateString(undefined, { month: "short", day: "numeric" })} –{" "}
          {days[6].toLocaleDateString(undefined, {
            month: "short",
            day: "numeric",
            year: "numeric",
          })}
          {currentWeek ? " · This week" : ""}
        </div>
        <button
          type="button"
          onClick={() => setWeekOffset((n) => n + 1)}
          aria-label="Next week"
          className="flex h-11 w-11 items-center justify-center rounded-full border border-border hover:border-foreground/50"
        >
          <ChevronRight className="h-5 w-5" />
        </button>
      </div>

      <div
        className="mt-5 overflow-x-auto pb-2"
        role="region"
        aria-label="Weekly workout and meal timetable"
        tabIndex={0}
      >
        <div className="min-w-[750px]">
          <div className="grid grid-cols-[52px_repeat(7,minmax(0,1fr))] gap-1.5">
            <div aria-hidden="true" />
            {days.map((date, dayIndex) => (
              <button
                key={date.toDateString()}
                type="button"
                aria-pressed={selectedDay === dayIndex}
                onClick={() => setSelectedDay(dayIndex)}
                className={cn(
                  "min-h-12 rounded-xl border-b-2 text-sm font-medium tabular-nums",
                  selectedDay === dayIndex
                    ? "border-foreground bg-secondary text-foreground"
                    : "border-border text-muted-foreground hover:text-foreground",
                )}
              >
                {date.toLocaleDateString(undefined, { weekday: "short", day: "numeric" })}
              </button>
            ))}
            {slots.map((slot) => (
              <div key={slot.time} className="contents">
                <time
                  dateTime={slot.time}
                  className="self-start pt-3 text-xs font-medium tabular-nums text-muted-foreground"
                >
                  {slot.time}
                </time>
                {days.map((date, dayIndex) => {
                  const isWorkout = "workout" in slot;
                  const workout = plan.length ? plan[date.getDay() % plan.length] : undefined;
                  const mealDay = !currentWeek
                    ? undefined
                    : mealDays.length === 7
                      ? (mealDays.find((day) => day.weekday === dayIndex) ?? mealDays[dayIndex])
                      : date.toDateString() === today.toDateString()
                        ? mealDays[0]
                        : undefined;
                  const meal = "meal" in slot ? mealDay?.meals?.[slot.meal]?.name : undefined;
                  const title = isWorkout ? workout?.title : meal;
                  const visible =
                    title &&
                    (filter === "all" || (isWorkout ? filter === "workout" : filter === "meal"));
                  return (
                    <div
                      key={`${date.toDateString()}-${slot.time}`}
                      className={cn(
                        "min-h-24 rounded-xl p-2.5",
                        selectedDay === dayIndex ? "bg-secondary/50" : "bg-secondary/20",
                      )}
                    >
                      {visible && (
                        <div
                          className={cn(
                            "flex h-full flex-col rounded-xl p-2.5",
                            isWorkout
                              ? "bg-orange/20"
                              : slot.time === "08:00"
                                ? "bg-blue-100 text-slate-900"
                                : slot.time === "13:00"
                                  ? "bg-green-100 text-slate-900"
                                  : "bg-pink-100 text-slate-900",
                          )}
                        >
                          {isWorkout ? (
                            <Dumbbell className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <Utensils className="h-4 w-4" aria-hidden="true" />
                          )}
                          <span className="mt-auto line-clamp-2 text-xs font-semibold leading-snug">
                            {title}
                          </span>
                          <span className="mt-1 text-[10px] text-muted-foreground">
                            {isWorkout ? `${workout?.exercises.length ?? 0} moves` : "Meal"}
                          </span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      </div>
      {!mealDays.length && (
        <p className="mt-3 text-sm text-muted-foreground">
          {loading ? "Loading meals…" : "Meal plan unavailable right now."}
        </p>
      )}
      {currentWeek && mealDays.length > 0 && mealDays.length < 7 && (
        <p className="mt-3 text-sm text-muted-foreground">
          Only today’s meal plan is available until your weekly menu is ready.
        </p>
      )}
      {!currentWeek && (
        <p className="mt-3 text-sm text-muted-foreground">
          Meal plans are available for the current week only.
        </p>
      )}
      {!plan.length && (
        <p className="mt-2 text-sm text-muted-foreground">Save your profile to see workouts.</p>
      )}
    </section>
  );
}
