import { cn } from "@/utils/cn";

export function fmtDate(value: string | null | undefined): string {
  if (!value) return "—";
  const parsed = new Date(value.replace(" ", "T").replace(/\+00$/, "+00:00"));
  if (Number.isNaN(parsed.getTime())) return value.slice(0, 10);
  return parsed.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
}

export function Sparkline({ values }: { values: number[] }) {
  if (values.length === 0) return null;
  const max = Math.max(1, ...values);
  const step = 100 / Math.max(1, values.length - 1);
  const points = values
    .map((v, i) => `${(i * step).toFixed(1)},${(26 - (v / max) * 24).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox="0 0 100 28" className="mt-2 h-7 w-full" preserveAspectRatio="none" aria-hidden>
      <polyline points={points} fill="none" strokeWidth="2" className="stroke-orange" />
    </svg>
  );
}

export function DeltaChip({ changePct }: { changePct: number | null }) {
  if (changePct === null) {
    return <span className="text-[11px] text-muted-foreground">— vs prev</span>;
  }
  const arrow = changePct > 0 ? "▲" : changePct < 0 ? "▼" : "—";
  return (
    <span
      className={cn(
        "text-[11px] font-semibold",
        changePct > 0 ? "text-orange" : changePct < 0 ? "text-red-500" : "text-muted-foreground",
      )}
    >
      {arrow} {Math.abs(changePct)}% vs prev
    </span>
  );
}

export const FEATURE_LABELS: Record<string, string> = {
  chat: "Coach chat",
  meal: "Meal photo check",
  prescription: "Prescription check",
  form: "Form check",
  planner: "Planner generation",
  api: "Internal API",
};
