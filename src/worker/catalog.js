import { captionsOrFile, cutsVideoSpeech, otherVideoJob, plainCaptions, wantsCaptionedVideo, wantsVerticalVideo } from "../tools/video-intent.js";
import { matchingBoundaries, normalizeBoundaryText } from "../tools/search-boundary.js";
import { tagline } from "../tagline.js";
import { DOWNLOAD_SIZE, DRAWERS, FORMER_NAMES } from "../tools/drawers.js";
import { withinOneEdit } from "../tools/one-edit.js";
import { OTHER_NAMES, fold } from "../tools/tool-names.js";
export { cutsVideoSpeech, wantsCaptionedVideo, wantsVerticalVideo };
// ToolDrawer brand and tool catalog.
// One source of truth for the landing page and the MCP find_tool showcase.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

export const BRAND = Object.freeze({
  name: "ToolDrawer",
  slogan: tagline,
});

const SEARCH_ALIASES = {
  voice: ["sentence", "script", "narration", "voice over", "speech synthesis"],
  transcribe: ["transcription", "timestamps", "mp4", "webm", "mov", "ogg", "flac"],
  "clean-audio": ["hum", "buzz", "fan", "rumble", "cleanup", "chatter", "traffic", "wind", "clicks", "rain"],
  "edit-video": ["mp4", "webm", "mov", "footage", "ums", "retakes"],
  "reframe-video": ["mp4", "webm", "mov", "footage", "tiktok", "shorts", "reels"],
  "find-moments": ["mp4", "webm", "mov", "footage", "vod", "stream", "highlights", "scene", "timestamps", "clips"],
  "identify-speakers": ["diarize", "diarization", "speakers", "speaker", "turns", "interview", "meeting", "podcast", "overlap"],
  "remove-music": ["music", "soundtrack", "song", "vocals", "vocal", "instrumental", "karaoke", "dialogue", "score", "bgm"],
  cutout: ["foreground", "silhouette", "backdrop", "sticker", "headshot", "jpg", "jpeg", "webp"],
  upscale: ["enlarge", "sharpen", "super resolution", "3x", "high resolution", "low res"],
};

function tool(def) {
  return Object.freeze({
    ...def,
    aliases: Object.freeze([...(def.aliases ?? [])]),
    tags: Object.freeze([...def.tags, ...(SEARCH_ALIASES[def.id] ?? [])]),
  });
}

export const TOOLS_CATALOG = Object.freeze([
  tool({
    id: "voice",
    mcpToolName: "read_aloud",
    name: "Text to Speech",
    art: "voice",
    fullName: "Text to Speech",
    category: "Audio",
    status: "live",
    path: "/voice",
    model: "Kokoro-82M",
    size: DOWNLOAD_SIZE.voice,
    tagline: "Choose a voice and save a WAV.",
    description:
      "Kokoro-82M reads drafts, emails, and articles aloud in natural voices, right on your device. Handy for catching clunky sentences before you hit send.",
    tags: ["text to speech", "tts", "speech", "read", "aloud", "audio", "voice", "kokoro", "narrate", "wav", "voiceover", "speak", "reader"],
    examplePrompt: "Read my last draft aloud in a warm voice",
  }),
  tool({
    id: "transcribe",
    mcpToolName: "transcribe_audio",
    name: "Speech to Text",
    art: "transcribe",
    fullName: "Speech to Text",
    aliases: FORMER_NAMES.transcribe,
    category: "Audio",
    status: "live",
    path: "/transcribe",
    model: "Moonshine-Tiny",
    size: DOWNLOAD_SIZE.transcribe,
    tagline: "Turn a recording into text.",
    description:
      "Transcribe English audio, video or microphone recordings on your device with Moonshine-Tiny.",
    tags: ["speech to text", "stt", "speech", "audio", "transcribe", "transcript", "voice", "memo", "mic", "mp3", "m4a", "wav", "moonshine", "dictation", "meeting", "recording", "microphone"],
    examplePrompt: "Open ToolDrawer so I can transcribe this voice memo privately",
  }),
  ...DRAWERS.map(tool),
]);

// Little filler words that should never decide a match.
const STOPWORDS = new Set([
  "a", "an", "and", "any", "are", "can", "do", "does", "for", "from", "get", "have", "help",
  "i", "in", "is", "it", "me", "my", "of", "on", "or", "please", "so", "some", "something",
  "that", "the", "this", "to", "tool", "tools", "tooldrawer", "with", "you", "your", "want",
  "list", "all", "available", "ready", "show", "now", "today",
  "need", "there", "what", "which", "who", "how", "into", "out", "up", "be", "has", "got",
]);

function normalize(value) {
  return String(value ?? "").toLowerCase().trim();
}

// Everyday phrases people type, mapped to the words the catalog uses.
const PHRASES = [
  // Treat a filename like "interview.webm" as two searchable words.
  [/\.(mp3|m4a|wav|mp4|webm|mov|ogg|flac|jpe?g|png|webp)\b/g, " $1"],
  [/\b(?:mp3|m4a|wav|mp4|webm|mov|ogg|flac)[\s-]+(?:in)?to[\s-]+(?:text|txt)\b/g, " stt "],
  [/\btext[\s-]*(?:in)?to[\s-]*(?:speech|audio|wav)\b/g, " tts "],
  [/\b(?:speech|audio|video)[\s-]*(?:in)?to[\s-]*(?:text|notes?)\b/g, " stt "],
  [/\bout[\s-]*loud\b/g, " aloud "],
  // "Read it back to me" asks for speech. Keep "back" from brushing "background".
  [/\bread\b([^.?!]{0,60}?)\bback\s+to\s+me\b/g, " read$1 aloud "],
  [/\bvoice[\s-]*notes?\b/g, " memo "],
  [/\bbackground[\s-]+(?:noise|chatter|hiss)\b/g, " denoise "],
  [/\bno[\s-]*background\b/g, " cutout "],
  [/\bpower lines?\b/g, " wire "],
  [/\b(?:date[- ]?)?timestamps? (?:numbers? )?(?:in|on|from|off)\b/g, " date stamp $& "],
  [/\btranscod(?:e|ing|es|ed)\b/g, " convert "],
  // "$150/night" is a price, not a nighttime photo.
  [/\$?\d[\d,.]*\s*(?:\/|per|a|an)\s*(?:nights?|days?|weeks?|months?|hours?)\b/g, " "],
];

