// Requests no ToolDrawer tool can finish, such as a PDF to Word conversion.
// Search answers these honestly instead of listing tools that only share a
// word ("pdf") with the request. `instead` names tools that can do a related,
// useful part of the job, and the message says so in plain words.
//
// Plain module with no imports: scripts/site-assets.mjs inlines it ahead of
// src/ui/atelier/rank.client.js for the /tools page, so its top-level names
// must not clash with rank.client.js or that page's script.

const boundaryImage = "heic|heif|png|jpe?g|webp|bmp|tiff?|svg|avif|ico|gif";
const boundaryMedia = "mp3|m4a|wav|ogg|opus|flac|aac|wma|aiff?|mp4|m4v|mov|avi|mkv|webm|wmv|flv|3gp";
// A photo request that names a real job (cut out, enlarge, trace) is not a format change.
const boundaryPhotoJob = /\b(?:background|transparent|cut ?out|bigger|larger|upscal\w*|enlarge|sharpen|line art|outline|colou?ring|tracing|stencil|faces?|text|words|ocr|searchable)\b/;
// Text you can listen to is a narration request, even when it names an audio format.
const boundaryTextSource = /\b(?:text|notes?|script|article|draft|email|words|pdf|md|markdown|txt|book|ebook|chapters?|essay|story|document|paragraph|sentences?|selfie|captions?|subtitles?|srt|vtt)\b/;

const boundaryDataFile = "xlsx?|xls|csv|tsv|json|xml|yaml|vcf|vcard|docx?|odt|rtf|epub|mobi|html|ods|numbers";
const boundaryOtherLanguage = /\b(?:german|french|italian|portuguese|japanese|chinese|mandarin|korean|arabic|hindi|russian|dutch|polish|turkish|swedish|vietnamese|thai|greek|hebrew)\b/;

