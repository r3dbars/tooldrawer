// Requests no ToolDrawer tool can finish, such as a PDF to Word conversion.
// Search answers these honestly instead of listing tools that only share a
// word ("pdf") with the request. `instead` names tools that can do a related,
// useful part of the job, and the message says so in plain words.

const boundaryImage = "heic|heif|png|jpe?g|webp|bmp|tiff?|svg|avif|ico|gif";
const boundaryMedia = "mp3|m4a|wav|ogg|opus|flac|aac|wma|aiff?|mp4|m4v|mov|avi|mkv|webm|wmv|flv|3gp";
// A photo request that names a real job (cut out, enlarge, trace) is not a format change.
const boundaryPhotoJob = /\b(?:background|transparent|cut ?out|bigger|larger|upscal\w*|enlarge|super ?res\w*|resolution|\d ?x|sharpen|line art|outline|colou?ring|tracing|stencil|faces?|text|words|ocr|searchable)\b/;
// Text you can listen to is a narration request, even when it names an audio format.
const boundaryTextSource = /\b(?:text|notes?|script|article|draft|email|words|pdf|md|markdown|txt|book|ebook|chapters?|essay|story|document|paragraph|sentences?|selfie|captions?|subtitles?|srt|vtt)\b/;

const boundaryOtherLanguage = /\b(?:german|french|italian|portuguese|japanese|chinese|korean|arabic|hindi|russian|dutch)\b/;

