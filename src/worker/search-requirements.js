// A broad search hit can mention the right noun in the wrong role. Check
// explicit requirements against the proposed tool's public job description.
// Tags, examples and filenames can help retrieval but don't promise an output.
import { normalizeBoundaryText } from "../tools/search-boundary.js";

const formats = "mp3|m4a|wav|flac|ogg|opus|aac|wma|mp4|mov|avi|webm|mkv|gif|png|jpg|webp|svg|pdf|docx?|xlsx?|csv|html|json|xml|zip|srt|vtt|txt";
const targetFormat = new RegExp(String.raw`\b(?:as|into|to) (?:an? )?(?:single |new |separate )?(${formats})\b`);
const sourceFormat = new RegExp(String.raw`\b(?:from|convert|turn|change) (?:an? |the |my )?(${formats})\b`, "g");
const makeFormat = new RegExp(String.raw`^ (?:create|generate|make) (?:\w+ ){0,3}?(${formats}) from `);
const filename = new RegExp(String.raw`(?:[^\s]*[/\\])?[\w.-]+\.(${formats}|jpeg)\b`, "gi");

function normalize(text) {
  return normalizeBoundaryText(text).replace(/\bjpeg\b/g, "jpg").replace(/\bexcel workbook\b/g, "xlsx")
    .replace(/\be ?mail addresses?\b/g, "email").replace(/\b(?:licen[cs]e|number) plates?\b/g, "plate");
}

const requirements = [
  /\bwithout (?:re ?encoding|re ?compression)\b/,
  /\b(?:zip|rar|7z)\b/,
  /\b(?:docx?|word (?:file|document))\b/,
  /\bxlsx?\b/,
  /\b(?:by|at|from) (?:each |the )?bookmarks?\b/,
  /\bsearchable (?:text|pdfs?)\b/,
  /\b(?:translate|another language|different language)\b/,
  /\b(?:encrypt|decrypt|unlock|password protect)\b/,
  /\b(?:from|using|given) (?:a |an |the |this |its )?(?:url|web address|link|youtube link)\b/,
];

const media = [
  [/\bpdfs?\b/, "application/pdf", /^pdf$/],
  [/\b(?:videos?|footage|films?|movies?|mp4|webm|mov)\b/, "video/", /^(?:mp4|mov|avi|webm|mkv)$/],
  [/\b(?:images?|photos?|pictures?|screenshots?|png|jpg|webp)\b/, "image/", /^(?:gif|png|jpg|webp|svg)$/],
  [/\b(?:audio|mp3|wav|flac|ogg)\b/, "audio/", /^(?:mp3|m4a|wav|flac|ogg|opus|aac|wma)$/],
];

// Only check a stated source. A single exported image from a video
// doesn't require the listing to take images as input.
function wrongSource(q, tool, job) {
  const accept = tool.accept?.toLowerCase();
  if (/\b(?:scanned|image only|scan only) pdfs?\b/.test(q) &&
      (accept && !accept.includes("pdf") || /\bselectable text\b/.test(job))) return true;
  // “Extract tables from a PDF as CSV” does not promise CSV import.
  if (!accept) return false;
  const suffixes = accept.split(",").map(s => s.trim()).filter(s => s.startsWith("."))
    .map(s => s.slice(1).replace(/^jpeg$/, "jpg"));
  for (const [, type] of q.matchAll(sourceFormat)) {
    if (suffixes.includes(type)) continue;
    if (media.some(([pattern, mime]) => pattern.test(type) && accept.includes(mime))) continue;
    const [input, output] = normalize(tool.tagline).split(/ (?:into|and (?:export|save)|as) /);
    if (output && output.split(" ").includes(type) && !input.split(" ").includes(type)) return true;
  }
  const source = q.match(/\b(?:from|in|on|out of|off) (?:an? |the |my |this |that )?([\w ]+?)(?= (?:as|and|to|into|for|with) | $)/)?.[1];
  if (!source) return false;

  const kinds = media.filter(([pattern]) => pattern.test(source));
  if (kinds.length !== 1) return false;
  const [pattern, mime, extension] = kinds[0];
  if (accept.includes(mime)) return false;
  // A .mov picker can take a generic video request. Check a named
  // extension separately so MOV alone cannot vouch for an MP4.
  const type = source.split(" ").find(w => extension.test(w));
  if (type && suffixes.some(s => extension.test(s))) return !suffixes.includes(type);
  return !pattern.test(job) && !suffixes.some(s => extension.test(s));
}

