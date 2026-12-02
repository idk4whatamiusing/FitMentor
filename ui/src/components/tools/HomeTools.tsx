import { useEffect, useState } from "react";
import { Footprints, Moon, Scale } from "lucide-react";
import { toast } from "sonner";
import { ProgressBar } from "@/components/editorial";
import { proxyToolAdvice } from "@/services/api-proxy";
import { loadLogs, saveLog, todayKey, last7, type DailyLog } from "@/utils/habits";
import { useProfile } from "@/utils/profile";
import { AdviceBox, AIButton, BigNumber, ToolGroup, ToolShell } from "./ToolSections";

export function HomeTools() {
  return (
    <ToolGroup
      title="Health trackers"
      tools={[
        { label: "BMI", icon: Scale, component: BMIAnalyzer },
        { label: "Sleep", icon: Moon, component: SleepTracker },
        { label: "Steps", icon: Footprints, component: StepsTracker },
      ]}
    />
  );
}

function BMIAnalyzer() {
  const { profile } = useProfile();
  const [weight, setWeight] = useState("");
  const [height, setHeight] = useState("");
  const [aiTips, setAiTips] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (profile) {
      setWeight(String(profile.weightKg));
      setHeight(String(profile.heightCm));
    }
  }, [profile]);

  const hM = Number(height) / 100;
  const bmi = Number(weight) / (hM * hM);
  const showResult = weight && height && Number(weight) > 0 && Number(height) > 0;
  const category =
    bmi < 18.5 ? "Underweight" : bmi < 25 ? "Normal" : bmi < 30 ? "Overweight" : "Obese";

  const getAiRecommendations = async () => {
    setLoading(true);
    try {
      const data = await proxyToolAdvice({ data: { path: "/v1/tools/bmi-advice" } });
      const tips = data.tips;
      setAiTips(
        tips && tips.length > 0
          ? tips.join("\n")
          : "Your daily AI tips aren’t available yet. Check again later.",
      );
    } catch {
      setAiTips("Failed to get AI recommendations. Try again.");
    }
    setLoading(false);
  };

  return (
    <ToolShell
      title="BMI analyzer"
      description="Body mass index is a rough screen, not a verdict. Use it with the mirror and the bar."
    >
      <div className="grid gap-6 sm:grid-cols-2">
        <label className="block">
          <span className="label-micro text-muted-foreground">Weight</span>
          <span className="mt-2 flex items-end gap-2 border-b-2 border-border pb-2 focus-within:border-orange">
            <input
              id="bmi-weight"
              type="number"
              value={weight}
              onChange={(e) => setWeight(e.target.value)}
              placeholder="70"
              className="w-full bg-transparent text-3xl font-medium tabular-nums outline-none"
            />
            <span className="pb-1 text-xs text-muted-foreground">kg</span>
          </span>
        </label>
        <label className="block">
          <span className="label-micro text-muted-foreground">Height</span>
          <span className="mt-2 flex items-end gap-2 border-b-2 border-border pb-2 focus-within:border-orange">
            <input
              id="bmi-height"
              type="number"
              value={height}
              onChange={(e) => setHeight(e.target.value)}
              placeholder="175"
              className="w-full bg-transparent text-3xl font-medium tabular-nums outline-none"
            />
            <span className="pb-1 text-xs text-muted-foreground">cm</span>
          </span>
        </label>
      </div>

      {showResult ? (
        <div className="mt-8 grid gap-6 sm:grid-cols-[0.5fr_0.5fr]">
          <BigNumber label="Your BMI" value={bmi.toFixed(1)} />
          <div className="border-t border-border pt-4">
            <p className="label-micro text-muted-foreground">Category</p>
            <p className="mt-2 text-2xl font-medium text-orange">{category}</p>
          </div>
          <div className="text-sm leading-relaxed text-muted-foreground sm:col-span-2">
            {bmi < 18.5
              ? "Underweight range. A calorie surplus with strength training is the usual path."
              : bmi < 25
                ? "Healthy range. Focus on recomposition or maintenance."
                : bmi < 30
                  ? "Overweight range. A moderate deficit plus regular training helps."
                  : "Obese range. Talk to a doctor before starting an intense program."}
            <span className="mt-2 block text-xs">
              BMI doesn't account for muscle mass. Athletes can read high and still be healthy.
            </span>
          </div>
        </div>
      ) : null}

      {showResult ? (
        <AIButton loading={loading} onClick={getAiRecommendations}>
          AI recommendations
        </AIButton>
      ) : null}
      <AdviceBox text={aiTips} />
    </ToolShell>
  );
}

