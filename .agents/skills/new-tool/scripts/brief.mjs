// Only these author-written fields may become source or guide copy. A saved
// model card, an original request and evidence paths all stay out of the draft.
import assert from "node:assert/strict";

export const TYPES = {
  webp: "image/webp", md: "text/markdown", srt: "application/x-subrip", vtt: "text/vtt", webm: "video/webm",
  txt: "text/plain", png: "image/png", jpg: "image/jpeg", wav: "audio/wav",
  json: "application/json", mp4: "video/mp4", csv: "text/csv", pdf: "application/pdf",
  tex: "application/x-tex", mid: "audio/midi",
};

const inputs = {
  image: "png jpg jpeg webp avif tif tiff gif bmp heic heif",
  audio: "wav mp3 m4a aac ogg opus flac aif aiff mp4 mov mkv webm m4v",
  video: "mp4 mov webm mkv m4v avi",
  text: "txt md markdown csv tsv srt vtt json",
  pdf: "pdf",
  docs: "txt md markdown csv tsv srt vtt json pdf docx xlsx",
  any: "*",
};

const formats = new Set(Object.values(inputs).join(" ").split(" "));
const claims = /\b(?:todo|tbd|placeholder|guaranteed|unlimited|100% accur(?:ate|acy)|perfect accuracy|no errors|production.ready|published|this tool|helps you|various|and more|powerful|seamless|easily)\b/i;

export function copy(value, name, max) {
  assert(typeof value === "string" && /^[A-Z]/.test(value) && value.trim().split(/\s+/).length >= 2 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>`"$|\\/@]/u.test(value) && !/\s{2}|https?:|www\.|[!?]$|\.\.|\w\.[a-z]/i.test(value) && !claims.test(value),
  "Invalid brief " + name + ". Use short, plain copy without links or unsupported claims.");
  const sentence = value.trim().replace(/\.?$/, ".");
  assert(sentence.length <= max, "Shorten brief " + name + " to " + max + " characters.");
  return sentence;
}

export function fileBrief(data, { requireReview = false } = {}) {
  const { id, title, accepts, input, output } = data;
  assert(typeof id === "string" && id.length <= 40 && /^[a-z]+(-[a-z]+)*$/.test(id), "Invalid brief id");
  assert(typeof title === "string" && title.length >= 4 && title.length <= 60 && /^[A-Za-z0-9][\w .&-]*$/.test(title) &&
    title === title.trim() && !/  |\w\.[a-z]/i.test(title) && !claims.test(title), "Invalid brief title");
  assert(typeof accepts === "string" && Object.hasOwn(inputs, accepts), "Invalid brief input kind");
  assert(typeof input === "string", "Invalid brief input formats");
  const exts = input.split(",").map(s => s.trim().toLowerCase());
  const allowed = inputs[accepts].split(" ");
  assert(exts.every(ext => allowed.includes(ext)) && new Set(exts).size === exts.length, "Invalid or repeated brief input format for " + accepts);
  assert(typeof output === "string" && Object.hasOwn(TYPES, output), "Invalid brief output format");
  const sentence = copy(data.sentence, "sentence", 120);
  assert(/^[^.?!]+\.$/.test(sentence), "Use one short brief sentence");
  const reviewed = requireReview || data.check !== undefined || data.limit !== undefined;
  const check = reviewed ? copy(data.check, "check", 160) : "Compare the result with the original file.";
  const limit = reviewed ? copy(data.limit, "limit", 120) : "Choose one file at a time.";
  for (const text of [title, sentence, check, limit]) {
    for (const [, format] of text.matchAll(/\b(?:save|download|export|write|as|into|to)s?\s+(?:(?:as|a|an|the|your|new)\s+)*\.?([a-z0-9]+)\b/gi)) {
      assert(!formats.has(format.toLowerCase()) || format.toLowerCase() === output,
        "The brief names a different output format");
    }
    for (const [, format] of text.matchAll(/\b(?:open|read|choose|select|from|convert)\s+(?:(?:a|an|the|your|local)\s+)*\.?([a-z0-9]+)\b/gi)) {
      assert(input === "*" || !formats.has(format.toLowerCase()) || exts.includes(format.toLowerCase()),
        "The brief names a different input format");
    }
  }
  return { id, title, sentence, accepts, input: exts.join(","), output, check, limit };
}

export function matchBrief(data, intake) {
  assert(data.modelFree === undefined || data.modelFree === false, "Expected a model-backed brief");
  assert(typeof data.model === "string" && /^[\w][\w.-]*\/[\w][\w.-]*$/.test(data.model) &&
    data.model === intake.model && typeof intake.revision === "string" && /^[a-f0-9]{40}$/.test(intake.revision) &&
    (Object.hasOwn(data, "revision") ? data.revision : data.metadata?.sha) === intake.revision, "Expected matching model and pinned revision");
  if (Object.hasOwn(data, "metadata")) {
    assert(data.metadata?.id === data.model && data.metadata.sha === intake.revision, "Expected matching model metadata");
  }
}
