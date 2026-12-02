import { useState } from "react";
import { HeartPulse, Shapes } from "lucide-react";
import { proxyToolAdvice } from "@/services/api-proxy";
import { cn } from "@/utils/cn";
import { AdviceBox, AIButton, ToolGroup, ToolShell } from "./ToolSections";

export function TrainTools() {
  return (
    <ToolGroup
      title="Injury and form"
      tools={[
        { label: "Injury", icon: HeartPulse, component: InjuryAssessment },
        { label: "Form", icon: Shapes, component: FormAnalyzer },
      ]}
    />
  );
}

const INJURY_AREAS = [
  { id: "knee", label: "Knee" },
  { id: "lower_back", label: "Lower back" },
  { id: "shoulder", label: "Shoulder" },
  { id: "wrist", label: "Wrist" },
  { id: "ankle", label: "Ankle" },
  { id: "elbow", label: "Elbow" },
];

function InjuryAssessment() {
  const [painArea, setPainArea] = useState("");
  const [description, setDescription] = useState("");
  const [advice, setAdvice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const getAIAdvice = async () => {
    if (!painArea) return;
    setLoading(true);
    try {
      const data = await proxyToolAdvice({ data: { path: "/v1/tools/injury-advice" } });
      const tips = data.tips;
      setAdvice(
        tips && tips.length > 0
          ? tips.join("\n")
          : "Your daily AI tips aren’t available yet. Check again later.",
      );
    } catch {
      setAdvice("Failed to get AI advice. Try again.");
    }
    setLoading(false);
  };

  return (
    <ToolShell
      title="Injury check"
      description="This is guidance, not a diagnosis. Sharp pain, swelling, or numbness means a doctor."
    >
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {INJURY_AREAS.map((a) => (
          <button
            key={a.id}
            onClick={() => {
              setPainArea(a.id);
              setAdvice(null);
            }}
            className={cn(
              "rounded-2xl border p-4 text-left text-sm font-medium transition-colors",
              painArea === a.id
                ? "border-orange bg-orange/10"
                : "border-border hover:border-foreground/25",
            )}
          >
            {a.label}
          </button>
        ))}
      </div>

      {painArea ? (
        <>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="When does it hurt? Any swelling? How long has it been like this?"
            className="mt-4 w-full resize-none rounded-2xl border border-border bg-background p-4 text-sm outline-none focus:border-orange"
            rows={3}
          />
          <AIButton loading={loading} onClick={getAIAdvice}>
            Get AI advice
          </AIButton>
        </>
      ) : null}
      <AdviceBox text={advice} />
    </ToolShell>
  );
}

const EXERCISE_LIST = [
  "Squat",
  "Deadlift",
  "Bench Press",
  "Overhead Press",
  "Barbell Row",
  "Pull-up",
  "Push-up",
  "Lunge",
  "Plank",
  "Hip Thrust",
  "Bicep Curl",
  "Tricep Extension",
  "Lat Pulldown",
  "Leg Press",
  "Dumbbell Fly",
];

function FormAnalyzer() {
  const [exercise, setExercise] = useState("");
  const [description, setDescription] = useState("");
  const [analysis, setAnalysis] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const analyze = async () => {
    if (!exercise) return;
    setLoading(true);
    try {
      const data = await proxyToolAdvice({ data: { path: "/v1/tools/form-advice" } });
      const tips = data.tips;
      setAnalysis(
        tips && tips.length > 0
          ? tips.join("\n")
          : "Your daily AI form tips aren’t available yet. Check again later.",
      );
    } catch {
      setAnalysis("Failed to analyze. Try again.");
    }
    setLoading(false);
  };

  return (
    <ToolShell
      title="Form check"
      description="Describe the lift the way you'd explain it to a friend. Specifics get better answers."
    >
      <p className="label-micro text-muted-foreground">Exercise</p>
      <div className="mt-3 flex flex-wrap gap-2">
        {EXERCISE_LIST.map((e) => (
          <button
            key={e}
            onClick={() => {
              setExercise(e);
              setAnalysis(null);
            }}
            className={cn(
              "rounded-full border px-3.5 py-1.5 text-xs font-medium transition-colors",
              exercise === e
                ? "border-orange bg-orange/10 text-orange"
                : "border-border text-muted-foreground hover:text-foreground",
            )}
          >
            {e}
          </button>
        ))}
      </div>

      {exercise ? (
        <>
          <textarea
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={`How do you perform the ${exercise.toLowerCase()}? Stance, grip, depth, pain…`}
            className="mt-5 w-full resize-none rounded-2xl border border-border bg-background p-4 text-sm outline-none focus:border-orange"
            rows={3}
          />
          <AIButton loading={loading} onClick={analyze}>
            Analyze form
          </AIButton>
        </>
      ) : null}
      <AdviceBox text={analysis} />
    </ToolShell>
  );
}