const boundaryRules = [
  {
    id: "word-file",
    message: "ToolDrawer can't make Word files.",
    test: (q) =>
      (/(?<!how |paste (?:it |them |this )?)\b(?:in)?to (?:an? |editable |microsoft |ms )*(?:word|docx?|google docs?)\b(?! for)/.test(q) ||
        /\b(?:docx?|word doc\w*) (?:version|file|copy|format)\b/.test(q)) &&
      /\b(?:convert\w*|turn|change|export|save|make|transform|switch|pdfs?|scan\w*|images?|photos?|pictures?|files?|documents?|jpe?g|png|text|txt|screenshots?)\b/.test(q),
  },
  {
    id: "word-source",
    message: "ToolDrawer can't open or convert Word files.",
    test: (q) =>
      /\b(?:word|docx?|google docs?)(?: (?:doc|docs|document|documents|file|files|resume|letter))? (?:in)?to (?:an? )?(?:pdf|jpe?g|png|image|epub)\b/.test(q),
  },
  {
    id: "slides",
    message: "ToolDrawer can't make slides or PowerPoint files.",
    test: (q) =>
      /\b(?:pptx?|powerpoint|keynote) (?:in)?to\b/.test(q) ||
      (/\b(?:convert\w*|turn|change|export|save|make|create|build|transform)\b/.test(q) &&
        /\b(?:to|into|as|make|create|build) (?:an? |some )?(?:\d+ ?slides? )?(?:powerpoint|pptx?|keynote|slides|slide ?deck|slideshow|presentation)\b/.test(q)) ||
      /\b(?:generate|make|create|build) (?:me )?(?:an? )?(?:slide ?deck|slides|powerpoint)\b/.test(q),
  },
  {
    id: "image-format",
    message: "ToolDrawer can't convert image formats.",
    test: (q) => {
      if (boundaryPhotoJob.test(q)) return false;
      const pair = q.match(new RegExp(String.raw`\b(${boundaryImage})(?: (?:files?|images?|photos?|pictures?|pics?))? (?:in)?to (?:an? )?(${boundaryImage})\b`));
      if (pair && pair[1].replace("jpeg", "jpg") !== pair[2].replace("jpeg", "jpg")) return true;
      return /\b(?:convert\w*|change|save) (?:\w+ ){0,4}(?:to|into|as) (?:an? )?(?:heic|jpe?g|webp|bmp|tiff?|avif|ico|svg)\b/.test(q) ||
        /\bconvert\w* (?:\w+ ){0,2}(?:heic|heif|webp|avif|bmp|tiff?)\b/.test(q);
    },
  },
  {
    id: "media-format",
    message: "ToolDrawer can't convert audio or video formats.",
    test: (q) => {
      const pair = q.match(new RegExp(String.raw`\b(${boundaryMedia}|videos?|audio|recordings?)(?: files?)? (?:in)?to (?:an? )?(${boundaryMedia}|gif)\b`));
      // A named media file ("a.m4a to mp3") is the source even when a folder is called "notes".
      if (pair && pair[1] !== pair[2] && (new RegExp(`^(?:${boundaryMedia})$`).test(pair[1]) || !boundaryTextSource.test(q))) return true;
      return /\bconvert\w* (?:\w+ ){0,4}(?:to|into|as) (?:an? )?(?:mp3|mp4|m4a|mov|avi|mkv|ogg|flac|aac|webm)\b/.test(q) && !boundaryTextSource.test(q);
    },
  },
  {
    id: "compress",
    message: "ToolDrawer can't compress files or make them smaller.",
    test: (q) =>
      /\b(?:compress\w*|shrink|reduce (?:the |its |their )?(?:file )?size|smaller (?:file|size)|(?:make|get) (?:\w+ ){0,3}smaller)\b/.test(q) &&
      /\b(?:pdfs?|videos?|mp4|mov|images?|photos?|pictures?|jpe?g|png|files?|zip|attachments?)\b/.test(q) &&
      !/\b(?:pauses?|silences?|gaps?|dead air|threads?|conversation|messages|chat)\b/.test(q),
  },
  {
    // Edit Video cuts words from a video. No tool cuts them from sound alone; Clean Up Audio shortens its pauses.
    id: "audio-words",
    message: "ToolDrawer can't cut words or ums out of an audio recording.",
    instead: ["clean-audio"],
    test: (q) =>
      /\b(?:audio|podcasts?|voice ?(?:memos?|notes?|mails?|recordings?)|recordings?|mp3|m4a|wav)\b/.test(q) &&
      !/\b(?:videos?|mp4|mov|webm|mkv|m4v|footage|vlogs?|film\w*|(?<!audio |voice |sound )clips?|camera|webcam|screen recordings?)\b/.test(q) &&
      (/\b(?:cut|delete|remove|strip|drop|snip|edit out|take out|get rid of|take(?= (?:\w+ ){1,4}out\b)) (?:\w+ ){0,3}(?:ums?|uhs?|fillers?|words?|sentences?|phrases?|stutters?)\b/.test(q) &&
        !/\b(?:transcri\w*|text|written|writing|captions?|subtitles?)\b/.test(q) ||
        /\bfiller word remov\w*\b|\bedit (?:\w+ ){0,2}(?:audio|recordings?|podcasts?) by\b/.test(q)),
  },
  {
    id: "translate",
    message: "ToolDrawer can't translate documents, text or subtitles.",
    test: (q) => /(?<!\bwithout )\btranslat(?:e|es|ed|ing|ion|ions)?\b/.test(q) ||
      (/\b(?:subtitles?|captions?|srt|vtt|subs)\b/.test(q) && boundaryOtherLanguage.test(q) && /\b(?:in|into|to) (?:german|french|italian|portuguese|japanese|chinese|korean|arabic|hindi|russian|dutch|spanish)\b/.test(q)),
  },
];

/**
 * Returns { id, message, instead } when ToolDrawer has no tool for the request,
 * otherwise null. `id` is a fixed label; `instead` holds tool ids. `more` adds
 * rules checked after these: find_tool passes the ones in search-boundary-more.js.
 */
export function searchBoundary(query, more = []) {
  const q = " " + String(query ?? "").slice(0, 512).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
  if (q.length < 4) return null;
  for (const rule of more.length ? [...boundaryRules, ...more] : boundaryRules) {
    if (rule.test(q)) return { id: rule.id, message: rule.message, instead: [...(rule.instead ?? [])] };
  }
  return null;
}
