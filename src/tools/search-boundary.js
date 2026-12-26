import { wantsCaptionedVideo, wantsVerticalVideo } from "./video-intent.js";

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

const otherLanguage = "german|french|italian|portuguese|japanese|chinese|korean|arabic|hindi|russian|dutch|spanish|polish|vietnamese|thai|turkish";
const translateTo = new RegExp(String.raw`\b(?:in|into|to) (?:${otherLanguage})\b`);
// Match the language of the speech or requested transcript, not a subject
// like "an English interview about Japanese food".
const speechLanguage = new RegExp(String.raw`\b(?:${otherLanguage}) (?:language )?(?:speech|audio|recordings?|interviews?|videos?|voice memos?|calls?|podcasts?|transcri\w*|mp[34]|wav)\b|\bin (?:${otherLanguage})\b(?= $| (?:please|for me|and|with|as)\b)`);

const foreignCaptions = new RegExp(String.raw`\b(?:${otherLanguage}) (?:subtitles?|captions?|subs)\b`);
const boundaryClip = /\b(?:videos?|mp4|mov|m4v|webm|mkv|footage|films?|movies?|reels?|vlogs?|tiktoks?|clips?)\b/;

// "Before I post it" is not about a post.
const photoOrPost = "(?:photos?|pictures?|pics?|images?|selfies?|screenshots?|png|jpe?g|memes?|(?<!(?:i|we|to|can) )posts?)";

