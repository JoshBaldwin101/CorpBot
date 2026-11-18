import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(resolve(root, "apps/pi/package.json"));
const sharp = require("sharp");
const png = await sharp({ create: { width: 64, height: 64, channels: 3, background: "#224466" } }).png().toBuffer();
const meta = await sharp(png).metadata();
if (meta.format !== "png" || meta.width !== 64 || meta.height !== 64) {
  throw new Error(`sharp returned ${meta.format ?? "unknown"} ${meta.width ?? 0}x${meta.height ?? 0}`);
}
console.log(`sharp processed a ${meta.width}x${meta.height} ${meta.format}`);
