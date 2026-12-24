import { inputError } from "./errors.mjs";
import { fileType } from "./io.mjs";

const VALID_FORMATS = new Set(["json", "text", "srt", "vtt"]);
const FORMAT_OF_TYPE = { txt: "text", md: "text", srt: "srt", vtt: "vtt", json: "json" };

// The format asked for, else the one the output file's name says, else text.
export function transcriptFormat(format, outputPath) {
  const file = String(outputPath ?? "").trim(), type = fileType(file);
  const named = type ? FORMAT_OF_TYPE[type] : "text";
  if (!named) {
    throw inputError(
      `This tool saves TXT, SRT, VTT and JSON files, not ${type.toUpperCase()}.`,
      `Use ${file.slice(0, -type.length)}txt as the output path, or a name that ends in .srt, .vtt or .json.`,
      { path: file },
    );
  }
  return normalizeFormat(format ?? named);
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
