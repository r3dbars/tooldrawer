import { unsupportedError } from "./errors.mjs";

// sharp ships without the HEIC codec. Returns the error to show, or null when
// `err` is about something else, such as a damaged AVIF, which sharp also reads
// as heif.
export function heicError(err, path) {
  if (!/not been built in/i.test(String(err?.message || err))) return null;
  return unsupportedError(
    "HEIC/HEIF photos cannot be decoded here.",
    "HEIC needs a codec this package does not bundle. Export the photo as JPEG first (on a Mac: Preview → File → Export) and use that file.",
    { path },
  );
}
