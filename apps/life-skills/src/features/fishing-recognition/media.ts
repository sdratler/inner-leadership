import "server-only";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { AppError } from "../../lib/errors.ts";

export const PHOTO_MAX_INPUT = 1_048_576;
// These bytes have only Past Trips permission, never recognition permission.
const galleryOnly = new Set([
  "4a63cd06dfca93f59aee899890d1e7be128de9a81b97e14a5b4ac7e202899840",
  "6c63ccd9d1864410fe97eb8d2c984eff16c36e490bde9c912c79eb8176f92e57",
  "4464ca56db50d0d6323a5a7bd3cc26f6cffa621e57fb36adfd18be385bc2a30d",
]);
export const photoHash = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
/** Only uploaded raster bytes; no remote fetch, SVG, filename or public alias.
 * Apply orientation, resize proportionally and strip metadata. Keep no original. */
export async function prepareRecognitionPhoto(base64: string) {
  if (
    !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(
      base64,
    )
  )
    throw new AppError("INVALID_REQUEST");
  const bytes = Buffer.from(base64, "base64");
  if (!bytes.length || bytes.length > PHOTO_MAX_INPUT)
    throw new AppError("PAYLOAD_TOO_LARGE");
  const raster =
    bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255])) ||
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
    (bytes.toString("ascii", 0, 4) === "RIFF" &&
      bytes.toString("ascii", 8, 12) === "WEBP");
  if (!raster) throw new AppError("UNSUPPORTED_MEDIA_TYPE");
  const sourceHash = photoHash(bytes);
  if (galleryOnly.has(sourceHash)) throw new AppError("FORBIDDEN");
  try {
    const image = sharp(bytes, {
        limitInputPixels: 16_000_000,
        failOn: "warning",
      }),
      meta = await image.metadata();
    if (
      !["jpeg", "png", "webp"].includes(meta.format ?? "") ||
      (meta.pages ?? 1) !== 1 ||
      !meta.width ||
      !meta.height
    )
      throw new AppError("UNSUPPORTED_MEDIA_TYPE");
    const { data, info } = await image
      .rotate()
      .resize({
        width: 1600,
        height: 1600,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 85 })
      .toBuffer({ resolveWithObject: true });
    if (data.length > PHOTO_MAX_INPUT) throw new AppError("PAYLOAD_TOO_LARGE");
    return {
      data,
      sourceHash,
      sha256: photoHash(data),
      width: info.width,
      height: info.height,
    };
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("INVALID_REQUEST");
  }
}
