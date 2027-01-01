import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const PHOTO = join(dirname(fileURLToPath(import.meta.url)), "generated-evidence.jpg");

// 16x16 JPEG used when mocked tests run without the live backend fixture writer.
const MINIMAL_JPEG = Buffer.from(
  "/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAb/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABQb/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCEAUYF/9k=",
  "base64",
);

export function ensureEvidenceFixture(): void {
  mkdirSync(dirname(PHOTO), { recursive: true });
  if (!existsSync(PHOTO)) writeFileSync(PHOTO, MINIMAL_JPEG);
}
