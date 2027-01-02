import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const assetsDir = path.join(root, "dist", "assets");
const maxChunkBytes = Number(process.env.BUNDLE_MAX_CHUNK_BYTES ?? 500_000);
const maxTotalBytes = Number(process.env.BUNDLE_MAX_TOTAL_BYTES ?? 2_500_000);

let files;
try {
  files = await readdir(assetsDir);
} catch {
  console.error(`Bundle check failed: ${assetsDir} not found. Run npm run build first.`);
  process.exit(1);
}

const jsFiles = files.filter((file) => file.endsWith(".js")).sort();
let total = 0;
let largest = { name: "", size: 0 };
for (const file of jsFiles) {
  const size = (await stat(path.join(assetsDir, file))).size;
  total += size;
  if (size > largest.size) largest = { name: file, size };
}

console.log(
  `Client JS: ${jsFiles.length} files, ${(total / 1024).toFixed(0)} KiB total, ` +
    `largest ${largest.name} ${(largest.size / 1024).toFixed(0)} KiB`,
);

const failures = [];
if (largest.size > maxChunkBytes) {
  failures.push(`largest chunk ${largest.name} is ${largest.size} bytes (limit ${maxChunkBytes})`);
}
if (total > maxTotalBytes) {
  failures.push(`total client JS is ${total} bytes (limit ${maxTotalBytes})`);
}
if (failures.length > 0) {
  console.error(`Bundle budget exceeded:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("Bundle budget OK");
