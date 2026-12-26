import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const root = new URL("../../", import.meta.url);
const videos = JSON.parse(readFileSync(new URL("ui/src/data/exercise-videos.json", root), "utf8"));
const constants = readFileSync(new URL("packages/shared/src/constants.ts", root), "utf8");
const narrations = JSON.parse(readFileSync(new URL("scripts/exercise-narrations.json", root), "utf8"));

const libraryBlock = constants.match(/EXERCISE_LIBRARY[^=]*=\s*\[([\s\S]*?)\n\];/)?.[1] ?? "";
const libraryNames = [...libraryBlock.matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1]);

test("every exercise video maps to a library exercise and vice versa", () => {
  assert.deepEqual(
    [...videos.map((v) => v.name)].sort(),
    [...libraryNames].sort(),
  );
});

test("every video has a unique slug and a narration cue", () => {
  assert.equal(new Set(videos.map((v) => v.slug)).size, videos.length);
  for (const video of videos) {
    assert.ok(narrations[video.slug], `missing narration for ${video.slug}`);
    assert.ok(video.source.startsWith("https://"), `invalid source for ${video.slug}`);
  }
  assert.deepEqual(
    Object.keys(narrations).sort(),
    videos.map((v) => v.slug).sort(),
  );
});
