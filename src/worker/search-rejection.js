// Hosted discovery only. A rare noun can give both the model and the catalog
// high confidence in the inverse job, e.g. scanning a code vs making one.
import { normalizeBoundaryText } from "../tools/search-boundary.js";
import { toolResults } from "../tools/search-boundary-more.js";

const media = [
  [/\b(?:video|mp4|mov|mkv|avi|webm|footage)\b/, "video/"],
  [/\b(?:image|png|jpg|webp|gif|svg|heic|bmp|tiff)\b/, "image/"],
  [/\bpdfs?\b/, "application/pdf"],
  [/\b(?:audio|mp3|m4a|wav|flac|aac|ogg)\b/, "audio/"],
];
const format = "(gif|webp|png|jpg|svg|heic|bmp|tiff|mp4|mov|mkv|avi|webm|wav|mp3|m4a|ogg|flac|aac|pdf|docx?|pptx?|xlsx?|spreadsheet|csv|json|html|markdown|srt|vtt|video|audio|image)";
const convert = new RegExp(String.raw`^(?:convert|turn|make|create|change|export|save|transform|${format})\b`);
const forward = new RegExp(String.raw`\b${format}(?: file)? (?:in)?to (?:an? )?(?:animated |looping )?${format}\b`);
const backward = new RegExp(String.raw`\b${format} (?:out of|from) (?:an? |my |the |this )?(?:animated )?${format}\b`);

function normalize(text) {
  return normalizeBoundaryText(text)
    .replace(/\b(?:photos?|pictures?|images)\b/g, "image")
    .replace(/\bjpe?gs?\b/g, "jpg")
    .replace(/\b(?:movies?|videos)\b/g, "video");
}

function conversion(q) {
  const pair = q.match(forward);
  if (pair) return [pair[1], pair[2]];
  const reversed = q.match(backward);
  return reversed ? [reversed[2], reversed[1]] : null;
}

function canConvert(tool, [source, target]) {
  const job = normalize(`${tool.name} ${tool.tagline} ${toolResults[tool.id] ?? ""}`);
  const direction = conversion(job);
  if (direction && direction[0] === target && direction[1] === source) return false;
  // An extraction tool may mention the input extension in its title. Check
  // which file it accepts before crediting a match on the requested result.
  const input = media.find(([pattern]) => pattern.test(source));
  if (input && tool.accept && !tool.accept.includes(input[1]) && !job.includes(` ${source} `)) return false;
  if (!input && !job.includes(` ${source} `) && !tool.accept?.includes(`.${source}`)) return false;
  if (/^(?:image|video|audio)$/.test(target)) return media.some(([pattern]) => pattern.test(target) && pattern.test(job));
  return job.includes(` ${target} `);
}

const create = /^(?:create|generate|make|add|insert|write|put) (?:me )?(?:(?:an?|the|some|new|my) ){0,3}(qr code|barcode|echo|reverb|gps|metadata|watermark|signature|page numbers?)\b(?! (?:reduction|removal|suppression|bigger|larger|smaller|readable|clearer|disappear)\b)/;
const author = /^(?:write|draft|compose) (?:me )?(?:an?|my) (?:\w+ ){0,2}(?:letter|essay|story|email|poem|paragraph|reply)\b/;
const swapFace = /^(?:(?:swap|replace|switch) (?:\w+ ){0,4}faces?|face swap)\b/;
const privacy = /^(?:blur|redact|pixelate|censor) (?:\w+ ){0,3}?(faces?|plates?|text|background)\b/;

// An action in a different medium is insufficient. Leave mixed inputs alone:
// an image might be a reference for a video, or a frame from one.
function supportsEdit(q, matches, action) {
  const inputs = media.filter(([pattern]) => pattern.test(q));
  return matches.some(tool => {
    if (inputs.length === 1 && tool.accept && !tool.accept.includes(inputs[0][1])) return false;
    return action(normalize(`${tool.name} ${tool.tagline}`));
  });
}

export function rejectUnsupported(query, result, ranked) {
  const matches = result.liveMatches;
  if (result.boundary || !matches.length || typeof query !== "string") return false;
  // Check the main request only. A narrated sentence, negation or side job
  // may name an action that isn't being requested at all.
  const q = normalize(query).trim().replace(/^(?:(?:please|can you|could you|i need to|i want to|help me) ){1,2}/, "");
  if (convert.test(q)) {
    const pair = conversion(q);
    if (pair && pair[0] !== pair[1] && !matches.some(tool => canConvert(tool, pair))) return true;
  }
  const object = q.match(create)?.[1];
  if (object) return !supportsEdit(q, matches, job =>
    job.includes(` ${object} `) && /\b(?:add|insert|generate|make|create|place|write|overlay|encode)\b/.test(job));
  if (swapFace.test(q)) return !supportsEdit(q, matches, job => swapFace.test(job.trim()));
  const mask = q.match(privacy)?.[1];
  if (mask) return !supportsEdit(q, matches, job =>
    /\b(?:blur|redact|pixelate|censor|cover)\b/.test(job) && job.split(" ").some(word => word.replace(/s$/, "") === mask.replace(/s$/, "")));
  if (/^(?:merge|join|combine|stitch)\b/.test(q) && /\b(?:files?|image|video|pdfs?|recordings?|audio|clips?)\b/.test(q)) return !supportsEdit(q, matches, job =>
    /\b(?:merge|join|combine|stitch|append|concatenate)\b/.test(job));

  // Unsupported is a second opinion, never a veto on a newly available job.
  if (ranked[0]?.id !== "unsupported") return false;
  if (author.test(q)) return !matches.some(tool => /\b(?:compose|write|draft)\b/.test(normalize(tool.name)));
  if (/^(?:compress|shrink)\b/.test(q)) return !supportsEdit(q, matches, job => /\b(?:compress|shrink|reduce|re encode)\b/.test(job));
  return false;
}
