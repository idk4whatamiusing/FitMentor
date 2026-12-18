import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const videos = JSON.parse(readFileSync(new URL("../ui/src/data/exercise-videos.json", import.meta.url)));
const upload = process.argv.includes("--upload");
const workdir = mkdtempSync(join(tmpdir(), "fitmentor-videos-"));

if (videos.length !== 16 || new Set(videos.map((video) => video.slug)).size !== 16) {
  throw new Error("Expected 16 unique exercise videos");
}
if (upload && (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID)) {
  throw new Error("Cloudflare API token and account ID are required to upload");
}

for (const video of videos) {
  const downloaded = join(workdir, `${video.slug}.source.${video.format}`);
  const output = join(workdir, `${video.slug}.mp4`);
  execFileSync("curl", [
    "--fail", "--location", "--retry", "3", "--silent", "--show-error",
    "--user-agent", "FitMentor/1.0 (exercise tutorial library)",
    "--output", downloaded, video.source,
  ], { stdio: "inherit", timeout: 120_000 });
  if (video.format === "webm") {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y", "-i", downloaded, "-an",
      "-c:v", "libx264", "-preset", "fast", "-crf", "27",
      "-pix_fmt", "yuv420p", "-movflags", "+faststart", output,
    ], { stdio: "inherit", timeout: 120_000 });
  } else if (video.silent) {
    execFileSync("ffmpeg", [
      "-loglevel", "error", "-y", "-i", downloaded,
      "-an", "-c:v", "copy", "-movflags", "+faststart", output,
    ], { stdio: "inherit", timeout: 120_000 });
  }
  const file = video.format === "mp4" && !video.silent ? downloaded : output;
  const duration = Number(execFileSync("ffprobe", [
    "-v", "error", "-show_entries", "format=duration", "-of", "default=noprint_wrappers=1:nokey=1", file,
  ], { encoding: "utf8" }).trim());
  const bytes = statSync(file).size;
  if (!Number.isFinite(duration) || duration <= 0 || bytes < 1000 || bytes > 40_000_000) {
    throw new Error(`Invalid media for ${video.name}: ${bytes} bytes, ${duration} seconds`);
  }
  if (upload) {
    execFileSync("npx", [
      "--yes", "wrangler@4.116.0", "r2", "object", "put",
      `fitmentor-exercise-videos/tutorials/${video.slug}.mp4`,
      "--file", file, "--content-type", "video/mp4", "--remote",
    ], { stdio: "inherit", timeout: 120_000 });
  }
  console.log(`${video.name}: ${duration.toFixed(1)}s, ${(bytes / 1_000_000).toFixed(1)} MB${upload ? " uploaded" : " verified"}`);
}
console.log(`Local media: ${workdir}`);
