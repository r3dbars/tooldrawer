import { inputError, unsupportedError } from "./errors.mjs";

export const IMAGE_TYPES = "Provide a valid PNG, JPEG, WebP, AVIF, TIFF, or GIF image.";

// What to tell someone when sharp cannot read their image.
export function imageError(err, path) {
  const reason = String(err?.message || err).trim();
  // sharp ships without the HEIC codec. A damaged AVIF, which sharp also reads
  // as heif, fails for another reason.
  if (/not been built in/i.test(reason)) {
    return unsupportedError(
      "HEIC/HEIF photos cannot be decoded here.",
      "HEIC needs a codec this package does not bundle. Export the photo as JPEG first (on a Mac: Preview → File → Export) and use that file.",
      { path },
    );
  }
  return inputError(`Could not decode image: ${reason.split("\n").at(-1)}`, IMAGE_TYPES, { path });
}