function expandPhrases(text) {
  let out = ` ${normalize(text)} `;
  for (const [pattern, replacement] of PHRASES) out = out.replace(pattern, replacement);
  return out.trim();
}

function tokenize(query) {
  return normalize(query)
    .split(/[^a-z0-9+.#]+/)
    .map((t) => t.replace(/^[.#]+|[.#]+$/g, ""))
    .filter((t) => t && !STOPWORDS.has(t));
}

// Rough stem so "transcribing", "transcribes", and "transcribe" all meet in the middle.
function stem(word) {
  if (word.length <= 4) return word;
  return word.replace(/(ing|ers|er|ed|es|s|e|ion|ions)$/, "");
}

// Requested outputs carry more information than incidental input words.
// For example "fan noise in a voice memo" has both Text to Speech and Transcribe tags.
const outcomes = {
  upscale: /\b(?:sharpen(?! (?:the |my |this |his |her |their )?(?:voice|audio|speech|sound|dialogue))|unblur|pixelated|bigger|blow (?:\w+ ){0,3}up|double (?:the )?size|resolution|quality of (?:\w+ ){0,3}(?:photo|image|picture|jpe?g|png)|(?:photo|image|picture) enhanc\w*|enhance (?:\w+ ){0,2}(?:photo|image|picture)|print|dpi|hd|4k|\d ?x|triple|low res(?:olution)?)\b/,
  voice: /\b(?:voice ?over|audiobook|narrat(?:e|es|ion|or)|greeting|recording that says|spoken (?:audio|line|recording|clip)|(?:file|recording|wav) of (?:\w+ ){0,2}(?:saying|reading)|read (?:\w+ ){0,3}aloud|(?:phone|iphone|ipad|laptop|computer) (?:to )?read|by ear|speak (?!into|my)|^say|hear (?:\w+ ){0,3}(?:sentence|paragraph|draft)|spoken version|reading (?:a|my|the|this)|(?:american|british) accent|listen to (?:\w+ ){0,3}pasted)\b/,
  transcribe: /\b(?:stt|transcri\w*|dictat\w*|voicemail|subtitles?|captions?|srt|vtt|deaf|into writing|written (?:copy|version)|speech recognition|write (?:out|down)|type up)\b/,
  "clean-audio": /\b(?:denoise|noise|noisy|hiss\w*|buzz\w*|static\w*|hum(?:ming)?|rumble|chatter|barking|echo\w*|(?:traffic|fan|wind|air conditioner)(?! noise)|keyboard clicks|muffle\w*|fuzzy(?! (?:photo|image|picture))|clear(?:er|ly)|clean up|sharpen (?:the |my |this |his |her |their )?(?:voice|audio|speech|sound|dialogue))\b/,
  "edit-video": /\b(?:(?:videos?|footage) edit\w*|edit (?:\w+ ){0,3}(?:videos?|footage|vlogs?|mp4|mov)|(?:text|transcript) based (?:video )?edit\w*|(?:remove|cut|delete) filler words?|filler word remov\w*|jump cuts?)\b/,
  "find-moments": /\b(?:(?:find|search|locate|jump to|scan|pull|spot) (?:\w+ ){0,5}(?:moments?|scenes?|highlights|highlight (?:clips?|moments?|reels?)|timestamps?|shots?)|(?:best|top|viral|standout|key) (?:\w+ ){0,2}(?:moments?|highlights|clips?)|visual search|reference (?:photo|image) (?:\w+ ){0,3}video|look(?:s|ing)? like this (?:photo|image|picture))\b/,
  "identify-speakers": /(?<!\b(?:without|no|not) (?:\w+ ){0,2})\b(?:diari[sz]\w*|who (?:spoke|speaks|said what|is talking|is speaking)|speaker (?:labels?|names?|turns?|identification|breakdown|timeline|separation)|(?:identify|label|separate|detect|tell apart) (?:\w+ ){0,3}speakers?)\b/,
  "remove-music": /\b(?:(?:remove|strip|cut|get rid of|take out|drop|clear|delete|separate|split) (?:\w+ ){0,4}(?:background )?(?:music|soundtrack|song|score|bgm|beat|instrumental|backing track)|(?:isolate|extract|keep) (?:\w+ ){0,3}(?:voice|vocals?|dialogue|talking|speech) (?:\w+ ){0,3}(?:from|without|over) (?:\w+ ){0,3}(?:music|soundtrack|song|score)|vocal(?:s)? (?:isolation|separation|extractor)|without (?:the )?(?:background )?(?:music|soundtrack))\b/,
  cutout: /\b(?:transparent|see through|erase (?:the )?(?:background|scene)|isolate(?! (?:the )?(?:speaker|voice|audio))|cutout|cut out|clip out|backdrop|(?:everything|room|trees|area) (?:\w+ ){0,2}(?:behind|around)|just the \w+ (?:from|in)|white (?:box|background)|plain white|bg|remove (?:the )?background(?! noise| music))\b/,
};

// Written notes the person wants to hear. "Voice notes" are already audio, and
// "audio into notes" or "take notes" point the other way.
const NOTES = String.raw`(?<!\bvoice[\s-]*)notes?\b`;
const notesToSpeech = new RegExp([
  String.raw`\b${NOTES} (?:that )?(?:i|we) can (?:listen to|hear|play)\b`,
  String.raw`\b${NOTES}[\s-]+(?:(?:in)?to|as)[\s-]+(?:an? |some )?(?:\w+ )?(?:audio|speech|sound|spoken|voice|mp3|wav|podcast)\b`,
  String.raw`\bnotes?[\s-]+(?:(?:in)?to|as)[\s-]+something (?:i|we) can (?:listen to|hear)\b`,
  String.raw`\b(?:audio|spoken|listenable) (?:version|recording|file|copy|track) of (?:\w+ ){0,3}${NOTES}`,
  String.raw`\b(?:audio|speech|sound|mp3|wav) (?:out of|of|from) (?:\w+ ){0,3}${NOTES}`,
  String.raw`\b(?:listen to|hear) (?:(?:my|our|the|these|those|this|all|your) )?(?:\w+ )?${NOTES}`,
].join("|"));

// A topic or quote is searchable in timed speech, even when the source is a video.
// Find Video Moments searches pictures, not the words people say.
const spokenLookup = phrase => /\b(?:moments?|parts?|timestamps?|points?|where|when|times?) (?:\w+ ){0,5}(?:said|(?:he|she|they|we|i|you|speaker|host|guest|presenter) says?|mention(?:s|ed)?|discuss(?:es|ed)?|talk(?:s|ed)? about|spoke about)\b/.test(normalizeBoundaryText(phrase));

export function transcriptionFirst(phrase) {
  return /\btranscribe\b(?: \w+){0,8} (?:and|then|with) (?:\w+ ){0,4}(?:label|labels|tag|identify|diari[sz]e)\b/.test(phrase)
    && !/\b(?:not|never|don t|without) (?:\w+ ){0,2}transcribe\b/.test(phrase);
}

const speakerChange = /\b(?:speaker (?:changes?|switches|handoffs?)|(?:different|new|another|each) (?:person|speaker|voice) (?:starts?|begins?) (?:speaking|talking))\b/;
export const speechSearch = phrase => spokenLookup(phrase) || speakerChange.test(phrase);

// “Take the music off” separates an existing mix, even when it mentions narration.
const takeMusicOut = /\b(?:take (?:\w+ ){0,3}(?:music|song|soundtrack|instrumental|(?:backing|guitar|piano) track)(?: bed)? (?:out|off|away)|(?:remove|strip|delete) (?:\w+ ){0,3}(?:guitar|piano) track)\b/;

function outcomeScore(id, phrase) {
  if (id === "find-moments" && speechSearch(phrase)) return 0;
  if (id === "transcribe" && spokenLookup(phrase)) return 42;
  if (id === "reframe-video") return wantsVerticalVideo(phrase) ? 48 : 0;
  if (id === "remove-music" && (outcomes["remove-music"].test(phrase) || takeMusicOut.test(phrase))) return 46;
  if (id === "identify-speakers" && (outcomes["identify-speakers"].test(phrase) || speakerChange.test(phrase)) && !/\b(?:without|no|don t need) (?:\w+ ){0,3}(?:speaker|diari\w*)/.test(phrase)) return 46;
  if (id === "find-moments" && outcomes["find-moments"].test(phrase) && !/\b(?:ums?|fillers?|pauses?|captions?|subtitles?|vertical|9 16)\b/.test(phrase)) return 44;
  if (id === "voice" && notesToSpeech.test(phrase)) return 24;
  if (id === "upscale" && /\b(?:enlarge|upscal\w*|larger|super resolution)\b/.test(phrase)) return 26;
  if (id === "transcribe" && /\b(?:spoken words|speech|dialogue)\b/.test(phrase) &&
      /\b(?:video|mp4|webm|mov)\b/.test(phrase) && /\b(?:extract|copy|get|transcribe)\b/.test(phrase)) return 42;
  if (id === "transcribe" && /\b(?:get|copy|extract|pull) (?:\w+ ){0,2}(?:words|text) (?:\w+ ){1,3}(?:videos?|mp4|webm|mov|footage)\b/.test(phrase)) return 42;
  if (id === "add-captions" && wantsCaptionedVideo(phrase)) return 52;
  if (id === "edit-video") {
    if (cutsVideoSpeech(phrase) || /\b(?:videos?|clips?|mp4|mov|footage)\b/.test(phrase) && /\bwithout (?:the |any )?(?:u[mh]s?|fillers?|hesitations?)\b/.test(phrase)) return 44;
    if (otherVideoJob.test(phrase)) return 0;
  }
  if (id === "clean-audio" && /\b(?:shorten|shrink|trim|reduce|remove|cut|tighten) (?:\w+ ){0,3}(?:pauses?|silences?|gaps?|dead air)\b/.test(phrase)) return 30;
  if (id === "transcribe" && /\b(?:check|verify|confirm|compare) (?:\w+ ){0,3}(?:quotes?|quotations?)\b/.test(phrase) &&
      /\b(?:transcripts?|transcription|audio|recordings?|interviews?|meetings?|video|voice memo)\b/.test(phrase)) return 22;
  if (id === "transcribe" && /\b(?:audio|speech|recording|mp3|wav|m4a)\b/.test(phrase) &&
      /\b(?:extract|copy|get) (?:\w+ ){0,2}(?:text|words)\b/.test(phrase)) return 22;
  if (id === "clean-audio" && /\b(?:reduce|turn down|cut down|soften|suppress|tone down)\b/.test(phrase) &&
      /\b(?:audio|sounds?|interview|podcast|background|recording|voice|speech)\b/.test(phrase)) return 18;
  if (id === "transcribe" && /\b(?:what (?:\w+ ){0,4}say|write down|word for word)\b/.test(phrase) &&
      /\b(?:audio|recording|video|voice|speaker)\b/.test(phrase)) return 20;
  if (outcomes[id]?.test(phrase)) return 14;
  if (id === "transcribe" && /\b(?:audio|speech|voice|recording|wav|mp3|mp4|m4a)\b/.test(phrase) && /\b(?:type out|(?:to|into) (?:plain )?text)\b/.test(phrase)) return 12;
  return 0;
}

// Broad input/output containers and common modifiers that name a file type or
// context rather than a specific tool's job. They help align modalities without
// letting a shared word ("photo", "screenshot", "email", "short", "old") pass
// as job evidence on its own.
const GENERIC_WORDS = new Set((
  "audio sound voice speech spoken recording recordings video videos clip clips footage movie film " +
  "photo photos image images picture pictures pic pics screenshot screenshots " +
  "file files document documents doc docs pdf pdfs text txt email emails page pages " +
  "mp3 mp4 wav m4a mov webm ogg flac png jpg jpeg webp podcast interview meeting memo " +
  "song songs track tracks demo sample old short long small large big quick phone web online " +
  "computer save export local locally device free copy new make create turn use run open " +
  "result input output order list lists raw plain written clear simple better good best " +
  "private privately offline automatic automatically fix clean number numbers paragraph paragraphs " +
  "format formats date dates word words line lines size time times type types data info content"
).split(" "));

const QUERY_DOMAIN_RE = [
  ["audio", /\b(?:audio|wav|mp3|m4a|ogg|flac|aac|podcast|voice ?memos?|voice ?notes?|voicemail|recordings?|mic|microphone|songs?|tracks?|vocals?|dialogue|narration|speech)\b/],
  ["video", /\b(?:videos?|mp4|mov|webm|mkv|m4v|footage|vlogs?|reels?|tiktoks?|shorts|films?|movies?|clips?|recordings?|webcam|frames?|handheld)\b/],
  ["image", /\b(?:photos?|pictures?|pics?|images?|jpe?g|png|webp|heic|avif|tiff?|svg|selfies?|headshots?|portraits?|screenshots?|thumbnails?|icons?|logos?|stickers?|scans?|scanned|receipts?)\b/],
  ["pdf", /\b(?:pdfs?)\b/],
  ["text", /\b(?:text|txt|markdown|md|json|csv|yaml|xml|html|srt|vtt|subtitles?|transcripts?|scripts?|drafts?|essays?|articles?|emails?|paragraphs?|sentences?|notes?|prose|words|logs?)\b/],
];

// Words after "without" / "not" that describe removal targets or privacy constraints,
// rather than an excluded sibling capability ("without clipping", "not subtitles").
const SAFE_NEGATED_WORDS = new Set((
  "music soundtrack song score background noise chatter hiss hum buzz static " +
  "fillers filler ums uhs pauses silence gaps upload uploading cloud internet server account " +
  "losing quality compression watermark green screen"
).split(" "));

function negatedTokens(expanded) {
  const neg = new Set();
  const re = /\b(?:without|not|rather than|instead of)\s+(?:the\s+|any\s+|a\s+|an\s+|their\s+|its\s+)?([a-z0-9]+)(?:\s+([a-z0-9]+))?/g;
  let m;
  while ((m = re.exec(expanded))) {
    for (const w of [m[1], m[2]]) {
      if (!w || STOPWORDS.has(w) || GENERIC_WORDS.has(w) || SAFE_NEGATED_WORDS.has(w)) continue;
      neg.add(w);
      neg.add(stem(w));
    }
  }
  return neg;
}

function domainsOfEntry(entry) {
  const domains = new Set();
  const cat = normalize(entry.category);
  const acc = normalize(entry.accept || "");
  if (cat === "audio" || acc.includes("audio/")) domains.add("audio");
  if (cat === "video" || acc.includes("video/")) domains.add("video");
  if (cat === "images" || cat === "image" || acc.includes("image/")) domains.add("image");
  if (cat === "pdf" || acc.includes("pdf")) domains.add("pdf");
  if (cat === "text" || acc.includes("text/") || entry.id === "voice") domains.add("text");
  return domains;
}

function domainsOfQuery(phrase) {
  const domains = new Set();
  for (const [name, re] of QUERY_DOMAIN_RE) {
    if (re.test(phrase)) domains.add(name);
  }
  return domains;
}

function extractBigramsFromTokens(raw, neg = null) {
  const out = [];
  for (let i = 0; i + 1 < raw.length; i++) {
    const a = raw[i], b = raw[i + 1];
    if (a === b || (GENERIC_WORDS.has(a) && GENERIC_WORDS.has(b))) continue;
    const ra = stem(a), rb = stem(b);
    if (neg && (neg.has(a) || neg.has(ra) || neg.has(b) || neg.has(rb))) continue;
    if (ra.length >= 2 && rb.length >= 2) out.push(ra + "_" + rb);
  }
  return out;
}

// The catalog is frozen. Build its index only on the first keyword search.
const live = TOOLS_CATALOG.filter((entry) => entry.status === "live");
let searchIndex;
const ruleCoverageCache = new WeakMap();

function buildSearchIndex(items) {
  const n = items.length;
  const rootDf = new Map();
  const bigramDf = new Map();
  const exactWords = new Set();
  for (const item of items) {
    for (const root of item.roots) rootDf.set(root, (rootDf.get(root) ?? 0) + 1);
    for (const bg of item.bigrams) bigramDf.set(bg, (bigramDf.get(bg) ?? 0) + 1);
    for (const w of item.exactWords) exactWords.add(w);
  }
  const rootIdf = new Map();
  for (const [root, df] of rootDf) rootIdf.set(root, smoothIdf(df, n));
  const bigramIdf = new Map();
  for (const [bg, df] of bigramDf) bigramIdf.set(bg, smoothIdf(df, n));
  const maxIdf = smoothIdf(1, n);
  return { items, n, maxIdf, rootIdf, bigramIdf, exactWords };
}

function getSearchIndex() {
  return (searchIndex ??= buildSearchIndex(live.map(indexTool)));
}

function smoothIdf(df, n) {
  return Math.log(1 + (n - df + 0.5) / (df + 0.5));
}

function indexTool(entry, index) {
  const texts = [];
  const wordsByInitial = new Map();
  const roots = new Set();
  const bigrams = new Set();
  const exactWords = new Set();
  const idWords = String(entry.id || "").replaceAll("-", " ");
  const mcpWords = String(entry.mcpToolName || "").replaceAll("_", " ");
  // Every match shares its first character. Keep each bucket in descending
  // weight order so the first matching word gives the best score.
  for (const [text, weight, forBigrams] of [
    [idWords, 6, true],
    [entry.name, 6, true],
    [entry.fullName, 5, false],
    [mcpWords, 5, false],
    [entry.tags.join(" "), 4, true],
    [entry.tagline, 3, true],
    [entry.category, 2, false],
    [entry.model, 2, false],
    [entry.description, 1, false],
  ]) {
    texts.push(normalize(text));
    const toks = tokenize(text);
    for (const word of toks) {
      const root = stem(word);
      if (weight >= 2) {
        roots.add(root);
        if (word.length >= 5) exactWords.add(word);
      }
      if (!wordsByInitial.has(word[0])) wordsByInitial.set(word[0], []);
      wordsByInitial.get(word[0]).push({ word, root, weight });
    }
    if (forBigrams) {
      for (const bg of extractBigramsFromTokens(toks)) bigrams.add(bg);
    }
  }
  const jobTexts = [
    `${idWords} ${entry.name || ""} ${entry.tagline || ""}`,
    entry.examplePrompt || "",
    entry.description || "",
  ].map(normalizeBoundaryText).filter((s) => s.length >= 4);
  return {
    entry, index, texts, wordsByInitial, roots, bigrams, exactWords,
    domains: domainsOfEntry(entry), jobTexts,
  };
}

// Everyday words one edit from a catalog word ("chapter", "chatter") that are not typos.
const notTypos = new Set(["audit", "chapter", "charter", "clatter", "clear", "recover", "remote", "render", "revolution", "shall", "smell", "sneak", "spoken", "stall", "steak"]);
// The catalog word one edit from a word no tool uses, or the word itself.
let catalogWords;
function nearestWord(word) {
  if (word.length < 5 || notTypos.has(word)) return word;
  catalogWords ??= [...new Set([...TOOLS_CATALOG.flatMap(t => tokenize([t.name, ...t.tags].join(" "))), "subtitles", "captions", "bigger"])].filter(w => w.length >= 5);
  if (catalogWords.some(w => w.startsWith(stem(word)))) return word;
  return catalogWords.find(w => w[0] === word[0] && withinOneEdit(word, w)) ?? word;
}

function scoreTool(item, tokens, phrase, queryBigrams, qDomains, corpus, neg, wantIdf) {
  const { entry, index, texts, wordsByInitial, bigrams, domains } = item;
  const outcome = outcomeScore(entry.id, phrase);
  let score = outcome;
  let hits = 0;
  let firstHit = Infinity;
  let idfScore = 0;
  let specificIdfScore = 0;
  let specificHits = 0;
  let idNameHits = 0;
  let maxSpecificIdf = 0;
  let bestFieldWeight = 0;
  let bigramHits = 0;
  const singleToken = tokens.length === 1;

  for (const [position, { token, root }] of tokens.entries()) {
    if (neg && (neg.has(token) || neg.has(root))) continue;
    const words = wordsByInitial.get(token[0]);
    if (!words) continue;
    for (const candidate of words) {
      const { word } = candidate;
      const exactMatch = word === token || (root.length >= 4 && candidate.root === root);
      const morphMatch =
        (singleToken && token.length >= 3 && word.startsWith(token)) ||
        (root.length >= 4 && word.startsWith(root) && word.length <= root.length + 5) ||
        (candidate.root.length >= 5 && token.startsWith(candidate.root) && token.length <= candidate.root.length + 8) ||
        (word.length >= 5 && token.startsWith(word) && token.length <= word.length + 7);
      if (exactMatch || morphMatch) {
        if (!hits) firstHit = position;
        hits += 1;
        score += candidate.weight;
        if (wantIdf) {
          const idf = corpus.rootIdf.get(candidate.root) ?? corpus.maxIdf;
          const precision = exactMatch ? 1.15 : 0.85;
          if (GENERIC_WORDS.has(token) || GENERIC_WORDS.has(word)) {
            idfScore += 0.35 * candidate.weight * Math.min(idf, 1.2);
          } else {
            const contrib = candidate.weight * idf * precision;
            idfScore += contrib;
            specificIdfScore += contrib;
            specificHits += 1;
            if (candidate.weight >= 6) idNameHits += 1;
            if (idf > maxSpecificIdf) maxSpecificIdf = idf;
            if (candidate.weight > bestFieldWeight) bestFieldWeight = candidate.weight;
          }
        }
        break;
      }
    }
  }
  let domainMatch = true;
  if (wantIdf) {
    for (const bg of queryBigrams) {
      if (!bigrams.has(bg)) continue;
      const bgIdf = corpus.bigramIdf.get(bg) ?? corpus.maxIdf;
      const contrib = 6 * bgIdf;
      idfScore += contrib;
      specificIdfScore += contrib;
      bigramHits += 1;
    }
    domainMatch = qDomains.size === 0 || domains.size === 0 || [...qDomains].some((d) => domains.has(d));
    if (!domainMatch) {
      idfScore *= 0.55;
      specificIdfScore *= 0.55;
    }
  }
  if (phrase && phrase.length >= 3) {
    // Match at a word boundary so "read" does not promote "spreadsheet".
    if (texts.some((text) => text.startsWith(phrase) || text.includes(" " + phrase))) score += 4;
  }
  // Reward tools that match more of the request.
  if (tokens.length > 1 && hits === tokens.length) score += 3;
  const baseNoOutcome = score - outcome;
  const outcomeGated = entry.id === "edit-video" || entry.id === "add-captions" || entry.id === "reframe-video" ||
    entry.id === "find-moments" || entry.id === "identify-speakers" || entry.id === "remove-music";
  if (outcomeGated && !outcome) score = Math.min(score, 3);
  return {
    entry, index, score, baseNoOutcome, outcome, outcomeGated, firstHit,
    idfScore, specificIdfScore, specificHits, idNameHits, bigramHits, maxSpecificIdf, bestFieldWeight, domainMatch,
  };
}

function idsCoveringRule(rule, corpus) {
  let covered = ruleCoverageCache.get(rule);
  if (!covered) {
    covered = new Set();
    for (const item of corpus.items) {
      if (item.jobTexts.some((text) => rule.test(text))) covered.add(item.entry.id);
    }
    ruleCoverageCache.set(rule, covered);
  }
  return covered;
}

// Keep only the glue words a job pattern actually uses. Conjunctions like
// "or" and "and" would sit between format names and break `avi to mov`.
const PROJECTION_CONNECTIVE = new Set(["a", "an", "the", "from", "to", "into", "as", "in", "of", "on", "out", "my", "this", "it", "by"]);

// Isolated listing copy can mention a job class this request never asked for
// ("API" in a JSON example covering every `code` query). Project using the
// job fields (name, tags, tagline), not examples or long descriptions.
function queryProjectsOntoRule(item, rawTokens, rule) {
  const known = [];
  for (const token of rawTokens) {
    const root = stem(token);
    if (PROJECTION_CONNECTIVE.has(token) || item.roots.has(root)) known.push(token);
  }
  return known.length > 0 && rule.test(` ${known.join(" ")} `);
}

// Rules that OR many unrelated jobs. A listing may mention one of them in an
// example ("API" on a JSON formatter) without covering a different clause
// (regex, a song title, a cover letter). Those need the query's own words.
const GRAB_BAG_RULES = new Set([
  "code", "writing", "question", "make-audio", "make-image", "make-video",
  "analysis", "shopping", "external-action", "file-management", "document-statistics",
]);

function hasSpecificCatalogEvidence(match, corpus) {
  if (!match.domainMatch) return false;
  const relIdf = corpus.maxIdf > 0 ? match.maxSpecificIdf / corpus.maxIdf : 0;
  return (
    match.bigramHits >= 1 ||
    (match.specificHits >= 2 && match.specificIdfScore >= 11) ||
    (match.idNameHits >= 1 && relIdf >= 0.70) ||
    (match.specificHits >= 1 && relIdf >= 0.88 && match.bestFieldWeight >= 4)
  );
}

function hasStrongCatalogMatch(match, corpus) {
  if (!match.domainMatch) return false;
  const relIdf = corpus.maxIdf > 0 ? match.maxSpecificIdf / corpus.maxIdf : 0;
  return (
    match.idNameHits >= 2 ||
    (match.idNameHits >= 1 && (match.specificHits >= 2 || match.bigramHits >= 1) && relIdf >= 0.70)
  );
}

// Search found no sign of any tool's job. Not proof that none does it, so
// find_tool lists what every tool makes and lets the agent judge.
export const NO_TOOL = Object.freeze({ id: "no-tool", message: "No clear match for this request.", instead: Object.freeze([]) });
const NO_TERMS = Object.freeze({ scores: new Map(), evidence: new Set() });
// Weight of the job vocabulary in src/tools/search-terms.js against the keyword index.
const TERM_WEIGHT = 3;
// A job named outright counts as much as the strongest term for it.
const NAMED_JOB = 20;

function findDirectMatch(available, typed, phrase) {
  const maps = available.length === live.length ? liveKeyIndex() : buildKeyMaps(available);
  return lookupDirect(maps, typed, !plainCaptions(phrase) || wantsCaptionedVideo(phrase));
}

/**
 * Search the drawer by plain keywords.
 * Blank queries return every tool.
 * `jobTerms` is src/tools/search-terms.js, passed in by find_tool through
 * src/worker/find-tool-search.js. Browser bundles call without it, which keeps
 * the job vocabulary out of the self-contained chat panel and the home page.
 */
export function searchCatalog(query, scope, jobTerms) {
  const typed = typeof query === "string" ? query : "";
  const full = getSearchIndex();
  const index = scope ? full.items.filter(t => scope[t.entry.id]) : full.items;
  // Hosted search uses only the available listings for spelling and term rarity.
  // Reuse each indexed tool, and the full corpus when nothing was excluded.
  const restricted = jobTerms && index.length < full.n;
  const corpus = restricted ? buildSearchIndex(index) : full;
  // Read misspelled key terms as meant ("transcibe", "backgroud") before any matching,
  // but never rewrite a real word declared by a live tool in the catalog.
  const fixWord = (word) => (corpus.exactWords.has(word) ? word : (jobTerms?.correctWord ?? nearestWord)(word));
  // Short words normally stay untouched. The preceding word disambiguates a dropped e.
  const raw = normalize(typed).slice(0, 512).replace(/[a-z]+/g, fixWord)
    .replace(/\b(background|fan|wind|traffic|room) nois\b/g, "$1 noise")
    // “Remove background hiss” describes noise, not an image background.
    .replace(/\bbackground (?=hiss\w*|chatter\b|buzz\w*|hum(?:ming)?\b|static\b)/g, "");
  const phrase = normalize(raw);
  // Rank against the choices on screen so a hidden tool cannot set the threshold.
  const available = scope ? index.map(item => item.entry) : live;
  const base = { query: typed, totalLive: available.length, totalCatalog: scope ? available.length : TOOLS_CATALOG.length };

  // An exact name from the picker, MCP or CLI identifies one drawer even
  // when its words alone match other tools.
  const direct = findDirectMatch(available, typed, phrase);
  if (direct) return { ...base, liveMatches: [direct], clear: true };
  if (restricted && findDirectMatch(live, typed, phrase)) return { ...base, liveMatches: [], boundary: NO_TOOL };

  // Search reads English. A request with no Latin letters or digits has no words to match.
  if (/\p{L}/u.test(typed) && !/[a-z0-9]/i.test(typed)) {
    return { ...base, liveMatches: [], boundary: NO_TOOL };
  }

  const expanded = expandPhrases(raw);
  const hasCurated = (id) => Boolean(jobTerms?.hasCuratedTerms ? jobTerms.hasCuratedTerms(id) : Object.hasOwn(outcomes, id) || id === "add-captions" || id === "reframe-video");
  const uncuratedItems = index.filter((item) => !hasCurated(item.entry.id));
  const hasUncurated = uncuratedItems.length > 0;
  const queryWords = normalize(expanded).split(/[^a-z0-9+.#]+/).map((t) => t.replace(/^[.#]+|[.#]+$/g, "")).filter(Boolean);
  const rawTokens = tokenize(expanded);
  const tokens = [...new Set(rawTokens)].map((token) => ({ token, root: stem(token) }));
  const neg = hasUncurated ? negatedTokens(expanded) : null;
  const queryBigrams = hasUncurated ? [...new Set(extractBigramsFromTokens(rawTokens, neg))] : [];
  const qDomains = hasUncurated ? domainsOfQuery(phrase) : null;

  // A job no tool can finish, such as PDF to Word, gets an honest answer
  // rather than tools that only share a word with it. If a live uncurated tool
  // in the catalog now covers a boundary rule and has domain-matched catalog
  // evidence for the query, that stale rule yields while every other boundary
  // stays active.
  const boundaries = matchingBoundaries(raw, jobTerms?.boundaryRules, !hasUncurated);
  for (const { rule, id, message, instead } of boundaries) {
    if (hasUncurated) {
      const covering = idsCoveringRule(rule, full);
      // Only tools in the requested scope can retire a boundary, and only when
      // this query still reads as that job on the listing's own words.
      if (covering.size && uncuratedItems.some(item => covering.has(item.entry.id) &&
          (!GRAB_BAG_RULES.has(id) || queryProjectsOntoRule(item, queryWords, rule)) &&
          hasSpecificCatalogEvidence(scoreTool(item, tokens, phrase, queryBigrams, qDomains, corpus, neg, true), corpus))) continue;
    }
    const boundary = { id, message, instead: instead.filter(key => available.some(t => t.id === key)) };
    return { ...base, liveMatches: [], boundary };
  }

  // Blank, or only filler words like "tools" or "what do you have": show the whole drawer.
  if (!phrase || !tokens.length) {
    return { ...base, liveMatches: [...available] };
  }

  const { scores: terms, evidence } = jobTerms ? jobTerms.scoreTerms(raw) : NO_TERMS;
  const scored = index.map(tool => {
    const match = scoreTool(tool, tokens, phrase, queryBigrams, qDomains, corpus, neg, hasUncurated);
    const { id } = tool.entry;
    const curated = hasCurated(id);
    const named = id === "add-captions" && wantsCaptionedVideo(phrase) ||
      id === "reframe-video" && wantsVerticalVideo(phrase) ||
      id === "identify-speakers" && outcomeScore(id, phrase) >= 46 ||
      id === "remove-music" && outcomeScore(id, phrase) >= 46;
    match.curated = curated;
    match.catalogEvidence = !curated && hasSpecificCatalogEvidence(match, corpus);
    match.strongCatalog = !curated && hasStrongCatalogMatch(match, corpus);
    if (curated) {
      match.score += TERM_WEIGHT * Math.max(terms.get(id) ?? 0, jobTerms && named ? NAMED_JOB : 0);
      // When the catalog grows beyond the curated set, give curated tools the same
      // catalog-IDF baseline so incidental matches on newer tools cannot outscore them,
      // while preserving outcome gating on video/audio-specialist tools.
      if (hasUncurated && (!match.outcomeGated || match.outcome > 0 || (terms.get(id) ?? 0) > 0)) {
        match.score += match.idfScore * (jobTerms ? 1.4 : 0.08);
      }
      // A video input alone does not imply reframing. Spoken lookups cannot use visual search.
      if ((id === "reframe-video" && !named) || (id === "find-moments" && speechSearch(phrase))) {
        match.score = 0;
        evidence.delete(id);
      }
    } else {
      // Scale catalog-driven IDF specificity onto the same range as curated job vocabulary
      // so tools added beyond the original set compete fairly without hand-tuned regexes.
      match.score += match.idfScore * (jobTerms ? 2.4 : 0.08);
    }
    return match;
  });

  // When a dedicated catalog tool directly matches its own canonical name/ID
  // with strong multi-signal IDF evidence that an older curated tool does not
  // declare in its own name/ID, keep the older tool's broad legacy bonus from
  // drowning out the more specific tool.
  const bestUncurated = scored
    .filter((r) => !r.curated && r.strongCatalog && r.idNameHits >= 1)
    .sort((a, b) => b.specificIdfScore - a.specificIdfScore)[0];
  if (bestUncurated && bestUncurated.specificIdfScore >= 24) {
    const scale = jobTerms ? 1.4 : 0.08;
    for (const r of scored) {
      if (r.curated && r.idNameHits === 0 && bestUncurated.specificIdfScore >= r.specificIdfScore + 14) {
        r.score = Math.min(r.score, r.baseNoOutcome + r.specificIdfScore * scale + 18);
      }
    }
  }

  // A request of a few words where no tool shows any sign of its job, only
  // shared words like "photo" or "pdf", is a job ToolDrawer does not do.
  if (jobTerms && tokens.length >= 2 && !scored.some((r) => evidence.has(r.entry.id) || outcomeScore(r.entry.id, phrase) > 0 || r.catalogEvidence)) {
    return { ...base, liveMatches: [], boundary: NO_TOOL };
  }
  // Drop weak hits that only brushed a long description, relative to the best match.
  const top = Math.max(0, ...scored.map((r) => r.score));
  const floor = Math.max(2, top * 0.4);
  // List both readings of "captions", Add Captions just ahead of Speech to Text. For "subtitles
  // for my video" keep it in the list, behind the likelier one.
  const other = scored.find((r) => r.entry.id === "add-captions");
  const file = scored.find((r) => r.entry.id === "transcribe");
  if (other && file && plainCaptions(phrase)) other.score = Math.max(other.score, file.score + 1);
  else if (other && other.score < floor && captionsOrFile(phrase)) other.score = floor;
  // Keep both steps. If transcription is the leading action, get the words first.
  if (file && /\btranscri\w*\b/.test(phrase) && outcomeScore("identify-speakers", phrase) >= 46) {
    const speakers = scored.find(r => r.entry.id === "identify-speakers");
    file.score = Math.max(file.score, speakers && transcriptionFirst(phrase) ? speakers.score + 1 : floor);
  }
  let ranked = scored
    .filter((r) => r.score > 0 && r.score >= floor)
    // Requests often lead with the action and describe the input later.
    .sort((a, b) => b.score - a.score || b.specificIdfScore - a.specificIdfScore || a.firstHit - b.firstHit || a.index - b.index);
  // An uncurated listing that only brushed a shared container word is not a
  // job match. Keep curated tools and dedicated catalog evidence; otherwise
  // refuse rather than offering a coincidental neighbor.
  if (jobTerms && hasUncurated && ranked[0] && !ranked[0].curated &&
      !ranked[0].strongCatalog && !ranked[0].catalogEvidence &&
      ranked[0].idNameHits === 0 && ranked[0].specificHits < 2) {
    ranked = ranked.filter((r) => r.curated || r.strongCatalog || r.catalogEvidence || r.idNameHits >= 1 || r.specificHits >= 2);
    if (!ranked.length) return { ...base, liveMatches: [], boundary: NO_TOOL };
  }
  const liveMatches = ranked.map((r) => r.entry);

  // `clear` is false when the words only brush a listing, like "photo" in "make
  // a photo collage": no named outcome and less than two tag words' weight.
  const clear = tokens.length < 2 || top >= 8 || scored.some((r) => outcomeScore(r.entry.id, phrase) > 0 || r.catalogEvidence);
  const result = { ...base, liveMatches, clear };
  if (ranked[0]?.strongCatalog) result.strongCatalog = true;
  if (jobTerms) {
    // How far the first live tool leads the second, for find_tool's word model.
    const [first = 0, second = 0] = scored.map((r) => r.score).sort((a, b) => b - a);
    result.lead = first - second;
  }
  return result;
}

// The frozen catalog is indexed once. Strict canonical IDs and MCP call names are
// indexed before normalized keys, display names, aliases and legacy synonyms.
let toolsByKey, liveByKey, synonymsByKey;
// "Clean Up Audio", "clean_up_audio", "clean–audio", "clean-audio!" and quoted names share one key.
// Bounded outer quotes and trailing sentence punctuation are normalized without touching paths, filenames or code.
const DASH_SEP = /[\s_\u2010-\u2015\u2212-]+/g;
const TRAIL_PUNCT = /(?:[.,!?\u2026:\u3001\u3002\uff01\uff0c\uff0e\uff1a\uff1f]+|[;\uff1b])$/;
const OUTER_QUOTES = /^(?:"([^"]*)"|'([^']*)'|\u201c([^\u201c\u201d]*)\u201d|\u2018([^\u2018\u2019]*)\u2019|\u00ab([^\u00ab\u00bb]*)\u00bb|\u300c([^\u300c\u300d]*)\u300d|\u300e([^\u300e\u300f]*)\u300f)$/;
const CLEAN_KEY = /^[a-z0-9]+(?:(?:-|(?<=\d):(?=\d))[a-z0-9]+)*$/;
const stripTrail = (s) => s.replace(TRAIL_PUNCT, "").trim();
const toolKey = (name) =>
  stripTrail(normalize(name))
    .replace(OUTER_QUOTES, (_, a, b, c, d, e, f, g) => stripTrail(a ?? b ?? c ?? d ?? e ?? f ?? g))
    .replace(/(?<=\d)\s*[:\u2236\uff1a\u00d7x]\s*(?=\d)/g, ":")
    .replace(DASH_SEP, "-")
    .replace(/(?<=[a-z0-9])-?[&\uff06+\uff0b]-?(?=[a-z0-9])/g, "-&-");
const andName = (name) => (name.includes(" & ") ? name.replaceAll(" & ", " and ") : "");

function synonymIndex() {
  if (synonymsByKey) return synonymsByKey;
  const byKey = new Map();
  const byFold = new Map();
  for (const [id, names] of Object.entries(OTHER_NAMES)) {
    for (const name of names) {
      const key = toolKey(name);
      if (key) byKey.set(key, id);
      if (!name.includes(":") && !name.includes("&")) {
        const folded = fold(name);
        if (folded) byFold.set(folded, id);
      }
    }
  }
  return (synonymsByKey = { byKey, byFold });
}

function buildKeyMaps(list) {
  const exact = new Map();
  const byKey = new Map();
  const byFold = new Map();
  const add = (map, key, t) => { if (key && !map.has(key)) map.set(key, t); };
  const fill = (map, fn) => {
    for (const t of list) add(map, fn(t.id), t);
    for (const t of list) add(map, fn(t.mcpToolName), t);
    if (map === exact) return;
    for (const t of list) add(map, fn(t.name), t);
    for (const t of list) if (t.name?.includes(" & ")) add(map, fn(andName(t.name)), t);
    for (const t of list) for (const a of t.aliases) add(map, fn(a), t);
    for (const t of list) for (const a of t.aliases) if (a.includes(" & ")) add(map, fn(andName(a)), t);
  };
  fill(exact, normalize);
  fill(byKey, toolKey);
  fill(byFold, fold);
  return { exact, byKey, byFold };
}

function liveKeyIndex() {
  return (liveByKey ??= buildKeyMaps(live));
}

function toolKeyIndex() {
  if (toolsByKey) return toolsByKey;
  if (live.length === TOOLS_CATALOG.length) return (toolsByKey = liveKeyIndex());
  return (toolsByKey = buildKeyMaps([...live, ...TOOLS_CATALOG.filter((t) => t.status !== "live")]));
}

function lookupDirect(maps, typed, allowSynonym) {
  const exact = normalize(typed);
  if (!exact) return null;
  const hit = maps.exact.get(exact);
  if (hit) return hit;
  const key = toolKey(exact);
  if (!key) return null;
  const byKey = maps.byKey.get(key);
  if (byKey) return byKey;
  if (!CLEAN_KEY.test(key)) return null;
  const hasRatio = key.includes(":");
  const byFold = hasRatio ? null : maps.byFold.get(fold(key));
  if (byFold) return byFold;
  if (!allowSynonym) return null;
  const syn = synonymIndex();
  const alt = syn.byKey.get(key) ?? (hasRatio ? null : syn.byFold.get(fold(key)));
  return alt ? maps.exact.get(alt) ?? null : null;
}

/** Find a tool by catalog id ("voice"), MCP tool name ("read_aloud") or another name people use ("tts"). */
export function getToolById(id) {
  return lookupDirect(toolKeyIndex(), id, true);
}