function SleepTracker() {
  const logs = last7();
  const today = (loadLogs()[todayKey()] ?? {
    date: todayKey(),
    water: 0,
    sleep: 0,
    steps: 0,
    proteinG: 0,
    workoutDone: false,
  }) as DailyLog;
  const [sleepVal, setSleepVal] = useState(today.sleep || 7);
  const [aiTips, setAiTips] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const logSleep = () => {
    saveLog({ ...today, sleep: sleepVal });
    toast.success("Sleep logged");
  };

  const avgSleep =
    logs.reduce((s, l) => s + (l.sleep || 0), 0) / logs.filter((l) => l.sleep).length || 0;
  const score = Math.min(100, Math.round((avgSleep / 8) * 100));
  const status =
    avgSleep < 6 ? "Poor" : avgSleep < 7.5 ? "Fair" : avgSleep < 9 ? "Good" : "Excellent";

  const getSleepTips = async () => {
    setLoading(true);
    try {
      const data = await proxyToolAdvice({ data: { path: "/v1/tools/sleep-advice" } });
      const tips = data.tips;
      setAiTips(
        tips && tips.length > 0
          ? tips.join("\n")
          : "Your daily AI tips aren’t available yet. Check again later.",
      );
    } catch {
      setAiTips("Failed to get AI advice. Try again.");
    }
    setLoading(false);
  };

  return (
    <ToolShell
      title="Sleep tracker"
      description="Recovery is training. Seven nights tell you more than one good one."
    >
      <div className="grid gap-6 sm:grid-cols-3">
        <BigNumber label="Recovery score" value={`${isNaN(score) ? 0 : score}%`} />
        <BigNumber label="Average" value={avgSleep.toFixed(1)} unit="h" />
        <div className="border-t border-border pt-4">
          <p className="label-micro text-muted-foreground">Status</p>
          <p className="mt-2 text-2xl font-medium text-orange">{status}</p>
        </div>
      </div>

      <div className="mt-8 rounded-2xl border border-border bg-background p-5">
        <div className="flex items-baseline justify-between">
          <p className="text-sm font-medium">Tonight's sleep</p>
          <p className="text-2xl font-medium tabular-nums">
            {sleepVal}
            <span className="ml-1 text-xs text-muted-foreground">h</span>
          </p>
        </div>
        <input
          id="sleep-hours"
          type="range"
          min={0}
          max={12}
          value={sleepVal}
          onChange={(e) => setSleepVal(Number(e.target.value))}
          className="mt-4 w-full accent-orange"
        />
        <button
          onClick={logSleep}
          className="mt-4 inline-flex items-center gap-2 rounded-full bg-foreground px-5 py-2 text-xs font-semibold text-background"
        >
          Log sleep
        </button>
      </div>

      <div className="mt-8">
        <p className="label-micro text-muted-foreground">Last 7 days</p>
        <div className="mt-4 flex h-32 items-end gap-2">
          {logs.map((l) => {
            const h = l.sleep || 0;
            const pct = Math.min(100, (h / 10) * 100);
            return (
              <div key={l.date} className="flex flex-1 flex-col items-center gap-2">
                <div
                  className="w-full rounded-t-md bg-orange/80"
                  style={{ height: `${pct}%`, minHeight: pct > 0 ? 8 : 2 }}
                />
                <span className="text-[10px] text-muted-foreground">
                  {new Date(l.date).toLocaleDateString("en-IN", { weekday: "short" })}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      <AIButton loading={loading} onClick={getSleepTips}>
        AI sleep tips
      </AIButton>
      <AdviceBox text={aiTips} />
    </ToolShell>
  );
}

function StepsTracker() {
  const today = (loadLogs()[todayKey()] ?? {
    date: todayKey(),
    water: 0,
    sleep: 0,
    steps: 0,
    proteinG: 0,
    workoutDone: false,
  }) as DailyLog;
  const [stepsVal, setStepsVal] = useState(today.steps || 0);

  const addSteps = (amount: number) => {
    const log = { ...today, steps: Math.min(50000, today.steps + amount) };
    saveLog(log);
    setStepsVal(log.steps);
    if (log.steps >= 10000) toast.success("10k steps milestone");
  };

  const goal = 10000;
  const pct = Math.min(100, (stepsVal / goal) * 100);

  return (
    <ToolShell
      title="Steps"
      description="Walking is the cheapest conditioning you have. Ten thousand is a target, not a law."
    >
      <div className="grid gap-6 sm:grid-cols-2">
        <BigNumber label="Today" value={stepsVal.toLocaleString()} unit="steps" />
        <div className="border-t border-border pt-4">
          <div className="flex items-baseline justify-between">
            <p className="label-micro text-muted-foreground">Goal</p>
            <p className="text-xs tabular-nums text-muted-foreground">10,000</p>
          </div>
          <ProgressBar value={pct} className="mt-3" />
        </div>
      </div>
      <div className="mt-8 grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[500, 1000, 2000, 5000].map((n) => (
          <button
            key={n}
            onClick={() => addSteps(n)}
            className="rounded-full border border-border px-4 py-2.5 text-sm font-medium transition-colors hover:border-foreground/30"
          >
            +{n.toLocaleString()}
          </button>
        ))}
      </div>
      <p className="mt-5 text-xs leading-relaxed text-muted-foreground">
        Walk after meals when you can. It helps digestion and stacks up faster than one long walk.
      </p>
    </ToolShell>
  );
}
