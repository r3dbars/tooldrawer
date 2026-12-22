import { inputError } from "./errors.mjs";

const VALID_FORMATS = new Set(["json", "text", "srt", "vtt"]);

// The format asked for, else the one the output file's name says, else text.
export function transcriptFormat(format, outputPath) {
  const named = /\.(srt|vtt|json)\s*$/i.exec(outputPath ?? "")?.[1].toLowerCase();
  return normalizeFormat(format ?? named ?? "text");
}

function normalizeFormat(format) {
  if (typeof format !== "string") {
    throw inputError(
      `Unsupported output format: ${String(format)}`,
      "Use one of: json, text, srt, vtt.",
      { format },
    );
  }
  const normalized = format.trim().toLowerCase();
  if (!VALID_FORMATS.has(normalized)) {
    throw inputError(
      `Unsupported output format: ${format}`,
      "Use one of: json, text, srt, vtt.",
      { format },
    );
  }
  return normalized;
}
