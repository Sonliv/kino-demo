import sharp from "sharp";
import { HttpError } from "./errors";

/** Limits for one kind of stored picture. */
export interface ImagePreset {
  /** The longer side is scaled down to this; smaller pictures are never enlarged. */
  maxSide: number;
  /** WebP quality, 1–100. */
  quality: number;
}

/** Avatars are shown at most ~160 px wide; 512 px covers 3x screens. */
export const AVATAR_PRESET: ImagePreset = { maxSide: 512, quality: 80 };
/** Support screenshots: text must stay readable, so larger and a little higher quality. */
export const SCREENSHOT_PRESET: ImagePreset = { maxSide: 2560, quality: 85 };

/** Refuses pictures that would take a lot of memory to decode (e.g. a tiny PNG claiming 50000×50000). */
const MAX_INPUT_PIXELS = 50_000_000;

/**
 * Re-encodes an uploaded picture as WebP: scaled down to the preset, turned upright by its EXIF
 * orientation, and with all metadata (EXIF, GPS, camera) dropped. Only the first frame of an
 * animation is kept. Throws 400 when the bytes are not a picture sharp can read.
 */
export async function toWebp(bytes: Uint8Array, preset: ImagePreset): Promise<Buffer> {
  try {
    return await sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: "error" })
      .rotate()
      .resize(preset.maxSide, preset.maxSide, { fit: "inside", withoutEnlargement: true })
      .webp({ quality: preset.quality, effort: 4 })
      .toBuffer();
  } catch {
    throw new HttpError(400, "Не удалось прочитать изображение");
  }
}
