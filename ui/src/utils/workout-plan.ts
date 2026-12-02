import type { WorkoutDay } from "@fitmentor/shared";
import { z } from "zod";

const exercise = z.object({
  name: z.string().trim().min(1),
  sets: z.number().int().positive(),
  reps: z.union([z.string(), z.number().positive()]).transform(String),
  rest: z.string(),
  muscles: z.array(z.string()),
  tips: z.string(),
  alt: z.string().optional(),
  emoji: z.string().optional(),
  mistakes: z.string().optional(),
});

const planSchema = z
  .array(
    z.object({
      title: z.string().trim().min(1),
      focus: z.string(),
      exercises: z.array(exercise).min(1),
    }),
  )
  .min(1);

export function readWorkoutPlan(response: unknown): WorkoutDay[] {
  const body = response as { data?: { plan?: unknown }; plan?: unknown } | null;
  const parsed = planSchema.safeParse(body?.data?.plan ?? body?.plan);
  return parsed.success ? parsed.data : [];
}

export function todayWorkoutIndex(planLength: number, date = new Date()): number {
  return planLength > 0 ? date.getDay() % planLength : 0;
}
