import { useState } from "react";
import { CalendarDays, Pill, TrendingDown, TrendingUp } from "lucide-react";
import { useProfile } from "@/utils/profile";
import { ToolGroup, ToolShell } from "./ToolSections";

export function FoodTools() {
  return (
    <ToolGroup
      title="Nutrition tools"
      tools={[
        { label: "Supplements", icon: Pill, component: SupplementGuide },
        { label: "Calories", icon: CalendarDays, component: CalorieTimeline },
      ]}
    />
  );
}

const SUPPLEMENTS = [
  {
    name: "Whey protein",
    when: "Post-workout / anytime",
    why: "Convenient protein source",
    inr: "₹1,500–2,500/kg",
    natural: "Milk, paneer, curd",
  },
  {
    name: "Creatine",
    when: "Daily (3–5 g)",
    why: "Strength and power output",
    inr: "₹600–1,200/500g",
    natural: "Red meat (small amounts)",
  },
  {
    name: "Vitamin D",
    when: "Morning, with food",
    why: "Bone health, immunity",
    inr: "₹200–500/bottle",
    natural: "Sunlight, eggs",
  },
  {
    name: "Omega-3",
    when: "With meals",
    why: "Joint health, inflammation",
    inr: "₹500–1,200/bottle",
    natural: "Fish, flax seeds, walnuts",
  },
  {
    name: "Multivitamin",
    when: "After breakfast",
    why: "General health coverage",
    inr: "₹300–800/bottle",
    natural: "A balanced diet",
  },
  {
    name: "Magnesium",
    when: "Before bed",
    why: "Sleep, muscle recovery",
    inr: "₹400–900/bottle",
    natural: "Nuts, seeds, greens",
  },
];

function SupplementGuide() {
  const [expanded, setExpanded] = useState<string | null>(null);

  return (
    <ToolShell
      title="Supplements"
      description="Optional, not required. Food first, always. Here's what actually has evidence."
    >
      <div className="divide-y divide-border border-y border-border">
        {SUPPLEMENTS.map((s, i) => {
          const open = expanded === s.name;
          return (
            <div key={s.name}>
              <button
                onClick={() => setExpanded(open ? null : s.name)}
                className="flex w-full items-center gap-4 py-4 text-left"
              >
                <span className="label-micro w-6 shrink-0 text-muted-foreground">
                  {String(i + 1).padStart(2, "0")}
                </span>
                <div className="flex-1">
                  <p className="text-sm font-semibold">{s.name}</p>
                  <p className="mt-0.5 text-xs text-muted-foreground">{s.inr}</p>
                </div>
                <span className="text-xl font-light text-muted-foreground">{open ? "−" : "+"}</span>
              </button>
              {open ? (
                <div className="space-y-2 pb-5 pl-10 text-sm leading-relaxed text-muted-foreground">
                  <p>
                    <span className="font-medium text-foreground">When:</span> {s.when}
                  </p>
                  <p>
                    <span className="font-medium text-foreground">Why:</span> {s.why}
                  </p>
                  <p>
                    <span className="font-medium text-foreground">Natural sources:</span>{" "}
                    {s.natural}
                  </p>
                  <p className="text-xs">Check the expiry before buying. Skip anything unsealed.</p>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
        Most supplements are unnecessary when the diet is solid. Spend on good food first.
      </p>
    </ToolShell>
  );
}

function CalorieTimeline() {
  const { profile } = useProfile();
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
