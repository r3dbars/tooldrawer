// Scalable local catalog search and two-stage stdio MCP discovery (find_tool + run_tool).
// Shared by `tooldrawer list --query` and `tooldrawer mcp --two-stage` (or automatically
// when the local catalog grows past MAX_DIRECT_LOCAL_TOOLS).
import { CallToolRequestSchema, InitializeRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { LOCAL_TOOLS } from "./catalog.mjs";
import { inputError } from "./core/errors.mjs";
import { failedCall as toolError } from "./mcp-errors.mjs";
import { fold, OTHER_NAMES } from "./shared/tool-names.js";
import { withinOneEdit } from "./shared/one-edit.js";
import { boundaryRules, scoreTerms, wantsSubtitles } from "./shared/search-terms.js";
import { cutsVideoSpeech, wantsCaptionedVideo, wantsVerticalVideo } from "./shared/video-intent.js";
import { suggestCommand, websiteOnly, retiredCommand } from "./suggest.mjs";

export const MAX_DIRECT_LOCAL_TOOLS = 13;
const MAX_BROWSE_LOCAL = 15;
const MAX_SEARCH_LOCAL = 8;

const STOPWORDS = new Set((
  "a about after all also am an and any are as at available be before between both but by can could " +
  "do does each either else every few for from get got has have help here how i if in into is it its " +
  "just less let like list may me might more most much must my need no nor not now of off on once one " +
  "only or other our out over own per please plus ready same should show since so some something still " +
  "such than that the their them then there these they this those through to too tool tools tooldrawer " +
  "under until up very via want was we were what when where whether which while who will with without " +
  "would you your"
).split(" "));

const GENERIC = new Set((
  "audio sound voice voices speech recording recordings video videos vid vids clip clips footage movie movies film films " +
  "vlog vlogs reel reels scene scenes frame frames photo photos image images picture pictures pic pics screenshot screenshots " +
  "file files folder folders directory document documents doc docs pdf pdfs page pages text txt email emails " +
  "media podcast podcasts interview interviews meeting meetings memo memos stream streams track tracks song songs music " +
  "mp3 mp4 wav m4a m4v mov webm ogg flac aac opus wma aiff aif mkv avi wmv flv " +
  "png jpg jpeg webp tiff tif avif heic heif gif svg bmp ico json csv xml yaml yml html md markdown " +
  "docx pptx ppt xlsx xls zip tar gz rar pcm khz hz mono stereo h.264 h264 libx264 hdr sdr " +
  "save saved export exported share shared local locally computer device desktop phone web online browser free offline " +
  "private privately copy copied new make maker create turn use run open result results return input output " +
  "path paths name names metadata size sizes length width height dimensions pixel pixels px duration durations " +
  "second seconds sec minute minutes min hour hours time times timed byte bytes mb kb gb sha sha256 hash " +
  "format formats count counts total max min default optional optionally short long small large big wide full " +
  "plain raw clear simple fast quick old good better best super english word words line lines paragraph paragraphs " +
  "content contents data info description argument stdin mode auto preset level detail speed start end " +
  "score confidence reason metrics statistics stats receipt multiple query queries controls true false " +
  "ffmpeg ffprobe chrome google mac windows linux node wasm onnx quantized bundled installed natively native " +
  "add edit edited editing editor remove remover removal find finder search cut trim read separate separated " +
  "separation extract extractor reduce reduction detect detector identify label labels strip align keep keeps " +
  "clean cleaned cleaner cleanup enhance enhanced enhancer generate generated generating generator burn burned burning " +
  "follow follows following reference ranked background subject talking head horizontal landscape"
).split(" "));

// Common English words one edit away from a catalog keyword that are not typos.
const NOT_TYPOS = new Set((
  "audit chapter charter clatter clear noise output recover remote render rename revolution " +
  "scale scene shall share shot shots smell sneak speed spoken stall steak"
).split(" "));

const EXTRA_TERMS_BY_CLI = Object.freeze({
  speak: "narrate voiceover flashcard reader",
  transcribe: "srt vtt webvtt dictate verbatim wording",
  cutout: "backdrop foreground silhouette sticker isolate collage",
  "clean-audio": "noisy hiss static hum buzz rumble chatter fan fridge heater projector traffic ventilation scratchy",
  upscale: "pixelated sharpen enlarge thumbnail",
  "edit-video": "uh uhs",
  "add-captions": "karaoke hardcoded",
  "reframe-video": "shorts reels tiktok",
  "find-moments": "standout",
  "remove-music": "instrumental backing bgm",
});

// High-value words that are generic on their own (so "music" or "background" alone
// never offers a tool) but still benefit from 1-edit typo correction inside job phrases
// like "remove backgroud from photo" or "remove musci from video".
const PHRASE_TYPO_WORDS = ["background", "music"];

const isPureNumber = (token) => /^\d+(?:\.\d+)?$/.test(token);
const isGenericToken = (token) => GENERIC.has(token) || isPureNumber(token);

const norm = (value) => String(value ?? "").toLowerCase().trim();
const preprocess = (value) => norm(value)
  .replace(/(\d)\s*×/g, "$1x")
  .replace(/\.(mp3|m4a|m4v|wav|mp4|webm|mov|mkv|ogg|flac|aac|jpe?g|png|webp|heic|heif|tiff?|avif|gif|svg|pdf|txt|srt|vtt|json|csv)\b/g, " $1")
  .replace(/(?<!\d):|:(?!\d)/g, " ");
const tokenize = (value) => preprocess(value)
  .split(/[^a-z0-9+.#:]+/)
  .map((t) => t.replace(/^[.#:]+|[.#:]+$/g, ""))
  .filter((t) => t && !STOPWORDS.has(t));
const stem = (word) => {
  if (word.length <= 4) return word;
  if (word === "speaker" || word === "speakers") return "speaker";
  if (word === "spoken") return "spoken";
  return word.replace(/(ing|ers|er|ed|es|s|e|ion|ions)$/, "");
};

// Words somebody wants out of a recording, and the retakes they left in it.
const SAID = String.raw`(?:false starts?|restarts?|retakes?|(?:bad|repeated|extra) takes?|first (?:attempt|take|try)|flubs?|flubbed \w+|(?:chosen|selected|specific|spoken|repeated)(?: spoken)? (?:words?|lines?|phrases?|sentences?)|(?:sentence|line|phrase|part|bit|words?) where (?:i|he|she|they|we)\b)`;
const CHOSEN_CUT = new RegExp(String.raw`\b(?:cut|remove|delete|strike|drop|take|edit|get rid of)(?: out)? (?:\w+ ){0,4}${SAID}`, "g");
const SPOKEN_VIDEO = /\b(?:videos?|clips?|mp4|mov|webm|m4v|footage|vlogs?|talking head)\b/;
const ON_VIDEO = /\b(?:put|show|display|overlay|add) (?:the )?subtitles? (?:directly )?(?:on|onto|over|to) (?=(?:\w+ ){0,3}(?:videos?|clips?|it|mp4|mov|webm|footage)\b(?! as (?:a |an )?(?:separate|srt|vtt|file)))/g;
// "Make a logo" asks for generation. "Make a logo bigger" needs an existing image.
const ENLARGE_IMAGE = /\bmake (?:my |this |the |a |an |our )?(?:small |tiny )?(?:logos?|icons?|images?|photos?|pictures?|pngs?) (?:bigger|larger|twice (?:the size|as (?:big|large|wide)))\b/;

// Pair a requested result with its source. "Text" and "voice" alone describe
// several tools, and the direction matters even when the same words occur.
const QUERY_PHRASES = [
  [/\b(?:hear|listen to) (?:my|this|the|our|these) (?:script|draft|text|notes?|article|paragraph|email|essay|transcript)\b/g, " read aloud "],
  [/\b(?:wav|audio|speech|voiceover) (?:file )?from (?:my |this |the |a |an )?(?:script|text|notes?|article|paragraph|email|essay|draft)\b/g, " text to speech tts "],
  [/\b(?:text (?:copy|version) of|(?:get|extract|pull) (?:the )?text (?:from|out of)) (?:\w+ ){0,3}(?:audio|recording|meeting|interview|video|podcast|voice memo|wav|mp3|m4a|mp4)\b/g, " transcribe "],
  [/\b(?:write|type) (?:down|out|up) what (?:was|is|has been) said\b/g, " transcribe "],
  [/\b(?:who (?:is |was )?(?:talking|speaking|talks|speaks|spoke) (?:and )?(?:when|at (?:each|what|which))|when (?:the )?(?:voice|speaker) changes)\b/g, " speaker diarization "],
  [/\bread (?:my|this|the|our) (?:script|draft|text|notes?|article|paragraph|email|essay|transcript) to me\b/g, " tts "],
  [/\b(?:write|type) (?:down|out|up) (?:everything|what) (?:they|we|i|he|she) said\b/g, " transcribe "],
  [/\b(?:who said what|how many (?:people|voices) (?:are |were )?(?:speaking|talking|spoke)|when each (?:person|speaker) (?:starts? |stops? )?(?:talking|speaking|spoke|talks|speaks))\b/g, " speaker diarization "],
  [/\b(?:find|locate|spot) (?:the |a |all )?scenes? (?:with|showing|of)\b/g, " find moments "],
  [/\b(?:speech|audio|video|recording|mp3|m4a|wav|mp4|webm|mov|ogg|flac|voice[\s-]+(?:memo|note))\s+(?:files?\s+)?(?:in)?to\s+(?:(?!(?:speech|audio|wav|mp3|mp4|video)\b)\w+\s+){0,3}(?:text|txt|writing)\b/g, " stt transcribe "],
  [/\b(?:write\s+(?:out|down)|type\s+(?:out|up)|extract|pull)\s+(?:\w+\s+){0,3}(?:spoken\s+)?words\s+(?:from|in|of)\s+(?:\w+\s+){0,4}(?:audio|speech|voice|recording|memo|interview|meeting|podcast|video|wav|mp3|m4a|mp4)\b/g, " stt transcribe "],
  [/\btext[\s-]*(?:in)?to[\s-]*(?:speech|audio|wav|spoken(?:\s+(?:wav|audio))?)\b/g, " tts "],
  [/\b(?:turn|convert)\s+(?:my\s+|this\s+|the\s+)?(?:text|script|notes?|paragraph|article|draft)\s+(?:in)?to\s+(?:a\s+|an\s+)?(?:spoken\s+)?(?:wav|audio|speech|voice)\b/g, " tts "],
  [/\bbackground[\s-]+(?:noise|chatter|hiss|hum|buzz|static)\b/g, " denoise "],
  [/\b(?:remove|strip|cut|delete|erase|drop|clear|get rid of|take)\s+(?:(?!(?:and|then|add|overlay|captions?|subtitles?)\b)\w+\s+){0,3}(?:background\s+)?(?:music|song|soundtrack|bgm|score|backing track)\b/g, " soundtrack vocal isolation "],
  [/\b(?:separate|split|isolate|extract|keep)\s+(?:\w+\s+){0,2}(?:speech|voice|vocals?|dialogue|talking)\s+(?:from|out of|without|over)\s+(?:\w+\s+){0,3}(?:music|song|soundtrack|bgm|score|backing track)\b/g, " soundtrack vocal isolation "],
  [/\b(?:separate|split)\s+(?:\w+\s+){0,3}(?:music|song|soundtrack|bgm|score)\s+(?:from|out of)\s+(?:\w+\s+){0,2}(?:speech|voice|vocals?|dialogue|talking)\b/g, " soundtrack vocal isolation "],
  [/\b(?:no|remove(?:\s+the)?|erase(?:\s+the)?)\s+background\b(?!\s+(?:noise|music|soundtrack|song|hiss|hum|chatter|static)\b)/g, " cutout background "],
  [/(?<!(?:keep|keeps|keeping|preserve|preserves|preserving|retain|retains|retaining)\s+(?:its\s+|the\s+|any\s+)?)\b(?:make|turn|save|export)\s+(?:\w+\s+){0,3}(?:transparent\s+(?:png|background)|background\s+transparent)\b/g, " cutout "],
  [/\bcut[\s-]+out\b(?! (?:\w+ ){0,3}(?:pauses?|gaps?|dead air|silences?|fillers?|ums?|uhs?)\b)/g, " cutout "],
  [/(?<!playing it )\bout[\s-]+loud\b/g, " aloud "],
  [/\b9\s*x\s*16\b/g, " 9:16 "],
  [/\b16\s*x\s*9\b/g, " 16:9 "],
  [/\b(?:clean[\s-]+up|clear up(?: the sound of)?|enhance)\s+(?:my\s+|this\s+|the\s+|our\s+|a\s+)?(?:(?:noisy|podcast|interview|meeting|voice|audio)\s+){0,2}(?:audio|voice|speech|recording|podcast|interview|sound|wav|mp3|m4a)\b/g, " denoise clean audio "],
  [/\b(?:burn(?:ed|ing)?(?:[\s-]+in)?|hard[\s-]?cod(?:e|ed|ing)|hard[\s-]?sub(?:s|bed|bing)?|embed(?:ded|ding)?)\s+(?:\w+\s+){0,3}(?:srt|vtt|webvtt|subtitles?)(?:\s+files?)?(?:\s+(?:in|into|on|onto|to)\s+(?:\w+\s+){0,3}(?:videos?|mp4|mov|webm|mkv|clips?|footage))?\b/g, " add-captions burn captions "],
  [/\b(?:find|locate|pull|spot|discover|extract)\s+(?:\w+\s+){0,3}(?:best|top|standout|key|viral)\s+(?:\w+\s+){0,2}(?:clips?|moments?|parts?|segments?|scenes?)\b|\b(?:best|standout|key|viral)\s+(?:clips?|moments?|scenes?)\b/g, " find moments highlights "],
  [/\bsearch\s+(?:a\s+|my\s+|this\s+|the\s+|local\s+)?(?:videos?|mp4|mov|mkv|webm|footage|clips?)\b/g, " find moments search video "],
  // How-to phrasing from the installed-100 / organic-100 set.
  [/\b(?:into|as)\s+(?:a\s+)?recording\b/g, " tts "],
  [/\bspoken version\b/g, " tts "],
  [/\b(?:wav|sound file)\s+that says\b/g, " tts "],
  [/\bfile of someone saying\b/g, " tts "],
  [/\b(?:blog posts?|notes?|essay|flashcard|script|wording)\s+(?:into|as)\s+(?:audio|speech|a voice)\b/g, " tts "],
  [/\b(?:phone tree|audio cue|talking instruction)\b/g, " tts "],
  [/\bread it to me\b/g, " tts "],
  [/\blisten to (?:my |an |this |these )?(?:(?:study |english |written )?notes|essay|draft)\b/g, " tts "],
  [/\bpaste a paragraph\b/g, " tts "],
  [/\bin a friendly voice\b/g, " tts "],
  [/\bcalm english voice\b/g, " tts "],
  [/\bhear how my\b/g, " tts "],
  [/\breader i can use\b/g, " tts "],
  [/\bdifferent voices\b/g, " tts "],
  [/\bwords into (?:my )?notes\b/g, " transcribe "],
  [/\bwritten (?:copy|draft)\b/g, " transcribe "],
  [/\btype it up\b/g, " transcribe "],
  [/\bverbatim\b/g, " transcribe "],
  [/\beditable notes\b/g, " transcribe "],
  [/\bprint out what\b/g, " transcribe "],
  [/\breadable version\b/g, " transcribe "],
  [/\bexact wording\b/g, " transcribe "],
  [/\bspeak directly into a browser\b/g, " transcribe "],
  [/\bsearch it for a phrase\b/g, " transcribe "],
  [/\bread what they said\b/g, " transcribe "],
  [/\bpull the spoken\b/g, " transcribe "],
  [/\b(?:desk fan|computer fan|fan noise)\b/g, " denoise "],
  [/\btone it down\b/g, " denoise "],
  [/\beasier to hear\b/g, " denoise "],
  // An object in the picture is a frame search. Words, sounds and file
  // properties need different tools even when the input happens to be video.
  [/\b(?:find|locate|spot) ((?:[\w-]+ ){1,6})(?:in|within) (?:a |the |this |my |our )?(?:videos?|footage|clips?|mp4|mov|webm|mkv)\b/g,
    (phrase, subject) => {
      if (/\b(?:say|said|says|speaks?|speakers?|spoken|speech|phrases?|words?|voices?|audio|music|songs?|sounds?|noise|pitch|silence|pauses?)\b/.test(subject) ||
          /\b(?:names?|text|titles?|captions?|subtitles?|transcripts?|numbers?|address(?:es)?|typos?|spelling|code)\b/.test(subject) ||
          /\b(?:metadata|rate|bitrate|duration|length|resolution|size|dates?|timecodes?|timestamps?|locations?|coordinates|source|copyright|camera model)\b/.test(subject)) return phrase;
      return tokenize(subject).some(word => !isGenericToken(word)) ? " find moments " : phrase;
    }],
  [/\b(?:fridge|heater|projector|traffic|ventilation)\b/g, " denoise "],
  [/\bscratchy mic\b/g, " denoise "],
  [/\bfuzzy sound\b/g, " denoise "],
  [/\bnoisy (?:spoken |voice )?(?:recording|clip|interview)\b/g, " denoise "],
  [/\bperson out of (?:a |the )?photo\b/g, " cutout "],
  [/\btransparent background\b/g, " cutout "],
  [/\bmake (?:the )?background of (?:\w+ ){0,3}(?:photo|image|picture|logo|portrait) transparent\b/g, " cutout "],
  [/\b(?:couch|kitchen|wall|field|tablecloth) (?:gone|from|behind)\b/g, " cutout "],
  [/\b(?:digital sticker|for a sticker)\b/g, " cutout "],
  [/\bisolate a headshot\b/g, " cutout "],
  [/\bnothing around it\b/g, " cutout "],
  [/\bwithout a white box\b/g, " cutout "],
  [/\bsee-through\b/g, " cutout "],
  [/\balpha channel\b/g, " cutout "],
  [/\bfloating portrait\b/g, " cutout "],
  [/\bdrop the field\b/g, " cutout "],
  [/\bfrom the scenery\b/g, " cutout "],
  [/\b\d{2,4} by \d{2,4}\b/g, " upscale "],
  [/\bbigger version\b/g, " upscale "],
  [/\bdouble the pixel\b/g, " upscale "],
  [/\bblow up\b/g, " upscale "],
  [/\btoo few pixels\b/g, " upscale "],
  [/\bscale it up\b/g, " upscale "],
  [/\bblocky edges\b/g, " upscale "],
  [/\bfuzzy on a large screen\b/g, " upscale "],
  [/\bspoken welcome\b/g, " tts "],
  [/\bwelcome message\b/g, " tts "],
  [/\b(?:audio|voice|speech)\s+\w+\s+into\s+text\b/g, " stt transcribe "],
  [/\binto a document\b/g, " transcribe "],
  [/\bget text and replay\b/g, " transcribe "],
  [/\bspeaker said\b/g, " transcribe "],
  [/\bimprove the sound\b/g, " denoise "],
  [/\bcleaned version\b/g, " denoise "],
  [/\bbring that down\b/g, " denoise "],
  [/\b(?:take|get) (?:the )?background off\b/g, " cutout "],
  [/\bby itself\b/g, " cutout "],
  [/\boutline of\b/g, " cutout "],
  [/\bon its own\b/g, " cutout "],
  [/\bkeep only the \w+ so\b/g, " cutout "],
  [/\blarger frame\b/g, " upscale "],
  [/\blarger copy\b/g, " upscale "],
  [/\btiny picture\b/g, " upscale "],
  [/\bsticker art\b/g, " upscale "],
  [/\blarge enough\b/g, " upscale "],
  [/\b\d{3,4} pixels? wide\b/g, " upscale "],
  [/\b\d{3,4} pixel(?: square| version)?\b/g, " upscale "],
];

function expandQuery(value) {
  let out = ` ${preprocess(value)} `;
  out = out.replace(ENLARGE_IMAGE, " upscale ");
  const video = SPOKEN_VIDEO.test(out);
  if (!video && domainsOfQuery(out).has("image")) {
    out = out.replace(/\b(?:get rid of|drop|strip|delete|take away) (?:the |its |my )?background\b(?! (?:music|song|noise|soundtrack)\b)/g, " cutout ")
      .replace(/\b(?:cut (?:the |my |a |an )?(?!(?:text|logo|watermark|object|words?|date|timestamp)\b)\w+ out of|keep (?:just|only) (?:the )?(?:subject|product|person|foreground) (?:in|from))\b/g, " cutout ")
      .replace(/\b(?:double|triple|quadruple) (?:the |its )?(?:size|resolution|width|height)\b|\b[234]x\b|\btwice as (?:wide|large|big)\b/g, " upscale ");
  }
  if (video) {
    // A visual search needs both a location question and video context.
    const visualSubject = /\bwhere in (?:\w+ ){0,2}(?:videos?|footage|clips?) (?:is|are)\b|\b(?:find|locate|show me) (?:the |a |all )?(?:frames?|shots?) (?:of|with|showing)\b/;
    if ((visualSubject.test(out) || /\b(?:when (?:(?:does|do|did) (?:\w+ ){1,6}(?:appear|show up|enter|leave|jump|cross|start running)|can i see)|(?:show me|find|locate) (?:where|when)|(?:parts?|scenes?|frames?) (?:of (?:the |my |this )?video )?where)\b/.test(out)) &&
        !/\b(?:say|says|said|speaks?|speaking|spoken|mentions?|talks?|talking|hear|phrase|words?|subtitles?|captions?|music|audio|sound|noise)\b/.test(out)) {
      out += " find moments ";
    }
    out = out.replace(/\b(?:keep|follow|track) (?:\w+ ){0,3}(?:speaker|person|presenter)(?: talking)? (?:centered|centred|in (?:the )?frame)\b/g, " reframe vertical ")
      .replace(/\b(?:words|text) (?:appear|show up) as (?:they are |they're |i |we |they )(?:spoken|speak|talk)\b/g, " burn captions ")
      .replace(/\b(?:show|put|display|overlay) (?:the )?(?:spoken )?words (?:on|over) (?:the )?(?:screen|videos?|clips?|footage)\b/g, " burn captions ")
      .replace(/\bburn (?:the |my |this )?(?:timed )?transcript (?:on|onto|in|into)\b/g, " burn captions ")
      .replace(CHOSEN_CUT, " edit-video filler ").replace(ON_VIDEO, " burn captions ");
  }
  if (/\b(?:remove|cut|shorten|trim|tighten|skip|take out|get rid of) (?:\w+ ){0,3}(?:dead air|silences?|(?:silent |awkward |long )?gaps?)\b/.test(out)) {
    if (video) out += " edit-video filler ";
    else if (/\b(?:audio|recordings?|podcasts?|wav|mp3|m4a|voice memos?)\b/.test(out)) out += " clean-audio denoise ";
  }
  for (const [pattern, replacement] of QUERY_PHRASES) out = out.replace(pattern, replacement);
  return out.trim();
}

const QUERY_DOMAIN_RE = [
  ["audio", /\b(?:audio|wav|mp3|m4a|ogg|flac|aac|podcast|voice ?(?:memos?|notes?|recordings?)|voicemail|sound|recordings?|songs?|tracks?|vocals?|dialogue|narration|speech|music|soundtrack|denoise|tts)\b/],
  ["video", /\b(?:videos?|vids?|mp4|mov|webm|mkv|m4v|footage|vlogs?|reels?|tiktoks?|shorts|films?|movies?|clips?|webcam|screen recordings?)\b/],
  ["image", /\b(?:photos?|pictures?|pics?|images?|jpe?g|png|webp|heic|heif|avif|tiff?|svg|gif|selfies?|headshots?|portraits?|screenshots?|icons?|logos?|stickers?|scans?|scanned|cutout|upscale)\b/],
  ["pdf", /\b(?:pdfs?)\b/],
  ["text", /\b(?:text|txt|markdown|md|json|csv|xml|yaml|html|srt|vtt|subtitles?|transcripts?|scripts?|drafts?|essays?|articles?|emails?|paragraphs?|sentences?|notes?|words|docx?|transcribe|stt|tts)\b/],
];

const TOOL_DOMAIN_RE = [
  ["audio", /\b(?:audio|wav|mp3|m4a|ogg|flac|speech|voice|spoken|recording|podcast|vocals?|music|soundtrack|denoise|noise|diariz\w*|speakers?)\b/i],
  ["video", /\b(?:videos?|mp4|mov|webm|mkv|m4v|footage|vlog|talking[- ]head|9:16|vertical|captions?|highlights?|moments?|scenes?)\b/i],
  ["image", /\b(?:photos?|pictures?|images?|png|jpe?g|webp|tiff|avif|pixels?|cutout|upscal\w*|exif|thumbnails?|still image)\b/i],
  ["pdf", /\b(?:pdfs?)\b/i],
  ["text", /\b(?:text|txt|script|transcripts?|subtitles?|srt|vtt|aloud|narrat\w*)\b/i],
];

function domainsOfQuery(phrase) {
  const domains = new Set();
  for (const [name, re] of QUERY_DOMAIN_RE) {
    if (re.test(phrase)) domains.add(name);
  }
  return domains;
}

function domainsOfTool(tool) {
  const domains = new Set();
  const text = [tool.id.replaceAll("-", " "), tool.title, tool.summary, tool.inputSummary ?? tool.input ?? ""].join(" ");
  for (const [name, re] of TOOL_DOMAIN_RE) {
    if (re.test(text)) domains.add(name);
  }
  return domains;
}

const IMAGE_FMT = "heic|heif|png|jpe?g|webp|bmp|tiff?|svg|avif|ico|gif";
const MEDIA_FMT = "mp3|m4a|wav|ogg|opus|flac|aac|wma|aiff?|mp4|m4v|mov|avi|mkv|webm|wmv|flv|3gp";
const SUPPORTED_JOB_WORD = /\b(?:background|transparent|cut ?out|upscal\w*|enlarge|super ?res\w*|resolution|\d ?x|transcri\w*|subtitles?|captions?|srt|vtt|noise|noisy|denoise|fillers?|ums?|uhs?|pauses?|vertical|portrait|9:16|9 16|reframe|music|soundtrack|vocals?|speakers?|diari[sz]\w*|moments?|highlights?|aloud|narrat\w*|voice ?over|tts|stt|spoken)\b/;
const OTHER_LANG = "german|french|italian|portuguese|japanese|chinese|korean|arabic|hindi|russian|dutch|spanish|polish|vietnamese|thai|turkish";
const IMAGE_PAIR_RE = new RegExp(`\\b(${IMAGE_FMT})(?: (?:files?|images?|photos?|pictures?))? (?:in)?to (?:an? )?(${IMAGE_FMT})\\b`);
const MEDIA_PAIR_RE = new RegExp(`\\b(${MEDIA_FMT}|videos?|audio|recordings?)(?: files?)? (?:in)?to (?:an? )?(${MEDIA_FMT}|gif)\\b`);
const FOREIGN_SPEECH_RE = new RegExp(`\\b(?:${OTHER_LANG}) (?:language )?(?:speech|audio|voice|voice ?over|narration|recordings?|interviews?|videos?|voice memos?|calls?|podcasts?|transcri\\w*|subtitles?|captions?|script|text|mp[34]|wav)\\b|\\b(?:in|into|to) (?:${OTHER_LANG})\\b`);

// Compact local guards for explicitly unsupported operations (format conversion,
// compression, translation, opposite-direction edits). Self-retires if a tool in
// `tools` covers the rule in its own title/summary.
const LOCAL_BOUNDARIES = [
  {
    test: (q) => /\b(?:put|show|overlay|burn|add) (?:\w+ ){0,3}(?:captions?|subtitles?) (?:on|onto|over|to|into) (?:\w+ ){0,3}(?:audio|voice|sound|podcast) clips?\b/.test(q),
  },
  {
    test: (q) => /\b(?:separate|selectable|optional|switchable) (?:subtitle|caption) tracks?\b/.test(q),
  },
  // Diarization marks turns. It cannot identify real people or export isolated voices.
  {
    test: (q) => /\b(?:recognize|recognise|identify|match) (?:\w+ ){0,3}(?:speakers?|people|person) by (?:their )?(?:names?|voices?)\b/.test(q),
  },
  {
    test: (q) => /\b(?:each|every|per|individual) (?:speaker|voice) (?:(?:as|to|into|in|on) |(?:a |an )?(?:separate|individual|own) )(?:\w+ ){0,4}(?:wav|mp3|audio files?|tracks?|stems?)\b|\b(?:separate|individual) (?:audio )?(?:files?|tracks?|stems?) (?:for|per) (?:each )?speaker\b/.test(q),
  },
  {
    test: (q) => /\bsummar(?:y of|ize|ise) (?:\w+ ){0,4}(?:transcripts?|recordings?|meetings?|interviews?|podcasts?|videos?)\b/.test(q),
  },
  {
    test: (q) => SPOKEN_VIDEO.test(q) && !/\b(?:photos?|pictures?|images?|png|jpe?g)\b/.test(q) &&
      /\b(?:upscal\w*|(?:remove|erase|replace) (?:the |my |its )?background(?! (?:music|noise|song|soundtrack|hum|hiss|buzz|chatter|static)))\b/.test(q),
  },
  {
    test: (q) => /\b(?:photos?|pictures?|images?|png|jpe?g)\b/.test(q) &&
      /\b(?:denoise|background noise|noise reduction)\b/.test(q) && !/\b(?:audio|voice|recording|video)\b/.test(q),
  },
  {
    test: (q) => {
      if (SUPPORTED_JOB_WORD.test(q)) return false;
      const img = q.match(IMAGE_PAIR_RE);
      if (img && img[1].replace("jpeg", "jpg") !== img[2].replace("jpeg", "jpg")) return true;
      const media = q.match(MEDIA_PAIR_RE);
      if (media && media[1] !== media[2]) return true;
      return /\b(?:save|export|convert\w*|turn|change) (?:\w+ ){0,4}(?:as|to|into) (?:an? )?(?:mp3|m4a|ogg|aac|flac|opus|avi|mov|mkv|gif|jpe?g|webp|svg|heic|tiff?|pdf|docx?|word|pptx?|xlsx?|csv)\b/.test(q);
    },
  },
  {
    test: (q) =>
      /\b(?:compress\w*|shrink|reduce (?:the |its |their )?(?:file )?size|smaller (?:file|size))\b/.test(q) &&
      /\b(?:pdfs?|videos?|mp4|mov|images?|photos?|pictures?|jpe?g|png|files?|zip)\b/.test(q) &&
      !/\b(?:pauses?|silences?|gaps?|dead air)\b/.test(q),
  },
  {
    test: (q) =>
      /(?<!\bwithout )\btranslat(?:e|es|ed|ing|ion|ions)?\b/.test(q) ||
      (/\b(?:transcri\w*|speech to text|audio to text|subtitles?|captions?|voice ?over|narrat\w*|synthesi[sz]\w*|text to speech|tts|read (?:\w+ ){0,3}aloud|speak)\b/.test(q) && FOREIGN_SPEECH_RE.test(q)),
  },
  {
    test: (q) =>
      /(?<!not |don t |without )\b(?:add|put|insert|mix in|overlay|generate|create|make) (?:(?!(?:and|then|to|on|with|remove|strip|keep|no|not|captions?|subtitles?)\b)\w+ ){0,3}(?:music|song|soundtrack|noise|hiss|pauses?|silence|filler words?)\b(?! (?:remov\w*|reduction|suppression)\b)/.test(q),
  },
  {
    test: (q) =>
      /\b(?:remove|erase|strip|delete|hide|disable|turn off|get rid of) (?:(?!(?:add|and(?! captions| subtitles| subs)|then|from|ums?|fillers?|words?|pauses?|silences?|noise|background|music)\b)\w+ ){0,3}(?:captions?|subtitles?|subs)\b/.test(q),
  },
  {
    test: (q) =>
      /\bblur(?:ring|red)?\b/.test(q) && !/\b(?:unblur|sharpen|upscal\w*|super resolution)\b/.test(q),
  },
  {
    test: (q) => {
      if (!/\b(?:videos?|mp4|mov|m4v|webm|mkv|footage|clips?)\b/.test(q)) return false;
      if (/\b(?:to|into|as|for) (?:[\w:]+ ){0,4}(?:vertical|portrait|upright|9:16|9 16|1080x1920|720x1280|shorts|reels|tiktok)\b/.test(q)) return false;
      return /\b(?:make|turn|convert|change|crop|resize|reframe|export|expand|stretch|outpaint\w*) (?:[\w:]+ ){0,8}(?:to|into|as) (?:[\w:]+ ){0,3}(?:square|horizontal|landscape|widescreen|16:9|16 9|1:1|1 1|4:5|4 5)\b/.test(q) ||
        /\b(?:make|turn) (?:(?:the|my|this|a|an) )?(?:videos?|clips?|mp4|mov|footage|it) (?:square|horizontal|landscape|widescreen|16:9|16 9|1:1|1 1|4:5|4 5)\b/.test(q);
    },
  },
  {
    test: (q) =>
      !/\b(?:videos?|mp4|mov|m4v|webm|mkv|footage|clips?|audio|wav|mp3|m4a|podcast|recording)\b/.test(q) &&
      /\b(?:captions?|subtitles?)\b/.test(q) &&
      /\b(?:photos?|pictures?|pics?|images?|selfies?|screenshots?|png|jpe?g|posts?|instagram|social)\b/.test(q),
  },
  {
    test: (q) =>
      /\b(?:fade (?:in|out)|loop)\b/.test(q) &&
      /\b(?:music|song|soundtrack|audio|track|video)\b/.test(q),
  },
  {
    test: (q) =>
      /\b(?:clone|cloning|mimic|replicate)\s+(?:\w+\s+){0,3}(?:voice|vocal)\b|\bvoice\s+clon(?:e|ing)\b/.test(q),
  },
  {
    test: (q) =>
      /\b(?:drums?|bass|guitar|piano|synth|percussion)\s+(?:stems?|tracks?)\b|\b(?:separate|split)\s+(?:\w+\s+){0,6}(?:into|to)\s+(?:\w+\s+){0,4}(?:drums?|bass|guitar|piano|stems)\b|\b(?:separate|split|isolate|extract)\s+(?:\w+\s+){0,3}(?:drums?|bass|guitar|piano|percussion)\b/.test(q),
  },
  {
    test: (q) =>
      !ENLARGE_IMAGE.test(q) && !/\b(?:upscal\w*|enlarge|cut ?out|remove background)\b/.test(q) &&
      /\b(?:generate|create|make|draw|paint|render|design)\s+(?:me\s+)?(?:(?:a|an|some)\s+)?(?:\w+\s+){0,4}(?:painting|illustration|artwork|drawing|sketch|watercolor|digital art|photo of|image of|picture of|logo|poster|banner|wallpaper)\b/.test(q),
  },
  {
    test: (q) =>
      /\b(?:layer|duck(?:ing)?|crossfade|sidechain)\s+(?:\w+\s+){0,4}(?:voice ?over|audio|sound|music|volume|track|soundscape)\b|\b(?:voice ?over|audio|narration)\s+(?:on top of|over|onto)\s+(?:\w+\s+){0,4}(?:music|soundscape|ambience|rain|track|audio)\b/.test(q),
  },
  {
    test: (q) =>
      /\b(?:overlay|stamp|superimpose)\b.*\b(?:watermark|logo)\b|\b(?:add|put|place|overlay)\s+(?:\w+\s+){0,4}(?:watermark|logo)\s+(?:on|onto|over|in|into)\b/.test(q),
  },
  {
    test: (q) =>
      /\b(?:pitch[\s-]?shift|semitones?|change (?:the )?pitch)\b/.test(q) ||
      /\bshift (?:\w+ ){0,6}(?:recording|voice|audio|track) (?:up|down|higher|lower|deeper)\b/.test(q),
  },
  {
    test: (q) =>
      /\b(?:compose|composing)\s+(?:\w+\s+){0,6}(?:piano|melody|song|jingle|beat|soundtrack|music)\b/.test(q) &&
      !/\b(?:remove|strip|from|out of)\b/.test(q),
  },
  {
    test: (q) =>
      (/\b(?:frame[\s-]?rate|\bfps\b|frames per second)\b/.test(q) &&
        /\b(?:videos?|mp4|mov|clips?|footage)\b/.test(q) &&
        !SUPPORTED_JOB_WORD.test(q)),
  },
  {
    test: (q) =>
      /\b(?:write|draft|summar(?:y|ize|ise)|plan)\s+(?:\w+\s+){0,6}(?:essay|email|reply|itinerary|formula|sql|query|trip)\b/.test(q) ||
      /\b(?:javascript bug|excel formula|sql query)\b/.test(q) ||
      /\bsummar(?:y|ize|ise)\s+(?:\w+\s+){0,4}(?:draft|document|txt|article)\b/.test(q),
  },
];

function bigramsOf(text) {
  const raw = tokenize(text);
  const out = [];
  for (let i = 0; i + 1 < raw.length; i++) {
    const a = raw[i], b = raw[i + 1];
    if (a === b || (isGenericToken(a) && isGenericToken(b))) continue;
    const ra = stem(a), rb = stem(b);
    if (ra.length >= 2 && rb.length >= 2) out.push(ra + "_" + rb);
  }
  return out;
}

const OTHER_BY_CLI = new Map(
  Object.entries(OTHER_NAMES).map(([id, names]) => [id === "voice" ? "speak" : id, names]),
);

// Everyday words for a job. They count only as the whole query, so one of them
// inside a longer request cannot pull in the wrong tool.
const EVERYDAY = {
  "edit-video": ["filler words", "silence", "silences", "remove silence", "cut silence", "cut video", "cut a video"],
  "identify-speakers": ["who is talking", "who's talking"],
  "reframe-video": ["reels", "make reels"],
};

const EXACT_ALIAS_TO_CLI = new Map(
  [...Object.entries(OTHER_NAMES), ...Object.entries(EVERYDAY)].flatMap(([id, names]) => {
    const cli = id === "voice" ? "speak" : id;
    return [id, ...names].map((name) => [fold(name), cli]);
  }),
);

function buildLocalIndex(tools) {
  const rootDf = new Map();
  const bigramDf = new Map();
  const exactWords = new Set();
  const specificWords = new Set();
  const specificRoots = new Set();
  const foldedTargets = [];
  const seenFolded = new Set();
  const addTarget = (name, tool) => {
    const key = fold(name);
    if (key.length >= 5 && !seenFolded.has(key)) {
      seenFolded.add(key);
      foldedTargets.push({ key, tool });
    }
  };
  const items = tools.map((tool, index) => {
    const wordsByInitial = new Map();
    const roots = new Set();
    const bigrams = new Set();
    const aliases = OTHER_BY_CLI.get(tool.cliName) ?? [];
    const extraTerms = EXTRA_TERMS_BY_CLI[tool.cliName] ?? "";
    const jobWords = new Set([tool.title, ...aliases].flatMap(tokenize).filter(word => !isGenericToken(word)));
    addTarget(tool.id, tool);
    addTarget(tool.cliName, tool);
    addTarget(tool.mcpName, tool);
    addTarget(tool.title, tool);
    for (const alias of aliases) addTarget(alias, tool);
    for (const [text, weight, forBg, canSpecify] of [
      [tool.id.replaceAll("-", " "), 6, true, true],
      [tool.cliName.replaceAll("-", " "), 6, true, true],
      [tool.title, 6, true, true],
      [tool.mcpName.replaceAll("_", " "), 5, false, true],
      [aliases.join(" "), 4, true, true],
      [extraTerms, 3.5, false, true],
      [tool.summary, 3, true, true],
      [tool.model, 1.5, false, true],
      [tool.inputSummary ?? tool.input, 0.8, false, false],
      [tool.outputSummary ?? tool.output, 0.8, false, false],
    ]) {
      for (const word of tokenize(text)) {
        const root = stem(word);
        exactWords.add(word);
        if (canSpecify) {
          roots.add(root);
          if (!isGenericToken(word) && word.length >= 5) {
            specificWords.add(word);
            specificRoots.add(root);
          }
        }
        if (!wordsByInitial.has(word[0])) wordsByInitial.set(word[0], []);
        wordsByInitial.get(word[0]).push({ word, root, weight, canSpecify });
      }
      if (forBg) for (const bg of bigramsOf(text)) bigrams.add(bg);
    }
    for (const root of roots) rootDf.set(root, (rootDf.get(root) ?? 0) + 1);
    for (const bg of bigrams) bigramDf.set(bg, (bigramDf.get(bg) ?? 0) + 1);
    const jobText = ` ${preprocess([tool.id.replaceAll("-", " "), tool.title, tool.summary].join(" "))} `;
    return { tool, index, wordsByInitial, bigrams, jobWords, domains: domainsOfTool(tool), jobText };
  });
  return {
    items,
    n: items.length,
    rootDf,
    bigramDf,
    exactWords,
    specificWords: [...new Set([...specificWords, ...PHRASE_TYPO_WORDS])],
    specificRoots,
    foldedTargets,
  };
}

const smoothIdf = (df, n) => Math.log(1 + (n - df + 0.5) / (df + 0.5));
const indexCache = new WeakMap();
function getLocalIndex(tools) {
  let idx = indexCache.get(tools);
  if (!idx || idx.n !== tools.length || (!Object.isFrozen(tools) && idx.items.some(({ tool }, i) => tools[i] !== tool))) {
    idx = buildLocalIndex(tools);
    indexCache.set(tools, idx);
  }
  return idx;
}

function correctToken(token, corpus) {
  if (token.length < 5 || isGenericToken(token) || NOT_TYPOS.has(token)) return token;
  if (corpus.exactWords.has(token) || corpus.specificRoots.has(stem(token))) return token;
  let best = null;
  for (const word of corpus.specificWords) {
    const sameStart = word[0] === token[0] || (token.length >= 6 && word[0] === token[1] && word[1] === token[0]);
    if (!sameStart || !withinOneEdit(token, word)) continue;
    if (best && best !== word) return token;
    best = word;
  }
  return best ?? token;
}

function findTypoTarget(exactFold, typed, corpus) {
  if (exactFold.length < 5 || typed.split(/\s+/).length > 3) return null;
  const rawWords = tokenize(typed);
  if (rawWords.length && rawWords.every((w) => isGenericToken(w) || NOT_TYPOS.has(w))) return null;
  let winner = null;
  let tie = false;
  for (const { key, tool } of corpus.foldedTargets) {
    if (!withinOneEdit(exactFold, key)) continue;
    if (!winner) winner = tool;
    else if (winner !== tool) tie = true;
  }
  return winner && !tie ? winner : null;
}

function browseResult(query, tools, explicitLimit) {
  if (explicitLimit !== undefined) {
    const cap = Math.max(0, explicitLimit);
    const matches = tools.slice(0, cap);
    return { query, total: tools.length, truncated: matches.length < tools.length, matches };
  }
  const truncated = tools.length > MAX_BROWSE_LOCAL;
  return {
    query,
    total: tools.length,
    truncated,
    matches: truncated ? tools.slice(0, MAX_DIRECT_LOCAL_TOOLS) : [...tools],
  };
}

function findToolIn(tools, query) {
  if (typeof query !== "string") return null;
  const raw = query.trim().toLowerCase();
  if (!raw) return null;
  const hyphenated = raw.replaceAll("_", "-");
  return (
    tools.find(
      (tool) =>
        tool.id === raw ||
        tool.cliName === raw ||
        tool.mcpName === raw ||
        tool.id === hyphenated ||
        tool.cliName === hyphenated,
    ) ?? null
  );
}

// Reuse the picker's distinction between text on the picture and a file
// alongside it. The local caption renderer also accepts existing timed text.
function captionGoal(phrase, first) {
  // A video with captions may be the input to an unrelated edit.
  if (first && first !== "add-captions" && first !== "transcribe" &&
      !/\b(?:burn\w*|embed\w*|overlay|bake\w*|show|display|put|subtitles? (?:on|over|onto|my|this|the)|add|style|read along)\b/.test(phrase)) return null;
  if (wantsCaptionedVideo(phrase)) return "add-captions";
  if (!wantsSubtitles(phrase)) return null;
  if (/\b(?:burn\w*|embed\w*|bake\w*|hard ?cod\w*|overlay)\b/.test(phrase) &&
      /\b(?:videos?|clips?|mp4|mov|webm|footage)\b/.test(phrase)) return "add-captions";
  if (/\b(?:closed captions?|(?:caption|subtitle) files?|separate (?:\w+ ){0,2}(?:captions?|subtitles?|files?)|timed text)\b/.test(phrase)) {
    return "transcribe";
  }
  return null;
}

// Only consult the shared vocabulary when the local index has no answer.
// Choose the job before checking scope. A missing winner cannot promote a
// runner-up that happens to accept the same file.
function vocabularyGoal(phrase, domains) {
  if (/\b(?:fillers?|ums?|uhs?)\b/.test(phrase) && !domains.has("video")) return null;
  if (wantsVerticalVideo(phrase)) return "reframe-video";
  if (cutsVideoSpeech(phrase)) return "edit-video";
  const { scores, evidence } = scoreTerms(phrase.trim());
  const ranked = [...scores].sort((a, b) => b[1] - a[1]);
  if (!ranked.length) return null;
  const [id, score] = ranked[0];
  if (!evidence.has(id) || score === ranked[1]?.[1] || score < 5) return null;
  // Terms such as "minutes" or "keyboard" can describe a recording
  // without asking to transcribe it or remove noise.
  if (id === "transcribe" && /\bminutes?\b/.test(phrase) && !/\b(?:text|transcri\w*|subtitles?|captions?)\b/.test(phrase)) return null;
  if (id === "clean-audio" && !/\b(?:remove|reduce|clean|clear\w*|noise|noisy|quiet\w*|less|suppress|eliminate|filter|improve|enhance|get rid of|hard to hear)\b/.test(phrase)) return null;
  if (id === "edit-video") return null; // Require cutsVideoSpeech above, not just "edit my video".
  if (["reframe-video", "add-captions", "find-moments"].includes(id) && !domains.has("video")) return null;
  if (["upscale", "cutout"].includes(id) && !domains.has("image")) return null;
  if (["transcribe", "clean-audio", "remove-music", "identify-speakers"].includes(id) &&
      !domains.has("audio") && !domains.has("video")) return null;
  return id === "voice" ? "speak" : id;
}

const MULTI_JOB = /\b(?:and|then|also|before|after)\b/;
const boundaryText = (query) => ` ${preprocess(query).replace(/[^a-z0-9:]+/g, " ").trim()} `;

// Scoped servers can copy catalog entries. A custom job can also reuse a
// command, so check the job description as well as its names.
function isBuiltinJob(tool) {
  return LOCAL_TOOLS.some(job => job.id === tool.id && job.cliName === tool.cliName &&
    job.mcpName === tool.mcpName && job.title === tool.title && job.summary === tool.summary);
}

/**
 * Rank local CLI/MCP tools for a plain-English task query.
 * Exact live ID/CLI/MCP names always win over aliases.
 */
export function searchLocalTools(query, tools = LOCAL_TOOLS, { limit } = {}) {
  if (tools.some(tool => tool.hidden)) tools = tools.filter(tool => !tool.hidden);
  const typed = typeof query === "string" ? query.trim() : "";
  if (!typed || !tools.length) return browseResult(typed, tools, limit);

  // Removing a tool changes word frequencies. For a single built-in job,
  // rank against the stable catalog first, then return only enabled entries.
  // A compound request can still have a useful step in the smaller catalog.
  if (tools.length < LOCAL_TOOLS.length && tools.every(isBuiltinJob) &&
      !MULTI_JOB.test(boundaryText(typed)) && tokenize(typed).length) {
    const ranked = rankLocalQuery(typed, LOCAL_TOOLS, LOCAL_TOOLS.length);
    const visible = ranked.matches.map(job => tools.find(tool => tool.id === job.id));
    const matches = visible[0] ? visible.filter(Boolean).slice(0, limit ?? MAX_SEARCH_LOCAL) : [];
    return { query: typed, total: tools.length, truncated: false, matches };
  }
  return rankLocalQuery(typed, tools, limit);
}

function rankLocalQuery(typed, tools, limit) {
  // Pass 1: exact live tool id, cliName, mcpName or title takes precedence over synonyms.
  const exactFold = fold(typed);
  const direct =
    tools.find((t) => fold(t.id) === exactFold || fold(t.cliName) === exactFold || fold(t.mcpName) === exactFold) ??
    tools.find((t) => fold(t.title) === exactFold || fold(t.title.replace("&", "and")) === exactFold);
  if (direct) return { query: typed, total: tools.length, truncated: false, matches: [direct] };

  // Non-Latin queries have no English terms to match; never fall back to browse.
  if (/\p{L}/u.test(typed) && !/[a-z0-9]/i.test(typed)) {
    return { query: typed, total: tools.length, truncated: false, matches: [] };
  }

  // Pass 2: exact alias lookup from OTHER_NAMES when no live tool owns that exact name.
  const exactAliasCli = EXACT_ALIAS_TO_CLI.get(exactFold) ?? (exactFold.length >= 4 ? EXACT_ALIAS_TO_CLI.get(exactFold.replace(/s$/, "")) : undefined);
  if (exactAliasCli) {
    const aliased = tools.find((t) => t.cliName === exactAliasCli);
    return { query: typed, total: tools.length, truncated: false, matches: aliased ? [aliased] : [] };
  }

  const corpus = getLocalIndex(tools);

  // Pass 2b: single-edit misspelling of a live tool name or known alias.
  const typoMatch = findTypoTarget(exactFold, typed, corpus);
  if (typoMatch) return { query: typed, total: tools.length, truncated: false, matches: [typoMatch] };

  // Pass 3: reject explicitly unsupported operations unless a live tool covers them.
  const boundaryPhrase = boundaryText(typed);
  for (const rule of LOCAL_BOUNDARIES) {
    if (!rule.test(boundaryPhrase)) continue;
    if (!corpus.items.some((item) => rule.test(item.jobText))) {
      return { query: typed, total: tools.length, truncated: false, matches: [] };
    }
  }

  // "Clip" normally signals video, unless the person specified audio.
  const original = preprocess(typed).replace(/\b(audio|voice|sound|podcast|wav|mp3|m4a) clips?\b/g, "$1 recording");
  const correctedQuery = original.replace(/[a-z]{5,}/g, (w) => correctToken(w, corpus));
  const expanded = expandQuery(correctedQuery);
  const rawTokens = tokenize(expanded).map((t) => correctToken(t, corpus));
  const tokens = [...new Set(rawTokens)].map((token) => ({ token, root: stem(token) }));
  if (!tokens.length) {
    return browseResult(typed, tools, limit);
  }

  const queryBigrams = [...new Set(bigramsOf(rawTokens.join(" ")))];
  // Phrase expansion can replace a filename/type; keep domains from the original query too.
  const qDomains = new Set([...domainsOfQuery(original), ...domainsOfQuery(` ${expanded} `)]);
  // A source can itself be another tool's result ("enlarge this cutout").
  // Prefer a title or alias word in the requested job over one in the source.
  // Apply this preference after the relevance floor so it cannot add matches.
  const [goal, source] = expanded.split(/\b(?:from|of|this|my|our|these)\b/, 2);
  const goalWords = source && !/\b(?:and|then|also)\b/.test(expanded) ? tokenize(goal) : [];
  const scored = corpus.items.map(({ tool, index, wordsByInitial, bigrams, domains, jobWords }) => {
    let score = 0;
    let specificHits = 0;
    for (const { token, root } of tokens) {
      const bucket = wordsByInitial.get(token[0]);
      if (!bucket) continue;
      for (const cand of bucket) {
        if (root === "speaker" && cand.root === "speak") continue;
        const exact = cand.word === token || (root.length >= 4 && cand.root === root);
        const morph = !exact && (
          (tokens.length === 1 && token.length >= 4 && !isGenericToken(token) && cand.word.startsWith(token)) ||
          (root.length >= 4 && !isGenericToken(token) && !isGenericToken(cand.word) && cand.word.startsWith(root) && cand.word.length <= root.length + 5) ||
          (cand.root.length >= 5 && !isGenericToken(token) && !isGenericToken(cand.word) && token.startsWith(cand.root) && token.length <= cand.root.length + 6)
        );
        if (exact || morph) {
          const idf = smoothIdf(corpus.rootDf.get(cand.root) ?? 1, corpus.n);
          const precision = exact ? 1.15 : 0.85;
          if (!cand.canSpecify || isGenericToken(token) || isGenericToken(cand.word)) {
            score += 0.35 * cand.weight * Math.min(idf, 1.2);
          } else {
            score += cand.weight * idf * precision;
            specificHits += 1;
          }
          break;
        }
      }
    }
    for (const bg of queryBigrams) {
      if (bigrams.has(bg)) {
        score += 6 * smoothIdf(corpus.bigramDf.get(bg) ?? 1, corpus.n);
        specificHits += 1;
      }
    }
    const domainMatch = qDomains.size === 0 || domains.size === 0 || [...qDomains].some((d) => domains.has(d));
    return { tool, index, score, specificHits, domainMatch, goalMatch: goalWords.some(word => jobWords.has(word)) };
  });

  const eligible = scored.filter((r) => r.specificHits > 0 && r.domainMatch);
  const top = Math.max(0, ...eligible.map((r) => r.score));
  const floor = Math.max(2, top * 0.25);
  const matches = eligible
    .filter((r) => r.score >= floor)
    .sort((a, b) => Number(b.goalMatch) - Number(a.goalMatch) || b.score - a.score || a.index - b.index)
    .map((r) => r.tool);

  // Leave multi-job lists and custom catalog winners in their original order.
  if (!MULTI_JOB.test(boundaryPhrase) && (!matches.length || isBuiltinJob(matches[0]))) {
    const goal = captionGoal(boundaryPhrase, matches[0]?.cliName) ??
      (matches.length ? null : vocabularyGoal(boundaryPhrase, domainsOfQuery(original)));
    if (goal && !boundaryRules.some(rule => rule.test(boundaryPhrase))) {
      const preferred = tools.find(tool => tool.cliName === goal && isBuiltinJob(tool));
      if (!preferred) return { query: typed, total: tools.length, truncated: false, matches: [] };
      const index = matches.indexOf(preferred);
      if (index >= 0) matches.splice(index, 1);
      matches.unshift(preferred);
    }
  }
  return { query: typed, total: tools.length, truncated: false, matches: matches.slice(0, limit ?? MAX_SEARCH_LOCAL) };
}

export const TWO_STAGE_LOCAL_INSTRUCTIONS = [
  "ToolDrawer runs locally with two-stage discovery. Call find_tool with a short task description to locate a local tool and its input schema, then call run_tool with tool_id and arguments (or call a known direct tool name). Use run_batch for multiple files.",
  "Use only supplied inputs and absolute paths. Relative paths start in the server launch folder. Models download once and files are never uploaded. Saves return a short receipt with path.",
  "Call run_tool directly for a known job. Do not write ffmpeg scripts. Not for PDFs, Office, translation, writing, summaries, GIFs, trim-to-time, compress, pitch-shift, frame rate or generating images or music.",
].join("\n");

const TWO_STAGE_LISTED = new Set(["find_tool", "run_tool", "run_batch"]);
const profiles = new WeakMap();
export const discoveryProfile = server => profiles.get(server);
const EMPTY_CATALOG = "No local tools are enabled in this catalog.";

const BATCH_OPTIONS = {
  voice: ["speak"],
  width: ["upscale"],
  keepPauses: ["edit_video"],
  solidBackground: ["cutout"],
  format: ["transcribe", "identify_speakers"],
};

/**
 * Enable compact two-stage discovery (find_tool + run_tool + run_batch) in tools/list
 * while keeping direct calls available for tools in the supplied catalog.
 */
export function enableTwoStageDiscovery(server, { tools = LOCAL_TOOLS, failedCall = toolError } = {}) {
  // Capture names and schemas before the host reuses its catalog. Entries
  // can include a run function, so only deep-copy the JSON metadata.
  if (tools !== LOCAL_TOOLS || tools.some(tool => tool.hidden)) {
    tools = Object.freeze(tools.filter(tool => !tool.hidden).map(tool => ({
      ...tool, jsonSchema: structuredClone(tool.jsonSchema),
    })));
  }
  const allowedNames = new Set(tools.map(tool => tool.mcpName));
  const allowedStep = name => tools.some(tool => tool.cliName === name || tool.mcpName === name);
  const restricted = LOCAL_TOOLS.some(tool => !allowedNames.has(tool.mcpName));
  const listedNames = tools.length ? TWO_STAGE_LISTED : new Set(["find_tool"]);
  const excludedOptions = Object.keys(BATCH_OPTIONS).filter(key => !BATCH_OPTIONS[key].some(name => allowedNames.has(name)));
  profiles.set(server, Object.freeze({ restricted }));
  // A host can enable discovery on a server originally built for direct calls.
  const initialize = server.server._requestHandlers.get("initialize");
  if (initialize) {
    server.server.setRequestHandler(InitializeRequestSchema, async (request, extra) => ({
      ...await initialize(request, extra),
      instructions: tools.length ? TWO_STAGE_LOCAL_INSTRUCTIONS : EMPTY_CATALOG,
    }));
  }
  const READ_ONLY_LOCAL = Object.freeze({
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  });
  const RUN_TOOL_ANNOTATIONS = Object.freeze({
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  });

  server.registerTool(
    "find_tool",
    {
      title: "Find Local Tool",
      description: !tools.length ? EMPTY_CATALOG :
        "Search enabled local ToolDrawer tools by task description and return matching tool IDs, summaries and JSON input schemas. " +
        "Use it to discover which local tool fits a file job before calling run_tool, not to execute a job itself. " +
        "To run a matched tool use run_tool. For many files in one sequence use run_batch. " +
        "Pass a short English query for schemas or omit query to browse short summaries. " +
        "Not for jobs this catalog cannot do, such as translation, PDFs, trim-to-time or generating images or music. " +
        "Runs locally with no network or downloads, changes no file, and returns matches with tool_id and optional inputSchema.",
      inputSchema: z.strictObject({
        query: z.string().trim().max(512).optional()
          .describe("Short English task description or tool ID. Omit to browse featured tools."),
        limit: z.number().int().min(1).max(15).optional()
          .describe("Maximum matches from 1 to 15. A search returns up to 8 by default."),
        includeSchema: z.boolean().optional()
          .describe("Include each inputSchema. Defaults to true for a query and false when browsing."),
      }),
      annotations: READ_ONLY_LOCAL,
    },
    async ({ query = "", limit, includeSchema = tokenize(query).length > 0 } = {}) => {
      const { matches, total, truncated } = searchLocalTools(query, tools, limit !== undefined ? { limit } : {});
      const results = matches.map((t) => ({
        tool_id: t.cliName,
        mcpName: t.mcpName,
        title: t.title,
        summary: t.summary,
        approxSize: t.approxSize,
        exampleCli: t.exampleCli,
        ...(includeSchema ? { inputSchema: t.jsonSchema.input } : {}),
      }));
      let note = total ? "No local tool matched this query. Omit query to browse or try a short English task description." : EMPTY_CATALOG;
      if (results.length) {
        const count = truncated ? `Showing ${results.length} of ${total} local tools.` : `Found ${results.length} of ${total} local tools.`;
        note = count + (includeSchema
          ? " Call run_tool with a tool_id and arguments. Pass {} as arguments for the browser link."
          : " Call find_tool with a tool_id as query for its inputSchema, then use run_tool.");
      }
      const structured = { query, total, matches: results, note };
      return { structuredContent: structured, content: [{ type: "text", text: JSON.stringify(structured) }] };
    },
  );

  // Capture the SDK's native CallToolRequestSchema handler so run_tool reuses the
  // exact same Zod validation, progress, receipts, and error paths as direct calls.
  const nativeCall = server.server._requestHandlers.get("tools/call");
  const nativeList = server.server._requestHandlers.get("tools/list");

  server.registerTool(
    "run_tool",
    {
      title: "Run Local Tool",
      description:
        "Execute one local ToolDrawer tool on this computer by tool_id with its arguments and save the output file. " +
        "Use it after find_tool for a single local job, not for multi-file batches (use run_batch) or searching (use find_tool). " +
        "Pass tool_id from find_tool and an arguments object matching its inputSchema; pass arguments: {} for a free browser link. " +
        "Models download once locally and files are never uploaded. Replacing an existing file requires overwrite=true. Returns a short receipt with path, bytes and sha256.",
      inputSchema: z.strictObject({
        tool_id: z.string().trim().min(1).max(80)
          .describe("Local tool ID or MCP name returned by find_tool."),
        arguments: z.record(z.string(), z.unknown()).optional()
          .describe("Arguments object matching the target tool's inputSchema from find_tool. Pass {} for its browser link."),
      }),
      annotations: RUN_TOOL_ANNOTATIONS,
    },
    async ({ tool_id, arguments: toolArgs = {} }, extra) => {
      try {
        const entry = findToolIn(tools, tool_id);
        if (!entry) {
          const page = websiteOnly(tool_id);
          if (page) throw inputError(`"${tool_id}" runs in the browser, not on this server.`, `Give the person this link: ${page}.`);
          const retired = retiredCommand(tool_id);
          const rawSuggestion = !retired && suggestCommand(tool_id, { toolsOnly: true });
          const suggestion = rawSuggestion && tools.some((t) => t.cliName === rawSuggestion) ? rawSuggestion : null;
          throw inputError(
            retired ?? `Unknown local tool "${tool_id}".`,
            suggestion ? `Call run_tool with tool_id "${suggestion}", or call find_tool.` : "Call find_tool to search available local tools.",
          );
        }
        return await nativeCall(
          { method: "tools/call", params: { name: entry.mcpName, arguments: toolArgs } },
          extra,
        );
      } catch (err) {
        return failedCall(err);
      }
    },
  );

  // A compact list hides direct names for brevity. The supplied catalog also
  // limits what may run, including steps inside a batch.
  server.server.setRequestHandler(ListToolsRequestSchema, async (request, extra) => {
    const result = await nativeList(request, extra);
    const listed = result.tools.filter(tool => listedNames.has(tool.name));
    if (tools !== LOCAL_TOOLS) {
      const batch = listed.find(tool => tool.name === "run_batch");
      if (batch?.inputSchema?.properties?.steps?.items?.enum) {
        const scoped = structuredClone(batch);
        const properties = scoped.inputSchema.properties;
        const { steps } = properties;
        steps.items.enum = steps.items.enum.filter(allowedStep);
        steps.description = "Run these available steps in order on each file.";
        scoped.description = "Run enabled steps on local files or folders. Save results in outputDir. Reuse it to resume. Returns counts and manifestPath. Read the linked resource for saved paths.";
        for (const key of excludedOptions) delete properties[key];
        if (properties.format) properties.format.description = "Transcript or speaker timeline format for the final step.";
        const index = listed.indexOf(batch);
        if (steps.items.enum.length) listed[index] = scoped;
        else listed.splice(index, 1);
      }
    }
    return { ...result, tools: listed };
  });

  server.server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args } = request.params;
    if ((!listedNames.has(name) && !allowedNames.has(name)) ||
        (name === "run_batch" && tools !== LOCAL_TOOLS && (
          (Array.isArray(args?.steps) && !args.steps.every(allowedStep)) ||
          excludedOptions.some(key => Object.hasOwn(args ?? {}, key))))) {
      const err = inputError("Unknown local tool or batch step.", "Call find_tool to search available local tools.");
      return failedCall(err);
    }
    return nativeCall(request, extra);
  });
}
