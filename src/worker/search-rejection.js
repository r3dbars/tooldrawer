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
const labeled = String.raw`(?: file| logo| icon| image| photo| picture| badge| drawing)?`;
const forward = new RegExp(String.raw`\b${format}${labeled} (?:in)?to (?:an? )?(?:animated |looping )?${format}\b`);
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

const prefix = /^(?:(?:please|can you|could you|i need to|i want to|help me) ){1,2}/;
const separator = / (?:and then|then|and) /;
const implied = new RegExp(String.raw`^(?:(?:convert|change|turn|export|save) (?:it |that |the result )?)?(?:(?:in)?to |as )?(?:an? )?${format}(?=$| or | please$| for )`);
const alternative = new RegExp(String.raw`\bor (?:to )?(?:an? )?${format}\b`);

function request(query) {
  return normalize(query).trim().replace(prefix, "");
}

// In "image to video search" the image is the search key. The file being
// searched is still a video. Keep explicit creation and conversion verbs.
const referenceSearch = /^(?:image|png|jpg|webp) to (?:video|mp4|mov|webm) (?:(?:visual|scene|frame|similarity) )?(?:search|match|matching|lookup|retrieval|find|locate)\b/;

function leadingConversion(first) {
  return convert.test(first) && !referenceSearch.test(first) ? conversion(first) : null;
}

/** Return the first requested format pair, without interpreting later steps. */
export function conversionRequest(query) {
  return leadingConversion(request(query).split(separator, 1)[0]);
}

function accepts(tool, [pattern, mime], input) {
  if (tool.accept) return tool.accept.includes(mime) || tool.accept.includes(`.${input.match(pattern)[0]}`);
  // Some built-in tools have a description instead of a file picker.
  return pattern.test(normalize(`${tool.category} ${tool.name} ${tool.tagline} ${tool.description}`));
}

function canConvert(tool, source, target) {
  const job = normalize(`${tool.name} ${tool.tagline} ${toolResults[tool.id] ?? ""}`);
  const direction = conversion(job);
  if (direction) {
    const [from, to] = direction;
    if (from === target && to === source) return false;
    // A converter naming a specific input isn't a converter for the entire medium.
    if (from !== source && !/^(?:image|video|audio)$/.test(from) && !job.includes(` ${source} `)) return false;
  }
  const input = media.find(([pattern]) => pattern.test(source));
  if (input) {
    if (!accepts(tool, input, source)) return false;
  } else if (!job.includes(` ${source} `) && !tool.accept?.includes(`.${source}`)) return false;
  if (/^(?:image|video|audio)$/.test(target)) return media.some(([pattern]) => pattern.test(target) && pattern.test(job));
  return job.includes(` ${target} `);
}

// Check each hop against its own input. A second step can use a different
// scoped tool even when the caller is testing a single first choice.
function supportsConversion(steps, pair, matches, scoped) {
  let [source, target] = pair;
  for (const [i, step] of steps.entries()) {
    if (i) {
      const next = leadingConversion(step);
      if (next) [source, target] = next;
      else {
        source = target;
        target = step.match(implied)?.[1];
        if (!target) break;
      }
    }
    const options = i ? scoped : matches;
    const other = step.match(alternative)?.[1];
    if (source !== target && !options.some(tool => canConvert(tool, source, target))) {
      if (!other || !options.some(tool => canConvert(tool, source, other))) return false;
      target = other;
    }
  }
  return true;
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
    if (inputs.length === 1 && !accepts(tool, inputs[0], q)) return false;
    return action(normalize(`${tool.name} ${tool.tagline}`));
  });
}

// A requested property of the existing subject, not an instruction to draw it.
function imageEdit(tail) {
  return /^(?:(?:image|scan|sticker|png) )?(?:transparent|a transparent|twice|three times|\d+x|bigger|larger|sharper|higher resolution)\b/.test(tail) ||
    /\b(?:remove|removing|erase|erasing|without) (?:\w+ ){0,3}background\b/.test(tail) ||
    /\btransparent background from (?:\w+ ){0,2}(?:image|scan)\b/.test(tail);
}

const metadata = /\b(?:gps|exif|metadata|meta data|geotags?)\b/;
const metadataRequest = new RegExp(String.raw`^(\w+) (?:(?:me|the|all|any|my|this|its|embedded|hidden|private|location|image|file) ){0,4}${metadata.source}`);
const inspect = /\b(?:read|show|display|view|list|inspect|extract|check)\b/;
const strip = /\b(?:strip|delete|remove|erase|clear|scrub)\b/;
const compress = /\b(?:compress|shrink|reduce|downsample|re encode)\b/;

