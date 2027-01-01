export const DASHBOARD_PHOTO_MAX_BYTES = 25 * 1024 * 1024;
export const DASHBOARD_PHOTO_MAX_PIXELS = 40_000_000;
export const DASHBOARD_UPLOAD_MAX_BYTES = 4_100_000;

export async function shrinkIfNeeded(file: File): Promise<Blob> {
  if (file.size > DASHBOARD_PHOTO_MAX_BYTES) {
    throw new Error("That photo is too large to process. Keep it under 25 MB.");
  }
  if (file.size <= 4_000_000) return file;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    throw new Error("That photo could not be resized in the browser. Send a PNG or JPEG, or upload a smaller HEIC.");
  }
  try {
    if (bitmap.width * bitmap.height > DASHBOARD_PHOTO_MAX_PIXELS) {
      throw new Error("That photo is too large to process. Keep it under 40 megapixels.");
    }
    let scale = 1;
    let quality = 0.92;
    for (let attempt = 0; attempt < 12; attempt += 1) {
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      context?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
      if (blob && blob.size <= 4_000_000) return blob;
      if (quality > 0.6) quality -= 0.08;
      else scale *= 0.85;
    }
    throw new Error("That photo is too large to upload from the Dashboard. Try a smaller copy.");
  } finally {
    bitmap.close();
  }
}