const imagePairRe = new RegExp(String.raw`\b(${boundaryImage})(?: (?:files?|images?|photos?|pictures?|pics?))? (?:in)?to (?:an? )?(${boundaryImage})\b`);
const mediaPairRe = new RegExp(String.raw`\b(${boundaryMedia}|videos?|audio|recordings?)(?: (?:files?|voice memos?|memos?|notes?|clips?|recordings?))? (?:in)?to (?:an? )?(${boundaryMedia}|gif)\b`);
const mediaSourceRe = new RegExp(`^(?:${boundaryMedia})$`);
const photoCaptionRe = new RegExp(String.raw`\bcaptions? (?:\w+ ){0,3}${photoOrPost}\b|\b${photoOrPost} caption`);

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
      const pair = q.match(imagePairRe);
      if (pair && pair[1].replace("jpeg", "jpg") !== pair[2].replace("jpeg", "jpg")) return true;
      return /\b(?:convert\w*|change|save) (?:\w+ ){0,4}(?:to|into|as) (?:an? )?(?:heic|jpe?g|webp|bmp|tiff?|avif|ico|svg)\b/.test(q) ||
        /\bconvert\w* (?:\w+ ){0,2}(?:heic|heif|webp|avif|bmp|tiff?)\b/.test(q);
    },
  },
  {
    id: "media-format",
    message: "ToolDrawer can't convert audio or video formats.",
    test: (q) => {
      const pair = q.match(mediaPairRe);
      // A named media file ("a.m4a to mp3") is the source even when a folder is called "notes".
      if (pair && pair[1] !== pair[2] && (mediaSourceRe.test(pair[1]) || !boundaryTextSource.test(q))) return true;
      return /\bconvert\w* (?:\w+ ){0,4}(?:to|into|as) (?:an? )?(?:mp3|mp4|m4a|wav|mov|avi|mkv|ogg|flac|aac|webm)\b/.test(q) && !boundaryTextSource.test(q);
    },
  },
  {
    // Only the final format can be the destination. In "save an MP3 file
    // as text", MP3 names the input. Keep local video and thumbnail exports.
    id: "file-format",
    message: "ToolDrawer can't save that result in the requested format.",
    test: q => {
      const format = q.match(/(?<!not |don t |without )\b(?:save|export|render|download) (?:(?:(?:the|my|this|an?) )?(?:(?!not |and |then )\w+ ){0,2}(?:as|to|in) )?(?:an? )?(?:transparent |cleaned )?(mp3|m4a|ogg|aac|flac|opus|avi|mov|mkv|gif|jpe?g|webp|svg|heic|tiff?|pdf|csv|xlsx?)(?: file| format)?(?: please)? $/)?.[1];
      if (!format) return false;
      if (/^jpe?g$/.test(format)) return !/\b(?:frames?|thumbnails?|highlights?|moments?)\b/.test(q);
      return !/^(mov|mkv)$/.test(format) || !/\b(?:music|song|soundtrack)\b/.test(q);
    },
  },
  {
    // An intervening action ends the match, as in "add captions and remove music".
    id: "media-edit",
    message: "ToolDrawer can't add music, noise, pauses or filler words to a recording.",
    test: q => /(?<!not |don t |without )\b(?:add|put|insert|mix in) (?:(?!(?:and|then|to|on|with|remove|strip|keep|no|not|captions?|subtitles?)\b)\w+ ){0,3}(?:music|song|soundtrack|noise|hiss|pauses?|silence|filler words?)\b(?! (?:remov\w*|reduction|suppression|video)\b)/.test(q),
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
        !/\b(?:transcri\w*|text|written|writing|captions?|subtitles?)\b/.test(q) &&
        !/\b(?:dead air|pauses?|silences?|silent (?:parts?|bits?|gaps?)|quiet gaps?)\b/.test(q) ||
        /\bfiller word remov\w*\b|\bedit (?:\w+ ){0,2}(?:audio|recordings?|podcasts?) by\b/.test(q)),
  },
  {
    id: "make-video",
    message: "ToolDrawer can't generate a new video from a description.",
    // A film can also be the input, as in "add captions to a short film about trains".
    test: (q) =>
      /\b(?:make|create|generate) (?:me )?(?:an? )?(?:(?:short|animated|new|ai) ){0,2}(?:film|movie|video|clip) (?:about|of|showing|from (?:a |this |my )?(?:text|prompt|description))\b/.test(q) &&
      !wantsVerticalVideo(q) && !wantsCaptionedVideo(q) && !/\b(?:ums?|uhs?|fillers?|pauses?)\b/.test(q),
  },
  // Add Captions uses the video's English speech. Reframe Video outputs 9:16.
  {
    id: "import-subtitles",
    message: "ToolDrawer can't burn an existing SRT or VTT file into a video.",
    instead: ["add-captions"],
    test: (q) => /(?<!\b(?:no|not|without) (?:\w+ ){0,2})\b(?:srt|vtt|webvtt)\b/.test(q) && /\b(?:burn\w*|hard ?cod\w*|embed\w*|overlay)\b/.test(q) ||
      /\b(?:put|add|attach|apply|merge|combine) (?:\w+ ){0,3}(?:srt|vtt|webvtt|(?:subtitle|caption) files?) (?:on|onto|to|into|with) /.test(q) && boundaryClip.test(q),
  },
  {
    id: "video-shape",
    message: "ToolDrawer can't make a video square, wide or 4:5. Reframe Video makes a vertical 9:16 copy.",
    instead: ["reframe-video"],
    test: (q) => boundaryClip.test(q) && !wantsVerticalVideo(q) &&
      /\b(?:make|turn|convert|change|crop|resize|reframe|flip|export) (?:\w+ ){0,6}(?:square|horizontal|landscape|wide ?screen|16 9|1 1|4 5) (?!videos? |clips? |footage )/.test(q) &&
      !/\b(?:captions?|subtitles?|transcri\w*|noise|noisy|photos?|pictures?|images?|thumbnails?)\b/.test(q),
  },
  {
    id: "remove-captions",
    message: "ToolDrawer can't remove captions already in a video.",
    // A word for another job ends the match: "remove ums and add captions".
    test: (q) => /\b(?:remove|erase|strip|delete|hide|disable|turn off|get rid of) (?:(?!(?:add|and(?! captions| subtitles| subs)|then|from|ums?|fillers?|words?|pauses?|silences?|stutters?|noise|background)\b)\w+ ){0,3}(?:captions?|subtitles?|subs)\b/.test(q) ||
      /\b(?:captions?|subtitles?|subs) (?:remov(?:er|al)\b|off $)/.test(q),
  },
  {
    id: "photo-caption",
    message: "ToolDrawer can't caption photos or write captions for posts.",
    test: (q) => !boundaryClip.test(q) &&
      photoCaptionRe.test(q.replace(/\b(?:in|on)(?:to)? the picture\b/g, "")),
  },
  {
    id: "translate",
    message: "ToolDrawer can't translate documents, text or subtitles.",
    test: (q) => /(?<!\bwithout )\btranslat(?:e|es|ed|ing|ion|ions)?\b/.test(q) ||
      (/\b(?:subtitles?|captions?|srt|vtt|subs)\b/.test(q) && (translateTo.test(q) || foreignCaptions.test(q))) ||
      (/\b(?:dub\w*|lip ?sync)\b/.test(q) && (translateTo.test(q) || foreignCaptions.test(q))),
  },
  {
    id: "english-only",
    message: "ToolDrawer can't transcribe speech in languages other than English.",
    test: (q) => /\b(?:transcri\w*|speech to text|audio to text)\b/.test(q) && speechLanguage.test(q),
  },
];

export function normalizeBoundaryText(query) {
  return " " + String(query ?? "").slice(0, 512).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
}

/**
 * Returns every matching boundary rule for `query` as { id, message, instead, rule }.
 * Used by catalog search to retire rules that a live tool now covers while keeping
 * every remaining boundary active. Stop at the first hit when no rule can retire.
 */
export function matchingBoundaries(query, more = [], firstOnly = false) {
  const q = normalizeBoundaryText(query);
  if (q.length < 4) return [];
  const rules = more.length ? [...boundaryRules, ...more] : boundaryRules;
  const hits = [];
  for (const rule of rules) {
    if (!rule.test(q)) continue;
    hits.push({ id: rule.id, message: rule.message, instead: [...(rule.instead ?? [])], rule });
    if (firstOnly) break;
  }
  return hits;
}

/**
 * Returns { id, message, instead } when ToolDrawer has no tool for the request,
 * otherwise null. `id` is a fixed label; `instead` holds tool ids. `more` adds
 * rules checked after these: find_tool passes the ones in search-boundary-more.js.
 */
export function searchBoundary(query, more = []) {
  const [hit] = matchingBoundaries(query, more, true);
  return hit ? { id: hit.id, message: hit.message, instead: hit.instead } : null;
}
