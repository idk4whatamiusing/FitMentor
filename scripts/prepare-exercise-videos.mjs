import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const videos = JSON.parse(readFileSync(join(root, "ui/src/data/exercise-videos.json"), "utf8"));
const narrations = JSON.parse(readFileSync(join(root, "scripts/exercise-narrations.json"), "utf8"));
const destination = join(root, "ui/dist/videos/exercises");
const temporary = mkdtempSync(join(tmpdir(), "fitmentor-video-build-"));
const library = new Set(videos.map((video) => video.slug));

if (videos.length !== 16 || library.size !== 16) {
  throw new Error("Expected 16 unique exercise tutorials");
}
if (Object.keys(narrations).length !== 16 || videos.some((video) => !narrations[video.slug])) {
  throw new Error("Every tutorial needs a spoken cue");
}
mkdirSync(destination, { recursive: true });

function mediaDuration(file) {
  return Number(execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration",
    "-of", "default=noprint_wrappers=1:nokey=1", file,
  ], { encoding: "utf8" }).trim());
}

function timestamp(seconds) {
  const milliseconds = Math.round(seconds * 1000);
  const hours = String(Math.floor(milliseconds / 3_600_000)).padStart(2, "0");
  const minutes = String(Math.floor(milliseconds / 60_000) % 60).padStart(2, "0");
  const remainder = String(Math.floor(milliseconds / 1000) % 60).padStart(2, "0");
  const fraction = String(milliseconds % 1000).padStart(3, "0");
  return `${hours}:${minutes}:${remainder}.${fraction}`;
}

for (const video of videos) {
  const downloaded = join(temporary, `${video.slug}.source.${video.format}`);
  const silent = join(temporary, `${video.slug}.silent.mp4`);
  const output = join(destination, `${video.slug}.mp4`);
  execFileSync("curl", [
    "--fail", "--location", "--retry", "3", "--silent", "--show-error",
    "--user-agent", "FitMentor/1.0 (exercise tutorial library)",
    "--output", downloaded, video.source,
  ], { stdio: "inherit", timeout: 120_000 });

  const trim = [
    ...(video.start === undefined ? [] : ["-ss", String(video.start)]),
    ...(video.duration === undefined ? [] : ["-t", String(video.duration)]),
  ];
  if (video.format !== "mp4" || video.start !== undefined || video.duration !== undefined || video.silent) {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y", "-i", downloaded, "-an",
      ...trim,
      "-vf", "scale='min(1280,iw)':'min(720,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2",
      "-c:v", "libx264", "-preset", "fast", "-crf", video.slug === "plank" ? "31" : "27",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", silent,
    ], { stdio: "inherit", timeout: 180_000 });
  } else {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y", "-i", downloaded, "-an",
      "-c:v", "copy", "-movflags", "+faststart", silent,
    ], { stdio: "inherit", timeout: 120_000 });
  }

  const voice = join(root, "assets/exercise-narration", `${video.slug}.m4a`);
  const spokenDuration = mediaDuration(voice);
  // Poster frame so the player never sits on a black box while loading.
  execFileSync("ffmpeg", [
    "-loglevel", "error", "-y", "-i", silent, "-ss", "1", "-frames:v", "1",
    "-vf", "scale='min(640,iw)':-2", join(destination, `${video.slug}.jpg`),
  ], { stdio: "inherit", timeout: 60_000 });
  const duration = Math.max(mediaDuration(silent), spokenDuration + 0.5);
  execFileSync("ffmpeg", [
    "-loglevel", "error", "-y", "-stream_loop", "-1", "-i", silent, "-i", voice,
    "-map", "0:v:0", "-map", "1:a:0", "-t", String(duration),
    "-af", "apad", "-c:v", "libx264", "-preset", "fast", "-crf", "27",
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "96k",
    "-movflags", "+faststart", output,
  ], { stdio: "inherit", timeout: 180_000 });

  writeFileSync(join(destination, `${video.slug}.vtt`),
    `WEBVTT\n\n00:00:00.000 --> ${timestamp(spokenDuration)}\n${narrations[video.slug]}\n`);
  const codec = execFileSync("ffprobe", [
    "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=codec_name",
    "-of", "default=noprint_wrappers=1:nokey=1", output,
  ], { encoding: "utf8" }).trim();
  const audioCodec = execFileSync("ffprobe", [
    "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name",
    "-of", "default=noprint_wrappers=1:nokey=1", output,
  ], { encoding: "utf8" }).trim();
  const bytes = statSync(output).size;
  if (codec !== "h264" || audioCodec !== "aac" || !Number.isFinite(duration) || duration <= 0 ||
      bytes < 1000 || bytes >= 25 * 1024 * 1024) {
    throw new Error(`Invalid Pages video for ${video.name}: ${codec}/${audioCodec}, ${bytes} bytes, ${duration}s`);
  }
  console.log(`${video.name}: ${duration.toFixed(1)}s, ${(bytes / 1_000_000).toFixed(1)} MB`);
}

// TanStack's generated Worker route catches every path unless static files are excluded.
const routesPath = join(root, "ui/dist/_routes.json");
const routes = JSON.parse(readFileSync(routesPath, "utf8"));
routes.exclude = [
  ...new Set([
    ...routes.exclude.filter((route) => !route.startsWith("/videos/exercises/")),
    "/videos/exercises/*",
  ]),
];
writeFileSync(routesPath, `${JSON.stringify(routes, null, 2)}\n`);
