import { ToolError, inputError, unsupportedError } from "./errors.mjs";

export const IMAGE_TYPES = "Provide a valid PNG, JPEG, WebP, HEIC, AVIF, TIFF, or GIF image.";

// What to tell someone when sharp cannot read their image.
export function imageError(err) {
  if (err instanceof ToolError) return err;
  const reason = String(err?.message || err).trim();
  // sharp ships without the HEIC codec. A damaged AVIF, which sharp also reads
  // as heif, fails for another reason. HEVC stills are decoded through ffmpeg.
  if (/not been built in/i.test(reason)) {
    return unsupportedError(
      "This HEIC photo could not be decoded.",
      "Install ffmpeg with HEVC support, or export the photo as JPEG (on a Mac: Preview → File → Export).",
    );
  }
  if (/exceeds pixel limit/i.test(reason)) {
    return inputError("This image is too large to open.", "Crop the original or export a smaller copy.");
  }
  // sharp can include a path or file contents, even in the last line.
  return inputError("Could not decode image.", "Choose a complete copy or export the original as a valid PNG or JPEG.");
}
