import assert from "node:assert/strict";
import test from "node:test";
import { ensureToday, todayKey } from "../src/utils/habits.ts";

test("today's log can be initialized during server rendering", () => {
  assert.deepEqual(ensureToday(), {
    date: todayKey(),
    water: 0,
    sleep: 0,
    steps: 0,
    proteinG: 0,
    workoutDone: false,
  });
});
