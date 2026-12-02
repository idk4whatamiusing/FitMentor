import assert from "node:assert/strict";
import test from "node:test";
import { readWorkoutPlan, todayWorkoutIndex } from "../src/utils/workout-plan.ts";

const exercise = {
  name: "Bodyweight Squat",
  sets: 3,
  reps: "12",
  rest: "60s",
  muscles: ["Quads"],
  tips: "Lower with control.",
};
const plan = [{ title: "Leg Day", focus: "Lower body", exercises: [exercise] }];

test("reads both plan response envelopes and normalizes numeric reps", () => {
  assert.deepEqual(readWorkoutPlan({ data: { plan } }), plan);
  assert.deepEqual(
    readWorkoutPlan({ plan: [{ ...plan[0], exercises: [{ ...exercise, reps: 12 }] }] }),
    plan,
  );
});

test("rejects missing, empty or broken plans so the profile routine can display", () => {
  for (const value of [
    undefined,
    { error: "workout plan not found" },
    { data: { plan: [] } },
    { plan: [{ ...plan[0], exercises: [] }] },
    { plan: [{ ...plan[0], exercises: [{ ...exercise, muscles: "Quads" }] }] },
  ]) {
    assert.deepEqual(readWorkoutPlan(value), []);
  }
});

test("chooses the same day index regardless of which screen calls it", () => {
  const wednesday = new Date(2026, 11, 2, 12);
  assert.equal(todayWorkoutIndex(4, wednesday), 3);
  assert.equal(todayWorkoutIndex(2, wednesday), 1);
  assert.equal(todayWorkoutIndex(0, wednesday), 0);
});
