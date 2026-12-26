import { inputError, unsupportedError } from "./errors.mjs";

export const IMAGE_TYPES = "Provide a valid PNG, JPEG, WebP, HEIC, AVIF, TIFF, or GIF image.";

// What to tell someone when sharp cannot read their image.
export function imageError(err, path) {
  const reason = String(err?.message || err).trim();
  // sharp ships without the HEIC codec. A damaged AVIF, which sharp also reads
  // as heif, fails for another reason. HEVC stills are decoded through ffmpeg.
  if (/not been built in/i.test(reason)) {
    return unsupportedError(
      "This HEIC photo could not be decoded.",
      "Install ffmpeg with HEVC support, or export the photo as JPEG (on a Mac: Preview → File → Export).",
      { path },
    );
  }
  return inputError(`Could not decode image: ${reason.split("\n").at(-1)}`, IMAGE_TYPES, { path });
}