// Edits produce a copy. Match a direct instruction to discard the source,
// leaving "don't delete the original" and "delete the original pages" alone.
const deletion = /^(?:please )?(?:permanently )?(?:delete|erase|remove|discard|trash) (?:the |my |this |these )?(.+)$/;
const storage = / from (?:my |the |this )?(?:disk|drive|computer|device|phone|storage)\b/;
const fileType = "mp[34]|m4[av]|wav|ogg|opus|flac|aac|wma|aiff?|mov|webm|mkv|avi|wmv|flv|3gp|jpg|png|webp|gif|heic|heif|avif|tiff?|bmp|svg";
const sourceFile = new RegExp(`^(?:originals?|source|input)(?: (?:images?|videos?|recordings?|pdfs?|documents?|${fileType}))?(?: (?:audio )?files?)?$`);

function deletesSource(step) {
  const object = step.match(deletion)?.[1];
  if (!object) return false;
  const target = object.split(storage, 1)[0];
  if (target === "it") return storage.test(object);
  const file = target.split(/ (?:after|afterwards?|once|when|please)\b/, 1)[0];
  return /^recordings?$/.test(file) || sourceFile.test(file);
}

// A comma can start a deletion instruction, but needn't end one:
// "remove the original, distracting background" is still a content edit.
const clauseBoundary = /[;\n]|[.!?](?=\s)|,(?=\s*(?:and|then|please|permanently|delete|erase|remove|discard|trash)\b)/i;

function requestsDeletion(query, steps) {
  const clauses = query.slice(0, 512).split(clauseBoundary);
  if (clauses.length === 1) return steps.some(deletesSource);
  return clauses.some(part => request(part).replace(/^(?:and then|then|and) /, "").split(separator).some(deletesSource));
}

function documentAction(step) {
  if (/^rotate\b/.test(step)) return /\brotat(?:e|ion)\b/;
  if (/^(?:delete|remove|drop|erase) (?:\w+ ){0,3}pages?\b(?! numbers?)/.test(step)) {
    return /\b(?:(?:delete|remove|drop|erase) (?:\w+ ){0,3}pages?(?! numbers?)|page (?:remov\w*|delet\w*))\b/;
  }
  if (/^(?:e )?sign (?:it|(?:\w+ ){0,2}pdf)\b/.test(step)) return /\b(?:sign|signature)\b/;
  if (/^(?:compress|shrink)\b/.test(step)) return compress;
  if (/^crop\b/.test(step)) return /\bcrop\b/;
}

// The same PDF rule covers several independent operations. A tool that
// rotates pages cannot vouch for deleting them or compressing another file.
function supportsDocument(steps, matches, scoped) {
  for (const [i, step] of steps.entries()) {
    const action = documentAction(step);
    if (!action) continue;
    const input = media.some(([pattern]) => pattern.test(step)) ? step : "pdf";
    if (!supportsEdit(input, i ? scoped : matches, job => action.test(job))) return false;
  }
  return true;
}

export function rejectUnsupported(query, result, ranked, scoped = result.liveMatches) {
  const matches = result.liveMatches;
  if (result.boundary || !matches.length || typeof query !== "string") return false;
  const q = request(query);
  const steps = q.split(separator);
  if (requestsDeletion(query, steps)) return true;
  const first = steps[0];
  if (referenceSearch.test(first)) {
    return !supportsEdit("video", matches, job =>
      /\b(?:find|match|search|locate)\b/.test(job) && /\b(?:example|reference|image|visual)\b/.test(job));
  }
  const pair = leadingConversion(first);
  if (pair) return !supportsConversion(steps, pair, matches, scoped);
  const verb = first.match(metadataRequest)?.[1];
  if (verb) {
    const action = strip.test(verb) ? strip : inspect.test(verb) ? inspect : null;
    if (action) return !supportsEdit(first, matches, job => metadata.test(job) && action.test(job));
  }
  if (steps.length > 1 && /\bpdfs?\b/.test(q) && documentAction(first)) {
    return !supportsDocument(steps, matches, scoped);
  }
  const creation = first.match(create);
  const object = creation?.[1];
  if (object && first.startsWith("make ") && imageEdit(first.slice(creation[0].length).trim())) return false;
  if (object) return !supportsEdit(first, matches, job =>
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
  if (/^(?:compress|shrink)\b/.test(q)) return !supportsEdit(q, matches, job => compress.test(job));
  return false;
}