// Match the direct object before reading the input. General object
// erasers can take a more specific visual subject.
const objects = [
  /\b(?:logo|watermark|stamp)s?\b/, /\b(?:captions?|subtitles?|timecodes?)\b/,
  /\b(?:emails?|addresses|phone numbers?)\b/, /\b(?:echo|reverb)\b/,
  /\b(?:images?|pictures?|photos?)\b/, /\b(?:videos?|footage|movies?)\b/,
];
function wrongAction(q, job) {
  const target = q.match(/^ (?:add|put|insert|extract|remove|erase|delete|strip) (?:\w+ ){0,4}?(\w+) (?:from|in|out of|onto|on|to|off|across) /)?.[1];
  if (target && !/\b(?:remove|erase) (?:unwanted )?objects?\b/.test(job)) {
    const kind = objects.find(pattern => pattern.test(target));
    if (kind && !kind.test(job)) return true;
    if (kind && q.startsWith(" extract ") && /^ (?:shrink|compress|merge|combine|join) /.test(job)) return true;
  }
  if (/^ (?:edit|write|update|change|set|copy) /.test(q) && /\b(?:exif|gps|metadata|location)\b/.test(q)
      && /\b(?:remove|strip)\b/.test(job)) return true;
  if (/^ (?:merge|join|combine) /.test(q) && /\b(?:movies?|films?|footage|scenes?)\b/.test(q)
      && !/\b(?:videos?|films?|movies?|footage|scenes?)\b/.test(job)) return true;
  if (/^ mute (?:just |only )(?:one|a single|the first|the last) /.test(q) && /\b(?:completely|entire|whole)\b/.test(job)) return true;
  return false;
}

export function contradictsJob(query, tool) {
  const input = query.slice(0, 512);
  const stripped = input.replace(filename, " $1");
  const q = normalize(stripped)
    .replace(/^ (?:(?:please|can you|could you|i need to|i want to) )+/, " ");
  // Ordered, alternative and negated requests use the existing step and
  // direction checks. Don't require one listing to promise both jobs.
  if (/\b(?:not|instead|rather|don t|then|or)\b/.test(q)) return false;
  const job = normalize(tool.name + " " + tool.tagline);
  // A file named after an operation can make both rankers agree on it.
  // Check the separate instruction even if the file has a familiar name.
  if (input !== stripped) {
    const verb = q.match(/^ (publish|share|send|email|sign|repair|recover|upload|download|rename|move|archive) /)?.[1];
    if (verb && !job.includes(" " + verb + " ")) return true;
  }
  // Qualifiers on the requested operation matter. The same words may
  // simply describe the input, such as a lossless audio recording.
  if (/\bhand(?:written|writing)\b/.test(q) && /\b(?:read|extract|recognize|ocr|transcribe)\b/.test(q)
      && !/\bhand(?:writing|written)\b/.test(job)) return true;
  if (/\b(?:lossless compression|compress losslessly|losslessly compress|lossless output)\b/.test(q)
      && !/\blossless(?:ly)?\b/.test(job)) return true;
  if (requirements.some(pattern => pattern.test(q) && !pattern.test(job))) return true;
  const format = q.match(targetFormat)?.[1] ?? q.match(makeFormat)?.[1];
  if (format && !job.includes(" " + format + " ")) return true;
  if (wrongSource(q, tool, job) || wrongAction(q, job)) return true;

  if (/\b(?:extract|save|export|grab) (?:every|all|each) (?:single |video )?frames?\b/.test(q)
      && !/\b(?:every|all|each) (?:video )?frames?\b/.test(job)) return true;

  const max = tool.tagline?.match(/\bup to (\d+)\s*[×x]/i);
  const factor = q.match(/\b(\d+)x\b/);
  if (max && factor && Number(factor[1]) > Number(max[1])) return true;
  const target = q.match(/^ (?:blur|pixelate|redact|censor) (?:\w+ ){0,4}?(\w+) (?:in|from|on|of|out of) /)?.[1];
  if (target && !/\b(?:object|region|area)s?\b/.test(job)) {
    const noun = target.replace(/s$/, "");
    if (!job.includes(" " + noun + " ") && !job.includes(" " + noun + "s ")) return true;
  }
  return false;
}