const boundaryRules = [
  {
    id: "word-file",
    message: "ToolDrawer can't make Word files. It can copy editable text from a PDF or scan for you to paste into one.",
    instead: ["extract"],
    test: (q) =>
      (/(?<!how )\b(?:in)?to (?:an? |editable |microsoft |ms )*(?:word|docx?|google docs?)\b(?! for)/.test(q) ||
        /\b(?:docx?|word doc\w*) (?:version|file|copy|format)\b/.test(q)) &&
      /\b(?:convert\w*|turn|change|export|save|make|transform|switch|pdfs?|scan\w*|images?|photos?|pictures?|files?|documents?|jpe?g|png|text|txt|screenshots?)\b/.test(q),
  },
  {
    id: "word-source",
    message: "ToolDrawer can't open or convert Word files.",
    instead: [],
    test: (q) =>
      /\b(?:word|docx?|google docs?)(?: (?:doc|docs|document|documents|file|files))? (?:in)?to (?:an? )?(?:pdf|jpe?g|png|image|epub)\b/.test(q),
  },
  {
    id: "slides",
    message: "ToolDrawer can't make slides or PowerPoint files.",
    instead: [],
    test: (q) =>
      /\b(?:pptx?|powerpoint|keynote) (?:in)?to\b/.test(q) ||
      (/\b(?:convert\w*|turn|change|export|save|make|create|build|transform)\b/.test(q) &&
        /\b(?:to|into|as|make|create|build) (?:an? |some )?(?:powerpoint|pptx?|keynote|slides|slide ?deck|slideshow|presentation)\b/.test(q)),
  },
  {
    id: "image-format",
    message: "ToolDrawer can't convert image formats.",
    instead: [],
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
    instead: [],
    test: (q) => {
      const pair = q.match(new RegExp(String.raw`\b(${boundaryMedia}|videos?|audio|recordings?)(?: files?)? (?:in)?to (?:an? )?(${boundaryMedia}|gif)\b`));
      if (pair && pair[1] !== pair[2] && !boundaryTextSource.test(q)) return true;
      return /\bconvert\w* (?:\w+ ){0,4}(?:to|into|as) (?:an? )?(?:mp3|mp4|m4a|mov|avi|mkv|ogg|flac|aac|webm)\b/.test(q) && !boundaryTextSource.test(q);
    },
  },
  {
    id: "compress",
    message: "ToolDrawer can't compress files or make them smaller.",
    instead: [],
    test: (q) =>
      /\b(?:compress\w*|shrink|reduce (?:the |its |their )?(?:file )?size|smaller (?:file|size)|(?:make|get) (?:\w+ ){0,3}smaller)\b/.test(q) &&
      /\b(?:pdfs?|videos?|mp4|mov|images?|photos?|pictures?|jpe?g|png|files?|zip|attachments?)\b/.test(q) &&
      !/\b(?:pauses?|silences?|gaps?|dead air|threads?|conversation|messages|chat)\b/.test(q),
  },
  {
    id: "translate",
    message: "ToolDrawer can't translate documents or text. It can translate Spanish subtitles into English.",
    instead: ["translate-subtitles"],
    test: (q) => /\btranslat\w*\b/.test(q) && (!/\b(?:subtitles?|captions?|srt|vtt|webvtt|spanish|cues?|video|movie|film)\b/.test(q) ||
      // Subtitles in any pair but Spanish to English.
      boundaryOtherLanguage.test(q) || /\benglish\b.*\b(?:in)?to spanish\b/.test(q)),
  },
  {
    id: "file-format",
    message: "ToolDrawer can't convert file formats.",
    instead: [],
    test: (q) => {
      const pair = q.match(new RegExp(String.raw`\b(${boundaryDataFile})(?: files?)? (?:in)?to (?:an? )?(${boundaryDataFile}|pdf)\b`));
      return Boolean(pair && pair[1] !== pair[2]);
    },
  },
  {
    id: "pdf-pages",
    message: "ToolDrawer can't split, rotate, sign or unlock PDFs, or change their pages.",
    instead: [],
    test: (q) =>
      /\b(?:pdfs?|documents?|contract|agreement|pages)\b/.test(q) &&
      /\b(?:split|rotate|reorder|rearrange|unlock|locked|encrypt|decrypt|password|page numbers?|number the pages|e ?sign|sign (?:the |a |my |this )?(?:pdf|document|contract|agreement|form)|(?:add|insert|put) (?:\w+ ){0,3}signature|(?:delete|remove|insert|extract) (?:\w+ ){0,2}pages?|watermark)\b/.test(q) &&
      !/\b(?:redact|black out|hide|mask|cover|blur|listen\w*|hear|aloud|audio|narrat\w*|wav|mp3|commute)\b/.test(q),
  },
  {
    id: "photo-edit",
    message: "ToolDrawer can't resize, crop, filter or retouch photos.",
    instead: [],
    test: (q) =>
      /\b(?:resiz\w*|crop|rotate|flip|colori[sz]e|red ?eye|filters?|luts?|presets?|colou?r grad\w*|vintage|watermark\w*|collage|face ?swap|swap (?:\w+ )?faces|age filter|look (?:\d+ years )?(?:older|younger)|whiten|smooth (?:\w+ )?skin|skin retouch\w*|replace (?:\w+ ){0,3}sky|sky replac\w*|meme|text overlay|straighten (?:\w+ )?horizon|horizon)\b/.test(q) &&
      /\b(?:photos?|pictures?|pics?|images?|jpe?g|png|webp|selfies?|portraits?|landscape)\b/.test(q) &&
      !/\b(?:white ?board|board|product|listing|shop|store|marketplace|square|corners|upscal\w*|enlarge|bigger|larger|\d ?x|double|triple|times|pdfs?|figures?|charts?|exhibits|tables|graphs|transparent|background|cut ?out|isolate|sticker)\b/.test(q),
  },
  {
    id: "media-edit",
    message: "ToolDrawer can't add effects to video or audio, such as speed changes, transitions, music or stabilizing.",
    instead: [],
    test: (q) =>
      /\b(?:stabiliz\w*|shaky|slow ?mo\w*|slow motion|speed (?:it )?up|\d(?:\.\d)?x speed|playback speed|crossfade|transitions?|(?:every|each|all|individual) frames?|frames? (?:from|of)|green ?screen|chroma ?key|colou?r grad\w*|(?:add|put) (?:\w+ ){0,3}(?:background )?music|(?:merge|join|stitch|combine) (?:\w+ ){0,3}(?:videos?|clips|mp4s?)|dub\w*|lip ?sync|reverse (?:the |a )?(?:video|clip)|loudness|lufs|normali[sz]e (?:\w+ ){0,2}(?:volume|loudness|audio))\b/.test(q) &&
      /\b(?:videos?|clips?|mp4|mov|footage|film|movie|recordings?|podcast|audio|lecture|episode|track|songs?|reel)\b/.test(q) ||
      /\b(?:videos?|screen recordings?|clips?|mp4|mov|footage) (?:\w+ ){0,3}(?:in)?to (?:an? )?(?:animated )?gifs?\b/.test(q) && !/\b(?:dumpling|selfie|face)\b/.test(q),
  },
  {
    id: "make-audio",
    message: "ToolDrawer can't make music, clone or change voices, separate vocals or name a song.",
    instead: [],
    test: (q) =>
      /\b(?:(?:compose|generate|create|make|write) (?:\w+ ){0,4}(?:music|song|beat|jingle|soundtrack|melody|sound effects?|sfx|whoosh)|royalty ?free|clone (?:\w+ )?voice|voice clon\w*|voice changer|change (?:\w+ )?(?:voice|pitch)|pitch (?:up|down|shift\w*)|semitones?|deeper voice|sound deeper|(?:remove|isolate|separate|extract) (?:the )?vocals|vocal remov\w*|karaoke (?:track|version)|instrumental|(?:identify|name|recogni[sz]e) (?:the |this |a )?song|what song)\b/.test(q),
  },
  {
    id: "make-image",
    message: "ToolDrawer can't generate images, logos or art.",
    instead: [],
    test: (q) =>
      /\b(?:generate (?:\w+ ){0,3}(?:image|picture|photo|art|artwork|logo|illustration|icon)|ai (?:art|image|picture)|art generator|image generator|text to image|(?:make|create|design|draw) (?:me )?(?:an? )?(?:new )?(?:logo|icon|favicon|illustration|painting)|realistic (?:render\w*|image)|rendered image|vectori[sz]\w*|(?:in)?to (?:an? )?svg|favicon)\b/.test(q) &&
      !/\b(?:colou?ring|line ?art|trac(?:e|ing)|outlines?|stencil|activity (?:page|sheet))\b/.test(q),
  },
  {
    id: "writing",
    message: "ToolDrawer can't write, summarize or proofread text.",
    instead: [],
    test: (q) =>
      /\b(?:summari[sz]\w*|summary|bullet points|action items|tl ?dr|proofread\w*|grammar|spell ?check\w*|spelling (?:mistakes|errors)|paraphrase|rewrite|write (?:a|an|me|my) (?:\w+ ){0,3}(?:letter|email|essay|post|poem|story|bio|caption for|reply)|draft (?:a|an) (?:email|letter|reply|post))\b/.test(q) &&
      !/\b(?:themes?|counts?|survey|feedback|reviews|responses|aloud|out loud|by ear|listen|hear|read (?:it|this|my) (?:\w+ )?(?:to me|back)|so (?:i|we|they) can (?:\w+ ){0,2}summari[sz]e|restore)\b/.test(q),
  },
  {
    id: "code",
    message: "ToolDrawer can't write or fix code.",
    instead: [],
    test: (q) =>
      /\b(?:python|javascript|typescript|java|sql|regex|regular expression|git|merge conflict|deploy (?:a |an |my |the )?(?:\w+ )?(?:app|site|server|service|code|website)|docker|kubernetes|vps|nginx|api|typeerror|nonetype|exception|stack trace|compile|unit tests?|src|node app|app ts|app js)\b/.test(q) &&
      !/\b(?:screenshots?|screen grabs?|screen captures?|bug report|support ticket)\b/.test(q),
  },
];

/**
 * Returns { id, message, instead } when ToolDrawer has no tool for the request,
 * otherwise null. `id` is a fixed label; `instead` holds tool ids.
 */
export function searchBoundary(query) {
  const q = " " + String(query ?? "").slice(0, 512).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() + " ";
  if (q.length < 4) return null;
  for (const rule of boundaryRules) {
    if (rule.test(q)) return { id: rule.id, message: rule.message, instead: rule.instead.slice() };
  }
  return null;
}
