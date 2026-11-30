export type MilestoneKind = "streak" | "workouts" | "logged_days";

export interface MilestoneAward {
  kind: string;
  threshold: number;
  awarded_at: string;
}

export interface MilestoneStats {
  streak: number;
  workouts: number;
  loggedDays: number;
}

export interface MilestonesResponse {
  milestones: MilestoneAward[];
  stats: MilestoneStats;
}

export function emptyMilestones(): MilestonesResponse {
  return { milestones: [], stats: { streak: 0, workouts: 0, loggedDays: 0 } };
}

export function milestoneLabel(award: Pick<MilestoneAward, "kind" | "threshold">): string {
  if (award.kind === "streak") return `${award.threshold}-day streak`;
  if (award.kind === "workouts") {
    return `${award.threshold} workout${award.threshold === 1 ? "" : "s"}`;
  }
  if (award.kind === "logged_days") return `${award.threshold} days logged`;
  return `${award.threshold} ${award.kind.replaceAll("_", " ")}`;
}

export function milestoneDescription(award: Pick<MilestoneAward, "kind" | "threshold">): string {
  if (award.kind === "streak") {
    return "Consecutive days with a workout, water, or protein logged.";
  }
  if (award.kind === "workouts") {
    return award.threshold === 1
      ? "The first session is the hardest one to start."
      : "Sessions completed and logged in FitMentor.";
  }
  if (award.kind === "logged_days") {
    return "Days with at least one health signal logged.";
  }
  return "Earned from your logs.";
}
