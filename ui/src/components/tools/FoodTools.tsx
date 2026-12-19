import { useState } from "react";
import { TrendingDown, TrendingUp } from "lucide-react";
import type { Profile } from "@/utils/profile";
import { ToolShell } from "./ToolSections";

export function CalorieTimeline({ profile }: { profile: Profile | null }) {
  const [weeks, setWeeks] = useState(12);
  const [dailyDeficit, setDailyDeficit] = useState(400);

  if (!profile) {
    return (
      <ToolShell title="Calorie timeline">
        <p className="text-sm text-muted-foreground">
          Complete onboarding to see your calorie timeline.
        </p>
      </ToolShell>
    );
  }

  const weeklyDeficit = dailyDeficit * 7;
  const kgPerWeekFat = weeklyDeficit / 7700;
  const kgPerWeekMuscle = weeklyDeficit / 5500;
  const totalLoss = (kgPerWeekFat * weeks).toFixed(1);
  const totalGain = (kgPerWeekMuscle * weeks).toFixed(1);
  const projectedWeightLoss = (profile.weightKg - Number(totalLoss)).toFixed(1);
  const projectedWeightGain = (profile.weightKg + Number(totalGain)).toFixed(1);

  return (
    <ToolShell
      title="Calorie timeline"
      description="A projection, not a promise. Sleep, steps, and consistency move these lines."
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="rounded-2xl border border-border bg-background p-5">
          <div className="flex items-baseline justify-between">
            <p className="text-sm font-medium">Daily deficit / surplus</p>
            <p className="text-lg font-medium tabular-nums text-orange">{dailyDeficit}</p>
          </div>
          <input
            id="daily-deficit"
            type="range"
            min={100}
            max={800}
            step={50}
            value={dailyDeficit}
            onChange={(e) => setDailyDeficit(Number(e.target.value))}
            className="mt-4 w-full accent-orange"
          />
          <div className="mt-2 flex justify-between text-[10px] text-muted-foreground">
            <span>100</span>
            <span>800 kcal</span>
          </div>
        </div>
        <div className="rounded-2xl border border-border bg-background p-5">
          <div className="flex items-baseline justify-between">
            <p className="text-sm font-medium">Timeline</p>
            <p className="text-lg font-medium tabular-nums text-orange">{weeks} wk</p>
          </div>
          <input
            id="timeline-weeks"
            type="range"
            min={4}
            max={12}
            step={4}
            value={weeks}
            onChange={(e) => setWeeks(Number(e.target.value))}
            className="mt-4 w-full accent-orange"
          />
          <div className="mt-2 flex justify-between text-[10px] text-muted-foreground">
            <span>4 weeks</span>
            <span>12 weeks</span>
          </div>
        </div>
      </div>

      <div className="mt-6 grid gap-4 sm:grid-cols-2">
        <div className="relative overflow-hidden rounded-2xl bg-ink p-5 text-cream">
          <TrendingDown className="h-4 w-4 text-orange" />
          <p className="mt-4 text-3xl font-medium tabular-nums">{totalLoss} kg</p>
          <p className="mt-1 text-xs text-cream/60">Fat loss projection</p>
          <p className="mt-4 text-xs text-cream/45">Weight: {projectedWeightLoss} kg</p>
        </div>
        <div className="relative overflow-hidden rounded-2xl border border-border bg-card p-5">
          <TrendingUp className="h-4 w-4 text-orange" />
          <p className="mt-4 text-3xl font-medium tabular-nums">{totalGain} kg</p>
          <p className="mt-1 text-xs text-muted-foreground">Muscle gain projection</p>
          <p className="mt-4 text-xs text-muted-foreground">Weight: {projectedWeightGain} kg</p>
        </div>
      </div>
      <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
        Based on 7,700 kcal ≈ 1 kg fat and 5,500 kcal ≈ 1 kg muscle. Actual results vary.
      </p>
    </ToolShell>
  );
}
