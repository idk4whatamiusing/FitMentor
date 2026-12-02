import { useRef, useState } from "react";
import type { DailyLog } from "@fitmentor/shared";
import { cn } from "@/utils/cn";

const DAY_MS = 86_400_000;
const WEEKS = 13;
const dateLabel = new Intl.DateTimeFormat("en-IN", { dateStyle: "full", timeZone: "UTC" });
const calendarNumber = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const levels = [
  "bg-muted",
  "bg-orange/20",
  "bg-orange/35",
  "bg-orange/55",
  "bg-orange/75",
  "bg-orange",
];

function completedHabits(log?: DailyLog) {
  return log
    ? Number(log.workoutDone) +
        Number(log.proteinG > 0) +
        Number(log.water >= 8) +
        Number(log.sleep >= 7) +
        Number(log.steps >= 8000)
    : 0;
}

export function HabitCalendar({ logs }: { logs: Record<string, DailyLog> }) {
  const now = new Date();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = today - (now.getUTCDay() + (WEEKS - 1) * 7) * DAY_MS;
  const days = Array.from({ length: (today - start) / DAY_MS + 1 }, (_, index) => {
    const date = new Date(start + index * DAY_MS);
    const key = date.toISOString().slice(0, 10);
    const log = logs[key];
    return {
      key,
      label: dateLabel.format(date),
      score: completedHabits(log),
      weight:
        log?.weightKg && log.weightKg > 0
          ? `${calendarNumber.format(log.weightKg)} kg`
          : "Not logged",
      protein:
        log?.proteinG && log.proteinG > 0
          ? `${calendarNumber.format(log.proteinG)} g`
          : "Not logged",
    };
  });
  const [selected, setSelected] = useState<string>();
  const [hovered, setHovered] = useState<string>();
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const active = days.find((day) => day.key === selected) ?? days[days.length - 1];
  const detail = days.find((day) => day.key === hovered) ?? active;

  return (
    <div className="mt-5">
      <div className="mb-3 space-y-1 text-sm tabular-nums" aria-live="polite" aria-atomic="true">
        <p>
          {detail.label} <span className="font-semibold">{detail.score * 20}% complete</span>
        </p>
        <dl className="flex flex-wrap gap-x-5 gap-y-1 text-muted-foreground">
          <div className="flex gap-1">
            <dt>Weight</dt>
            <dd>{detail.weight}</dd>
          </div>
          <div className="flex gap-1">
            <dt>Protein</dt>
            <dd>{detail.protein}</dd>
          </div>
        </dl>
      </div>
      <div role="group" aria-label="Daily completion over the last 13 weeks">
        <div className="grid w-full max-w-[32rem] grid-flow-col grid-cols-[repeat(13,minmax(0,1fr))] grid-rows-7 gap-1">
          {days.map((day, index) => (
            <button
              key={day.key}
              ref={(element) => {
                buttons.current[index] = element;
              }}
              type="button"
              aria-label={`${day.label}, ${day.score * 20}% complete`}
              aria-pressed={active.key === day.key}
              tabIndex={active.key === day.key ? 0 : -1}
              onClick={() => setSelected(day.key)}
              onFocus={() => {
                setSelected(day.key);
                setHovered(undefined);
              }}
              onPointerEnter={() => setHovered(day.key)}
              onPointerLeave={() => setHovered(undefined)}
              onKeyDown={(event) => {
                const offset = { ArrowUp: -1, ArrowDown: 1, ArrowLeft: -7, ArrowRight: 7 }[
                  event.key
                ];
                if (offset === undefined) return;
                event.preventDefault();
                buttons.current[index + offset]?.focus();
              }}
              className={cn(
                "aspect-square rounded-[3px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground",
                levels[day.score],
                active.key === day.key && "ring-1 ring-inset ring-foreground/70",
              )}
            />
          ))}
        </div>
      </div>
      <div className="mt-3 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span>0%</span>
        {levels.map((level) => (
          <span key={level} aria-hidden="true" className={cn("h-3 w-3 rounded-[2px]", level)} />
        ))}
        <span>100%</span>
      </div>
    </div>
  );
}
