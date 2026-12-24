import { useState } from "react";
import { ExerciseFormCheck } from "./ExerciseFormCheck";
import { PrescriptionCheck } from "./PrescriptionCheck";
import { cn } from "@/utils/cn";

export function TrainTools({ exercises }: { exercises: string[] }) {
  const [tab, setTab] = useState<"form" | "prescription">("form");

  return (
    <section className="mt-6 rounded-[1.75rem] border border-border bg-card p-5 sm:p-7">
      <div className="flex flex-wrap gap-2" aria-label="Injury and form tools">
        {(
          [
            ["form", "Form check"],
            ["prescription", "Prescription guidance"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
            className={cn(
              "min-h-11 rounded-full px-5 text-sm font-semibold",
              tab === key
                ? "bg-foreground text-background"
                : "border border-border text-muted-foreground",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === "form" ? (
        <div className="mt-6">
          <ExerciseFormCheck exercises={exercises} />
        </div>
      ) : (
        <PrescriptionCheck />
      )}
    </section>
  );
}
