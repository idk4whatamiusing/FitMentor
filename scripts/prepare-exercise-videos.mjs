import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const videos = JSON.parse(readFileSync(join(root, "ui/src/data/exercise-videos.json"), "utf8"));
const destination = join(root, "ui/dist/videos/exercises");
const temporary = mkdtempSync(join(tmpdir(), "fitmentor-video-build-"));
const library = new Set(videos.map((video) => video.slug));

if (videos.length !== 16 || library.size !== 16) {
  throw new Error("Expected 16 unique exercise tutorials");
}
mkdirSync(destination, { recursive: true });

for (const video of videos) {
  const downloaded = join(temporary, `${video.slug}.source.${video.format}`);
  const output = join(destination, `${video.slug}.mp4`);
  execFileSync("curl", [
    "--fail", "--location", "--retry", "3", "--silent", "--show-error",
    "--user-agent", "FitMentor/1.0 (exercise tutorial library)",
    "--output", downloaded, video.source,
  ], { stdio: "inherit", timeout: 120_000 });

  if (video.format === "webm" || video.silent) {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y", "-i", downloaded, "-an",
      "-vf", "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v", "libx264", "-preset", "fast", "-crf", video.silent ? "31" : "27",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", output,
    ], { stdio: "inherit", timeout: 180_000 });
  } else {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y", "-i", downloaded, "-an",
      "-c:v", "copy", "-movflags", "+faststart", output,
    ], { stdio: "inherit", timeout: 120_000 });
  }

  const codec = execFileSync("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name",
    "-of", "default=noprint_wrappers=1:nokey=1", output,
  ], { encoding: "utf8" }).trim();
  const duration = Number(execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", output,
  ], { encoding: "utf8" }).trim());
  const bytes = statSync(output).size;
  if (codec !== "h264" || !Number.isFinite(duration) || duration <= 0 ||
      bytes < 1000 || bytes >= 25 * 1024 * 1024) {
    throw new Error(`Invalid Pages video for ${video.name}: ${codec}, ${bytes} bytes, ${duration}s`);
  }
  console.log(`${video.name}: ${duration.toFixed(1)}s, ${(bytes / 1_000_000).toFixed(1)} MB`);
}

// TanStack's generated Worker route catches every path unless static files are excluded.
const routesPath = join(root, "ui/dist/_routes.json");
const routes = JSON.parse(readFileSync(routesPath, "utf8"));
routes.exclude = [
  ...new Set([...routes.exclude, ...videos.map((video) => `/videos/exercises/${video.slug}.mp4`)]),
];
writeFileSync(routesPath, `${JSON.stringify(routes, null, 2)}\n`);
