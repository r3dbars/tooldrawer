import { inputError } from "./errors.mjs";
import { fileType, localPath } from "./io.mjs";

const VALID_FORMATS = new Set(["json", "text", "srt", "vtt"]);
const FORMAT_OF_TYPE = { txt: "text", md: "text", srt: "srt", vtt: "vtt", json: "json" };

// The format asked for, else the one the output file's name says, else text.
export function transcriptFormat(format, outputPath) {
  const file = /^file:\/\//i.test(outputPath) ? localPath(outputPath) : String(outputPath ?? "").trim();
  const type = fileType(file);
  const named = type ? FORMAT_OF_TYPE[type] : "text";
  if (!named) {
    throw inputError(
      `This tool saves TXT, SRT, VTT and JSON files, not ${type.toUpperCase()}.`,
      "Use an output path ending in .txt, .srt, .vtt or .json.",
    );
  }
  const raw = typeof format === "string" ? format.trim().toLowerCase() : format;
  const normalized = raw === "txt" ? "text" : raw ?? named;
  if (!VALID_FORMATS.has(normalized)) {
    throw inputError(
      `Unsupported output format: ${String(format)}`,
      "Use one of: json, text, srt, vtt.",
      { format },
    );
  }
  return normalized;
}
