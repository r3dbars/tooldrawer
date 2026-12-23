import { searchBoundary } from "../tools/search-boundary.js";
import { tagline } from "../tagline.js";
import { DOWNLOAD_SIZE, DRAWERS, FORMER_NAMES } from "../tools/drawers.js";
import { withinOneEdit } from "../tools/one-edit.js";
import { toolIdForName } from "../tools/tool-names.js";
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
  upscale: /\b(?:sharpen|unblur|pixelated|bigger|blow (?:\w+ ){0,3}up|resolution|quality of (?:\w+ ){0,3}(?:photo|image|picture|jpe?g|png)|(?:photo|image|picture) enhanc\w*|enhance (?:\w+ ){0,2}(?:photo|image|picture)|print|dpi|hd|4k|\d ?x|triple|low res(?:olution)?)\b/,
  voice: /\b(?:voice ?over|audiobook|narrat(?:e|es|ion|or)|greeting|recording that says|spoken (?:audio|line|recording)|(?:file|recording|wav) of (?:\w+ ){0,2}(?:saying|reading)|read (?:\w+ ){0,3}aloud|(?:phone|iphone|ipad|laptop|computer) (?:to )?read|by ear|speak (?!into|my)|^say|hear (?:\w+ ){0,3}(?:sentence|paragraph|draft)|spoken version|reading (?:a|my|the|this)|(?:american|british) accent|listen to (?:\w+ ){0,3}pasted)\b/,
  transcribe: /\b(?:stt|transcri\w*|dictat\w*|voicemail|subtitles?|captions?|srt|vtt|deaf|into writing|written (?:copy|version)|speech recognition|write (?:out|down)|type up)\b/,
  "clean-audio": /\b(?:denoise|noise|noisy|hiss\w*|buzz\w*|static\w*|hum(?:ming)?|rumble|chatter|barking|echo\w*|(?:traffic|fan|wind|air conditioner)(?! noise)|keyboard clicks|muffle\w*|fuzzy(?! (?:photo|image|picture))|clear(?:er|ly)|clean up)\b/,
  "edit-video": /\b(?:(?:videos?|footage) edit\w*|edit (?:\w+ ){0,3}(?:videos?|footage|vlogs?|mp4|mov)|(?:text|transcript) based (?:video )?edit\w*|(?:remove|cut|delete) filler words?|filler word remov\w*)\b/,
  cutout: /\b(?:transparent|see through|erase (?:the )?(?:background|scene)|isolate(?! (?:the )?(?:speaker|voice|audio))|cutout|cut out|clip out|backdrop|(?:everything|room|trees|area) (?:\w+ ){0,2}(?:behind|around)|just the \w+ (?:from|in)|white (?:box|background)|plain white|bg|remove (?:the )?background(?! noise))\b/,
};

// Written notes the person wants to hear. "Voice notes" are already audio, and
// "audio into notes" or "take notes" point the other way.
const NOTES = String.raw`(?<!\bvoice[\s-]*)notes?\b`;
const notesToSpeech = new RegExp([
  String.raw`\b${NOTES}[\s-]+(?:(?:in)?to|as)[\s-]+(?:an? |some )?(?:\w+ )?(?:audio|speech|sound|spoken|voice|mp3|wav|podcast)\b`,
  String.raw`\bnotes?[\s-]+(?:(?:in)?to|as)[\s-]+something (?:i|we) can (?:listen to|hear)\b`,
  String.raw`\b(?:audio|spoken|listenable) (?:version|recording|file|copy|track) of (?:\w+ ){0,3}${NOTES}`,
  String.raw`\b(?:audio|speech|sound|mp3|wav) (?:out of|of|from) (?:\w+ ){0,3}${NOTES}`,
  String.raw`\b(?:listen to|hear) (?:(?:my|our|the|these|those|this|all|your) )?(?:\w+ )?${NOTES}`,
].join("|"));

// Edit Video cuts what was said. Its other words name an input ("video", "mp4",
// "interview"), and an input alone is no sign of that job: see scoreTool.
const footage = /\b(?:videos?|mp4|mov|webm|footage|filmed|on camera|talking head|vlogs?|screen recordings?)\b/;
const cuts = "(?:cut\\w*|delet\\w*|remov\\w*|trim\\w*|edit\\w*|take|taking|strip|strike|drop|shorten\\w*|tighten\\w*|shrink|clos(?:e|ing)|snip|get rid of|gone)";
const spoken = "(?:words?|sentences?|phrases?|lines?|mistakes?|(?:re)?takes?|gaps?)";
// A fault in how someone talks is a sign wherever it stands: "I say um a lot. Can you cut those?"
const speechFault = /\b(?:u[mh]s?|fillers?|hesitat\w*|stumbl\w*|stutter\w*|misspoke|pauses?|silences?|dead air|(?:i|he|she|they) (?:say|says|said))\b/;
const cutSpeech = new RegExp("\\b(?:" + cuts + " (?:\\w+ ){0,5}" + spoken + "|" + spoken + " (?:\\w+ ){0,5}" + cuts +
  "|" + cuts + " (?:\\S+ ){0,5}(?:by|using|via|from|with) (?:\\w+ ){0,3}(?:transcript|text))\\b");
const cutAny = new RegExp("\\b" + cuts + "\\b");
const otherVideoJob = /\b(?:transcribe|noise|noisy|rumble|hiss|hum|s audio|captions?|subtitles?|music|transitions?|effects?|overlays?|titles?|gifs?|dub\w*|merge|rotate|crop|stabili[sz]e)\b/;

/** True when a request asks to cut what was said out of a video, not out of sound alone. */
export const cutsVideoSpeech = (phrase) => footage.test(phrase) && !otherVideoJob.test(phrase) &&
  (cutSpeech.test(phrase) || speechFault.test(phrase) && cutAny.test(phrase));

// Changing a video's shape. "Vertical" also describes a video that is already
// upright, so a source shape, a verb or a named result is needed.
const videoWord = /\b(?:videos?|vids?|mp4|mov|webm|mkv|footage|film|vlog|clips?|screen recordings?|zoom recordings?)\b/;
const upright = "(?:vertical(?:ly)?|portrait|9(?: | ?x ?| by )16)";
const tallShape = new RegExp("\\b(?:" + upright + "|upright|1080(?: | ?x ?| by )1920|(?:it|video) (?:s )?tall|tall (?:version|copy|video|format|crop|cut))\\b");
const wideShape = /\b(?:horizontal|landscape|wide ?screen|wide|sideways|16(?: | ?x ?| by )9)\b/;
const shapeVerb = /\b(?:make|turn|convert|change|crop|cropped|resize|re ?format|reframe|fit|fill|put|export|switch|repurpose|adapt|split screen|stacked)\b/;
const shortPlace = /\b(?:tiktok|shorts|reels?)\b/;
// "A vertical version", "9:16 crop": the upright shape is the result asked for.
const uprightResult = new RegExp("\\b" + upright + " (?:version|copy|crop|cut|split screen)\\b");
const whoIsShown = /\b(?:faces?|speakers?|whoever|person talking|both|each of us)\b/;
const otherShapeJob = /\b(?:photos?|pictures?|images?|thumbnails?|selfies?|headshots?|jpe?g|png|pdfs?|upscal\w*|enlarge|captions?|subtitles?|transcri\w*|smaller|compress|noise|noisy|(?:shoot|film|record) (?:a|my|in|some|vertical)|flip|mirror|rotate|without (?:the |any )?(?:u[mh]s?|fillers?|pauses?|silences?))\b/;
// Upright to wide is the opposite job, unless the wide video is named as the source or ruled out.
const uprightToWide = new RegExp("\\b(?:" + upright + "|upright) (?:(?!from|of|out|not|was|shot|filmed|recorded|crop)\\w+ ){0,4}(?:horizontal|landscape|wide ?screen|16(?: | ?x ?| by )9)\\b");
export function wantsVerticalVideo(request) {
  const phrase = " " + request.replace(/[^a-z0-9]+/g, " ").trim().replace(/\bin the (?:picture|image)\b/, "") + " ";
  if (otherShapeJob.test(phrase) || uprightToWide.test(phrase)) return false;
  if (/\b(?:auto ?)?re ?fram(?:e|es|ed|ing|er)\b/.test(phrase)) return true;
  if (/\b(?:vertical|portrait) crop\b/.test(phrase)) return true;
  const video = videoWord.test(phrase);
  const wide = wideShape.test(phrase);
  if (/\bcrop\w*\b/.test(phrase) && (video || /\bspeakers?\b/.test(phrase)) &&
      /\b(?:faces?|speakers?|whoever|person talking)\b/.test(phrase) &&
      /\b(?:follow\w*|track\w*|cent(?:er|re)\w*|keep|stay\w*)\b/.test(phrase)) return true;
  if (wide && shortPlace.test(phrase)) return true;
  if (!video && !shortPlace.test(phrase)) return false;
  if (tallShape.test(phrase) && (wide || shapeVerb.test(phrase) || uprightResult.test(phrase) || whoIsShown.test(phrase) && /\bfollow\w*\b/.test(phrase) ||
      /^ (?:vertical|9 16) videos?(?: (?:converter|maker|editor|cropper))? $/.test(phrase))) return true;
  return video && (wide && /\b(?:tall|fits? (?:on )?(?:a |my |the )?phone)\b/.test(phrase) || /\b(?:aspect ratio|resize)\b/.test(phrase));
}

// A subtitle file and a copy of the video with visible words are different jobs.
export function wantsCaptionedVideo(phrase) {
  if (/\b(?:srt|webvtt|vtt|txt|extract|audio only|download subtitles|(?:caption|subtitle) file)\b/.test(phrase)) return false;
  const video = /\b(?:videos?|mp4|mov|webm|footage|reels?|movie|vlog|film)\b/.test(phrase);
  if (!video && /\b(?:audio|podcast|mp3|wav|voice memo)\b/.test(phrase)) return false;
  if (video && /\b(?:show|put|display) (?:\w+ ){0,2}words\b/.test(phrase) && /\bas (?:i|we|they|she|he|the speaker) (?:talk|speak)\w*\b/.test(phrase)) return true;
  return /\b(?:captions?|subtitles?|subs|captioned|subtitled)\b/.test(phrase) &&
    (/\b(?:add|burn\w*|overlay|animated|hard ?cod\w*|embed\w*|permanent\w*|karaoke|word by word|on screen|current word|captions on|captioned|subtitled|style captions|styled captions)\b/.test(phrase) ||
      video && /\bcaptions?\b/.test(phrase) && !/\b(?:closed|download|copy|remove|separate|export text)\b/.test(phrase));
}

function outcomeScore(id, phrase) {
  if (id === "reframe-video") return wantsVerticalVideo(phrase) ? 48 : 0;
  if (id === "voice" && notesToSpeech.test(phrase)) return 24;
  if (id === "upscale" && /\b(?:enlarge|upscal\w*|larger|super resolution)\b/.test(phrase)) return 26;
  if (id === "transcribe" && /\b(?:spoken words|speech|dialogue)\b/.test(phrase) &&
      /\b(?:video|mp4|webm|mov)\b/.test(phrase) && /\b(?:extract|copy|get|transcribe)\b/.test(phrase)) return 42;
  if (id === "transcribe" && /\b(?:get|copy|extract|pull) (?:\w+ ){0,2}(?:words|text) (?:\w+ ){1,3}(?:videos?|mp4|webm|mov|footage)\b/.test(phrase)) return 42;
  if (id === "add-captions" && wantsCaptionedVideo(phrase)) return 52;
  if (id === "edit-video") {
    if (cutsVideoSpeech(phrase)) return 44;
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

// The catalog is frozen. Build its index only on the first keyword search.
const live = TOOLS_CATALOG.filter((entry) => entry.status === "live");
const soon = TOOLS_CATALOG.filter((entry) => entry.status !== "live");
let searchIndex;

function indexTool(entry, index) {
  const texts = [];
  const wordsByInitial = new Map();
  // Every match shares its first character. Keep each bucket in descending
  // weight order so the first matching word gives the best score.
  for (const [text, weight] of [
    [entry.id, 6],
    [entry.name, 6],
    [entry.fullName, 5],
    [entry.mcpToolName, 5],
    [entry.tags.join(" "), 4],
    [entry.category, 3],
    [entry.model, 3],
    [entry.tagline, 2],
    [entry.description, 1],
  ]) {
    texts.push(normalize(text));
    for (const word of tokenize(text)) {
      if (!wordsByInitial.has(word[0])) wordsByInitial.set(word[0], []);
      wordsByInitial.get(word[0]).push({ word, root: stem(word), weight });
    }
  }
  return { entry, index, texts, wordsByInitial };
}

// Everyday words one edit from a catalog word ("chapter", "chatter") that are not typos.
const notTypos = new Set(["audit", "chapter", "charter", "clatter", "clear", "recover", "remote", "render", "revolution", "shall", "smell", "sneak", "stall", "steak"]);
// The catalog word one edit from a word no tool uses, or the word itself.
let catalogWords;
function nearestWord(word) {
  if (word.length < 5 || notTypos.has(word)) return word;
  catalogWords ??= [...new Set([...TOOLS_CATALOG.flatMap(t => tokenize([t.name, ...t.tags].join(" "))), "subtitles", "captions", "bigger"])].filter(w => w.length >= 5);
  if (catalogWords.some(w => w.startsWith(stem(word)))) return word;
  return catalogWords.find(w => w[0] === word[0] && withinOneEdit(word, w)) ?? word;
}

function scoreTool({ entry, index, texts, wordsByInitial }, tokens, phrase) {
  const outcome = outcomeScore(entry.id, phrase);
  let score = outcome;
  let hits = 0;
  let firstHit = Infinity;
  for (const [position, { token, root }] of tokens.entries()) {
    const words = wordsByInitial.get(token[0]);
    if (!words) continue;
    for (const candidate of words) {
      const { word } = candidate;
      if (
        word === token ||
        (token.length >= 3 && word.startsWith(token)) ||
        (word.length >= 4 && token.startsWith(word)) ||
        (root.length >= 4 && candidate.root === root)
      ) {
        if (!hits) firstHit = position;
        hits += 1;
        score += candidate.weight;
        break;
      }
    }
  }
  if (phrase && phrase.length >= 3) {
    // Match at a word boundary so "read" does not promote "spreadsheet".
    if (texts.some((text) => text.startsWith(phrase) || text.includes(" " + phrase))) score += 4;
  }
  // Reward tools that match more of the request.
  if (tokens.length > 1 && hits === tokens.length) score += 3;
  if ((entry.id === "edit-video" || entry.id === "add-captions" || entry.id === "reframe-video") && !outcome) score = Math.min(score, 3);
  return { entry, index, score, firstHit };
}

// Search found no sign of any tool's job. Not proof that none does it, so
// find_tool lists what every tool makes and lets the agent judge.
export const NO_TOOL = Object.freeze({ id: "no-tool", message: "No clear match for this request.", instead: Object.freeze([]) });
const NO_TERMS = Object.freeze({ scores: new Map(), evidence: new Set() });
// Weight of the job vocabulary in src/tools/search-terms.js against the keyword index.
const TERM_WEIGHT = 3;

/**
 * Search the drawer by plain keywords.
 * Blank queries return everything: live tools first, then the ones in the workshop.
 * `jobTerms` is src/tools/search-terms.js, passed in by find_tool through
 * src/worker/find-tool-search.js. Browser bundles call without it, which keeps
 * the job vocabulary out of the self-contained chat panel and the home page.
 */
export function searchCatalog(query, scope, jobTerms) {
  const typed = typeof query === "string" ? query : "";
  // Read misspelled key terms as meant ("transcibe", "backgroud") before any matching.
  const raw = normalize(typed).slice(0, 512).replace(/[a-z]+/g, jobTerms?.correctWord ?? nearestWord);
  const phrase = normalize(raw);
  // Rank against the choices on screen so a hidden tool cannot set the threshold.
  const available = scope ? live.filter(t => scope[t.id]) : live;
  const base = { query: typed, totalLive: available.length, totalCatalog: scope ? available.length : TOOLS_CATALOG.length };

  // An exact name from the picker, MCP or CLI identifies one drawer even
  // when its words alone match other tools.
  const exact = normalize(typed);
  const alternate = toolIdForName(typed);
  const direct = available.find((entry) => entry.mcpToolName === exact || entry.name.toLowerCase() === exact ||
    entry.id === alternate ||
    entry.name.toLowerCase().replace(" & ", " and ") === exact ||
    entry.aliases.some((alias) => alias.toLowerCase() === exact));
  if (direct) return { ...base, liveMatches: [direct], upcomingMatches: [], clear: true };

  // Search reads English. A request with no Latin letters or digits has no words to match.
  if (/\p{L}/u.test(typed) && !/[a-z0-9]/i.test(typed)) {
    return { ...base, liveMatches: [], upcomingMatches: [], boundary: NO_TOOL };
  }

  // A job no tool can finish, such as PDF to Word, gets an honest answer
  // rather than tools that only share a word with it.
  const boundary = searchBoundary(raw, jobTerms?.boundaryRules);
  if (boundary) {
    const allowed = new Set(available.map((entry) => entry.id));
    boundary.instead = boundary.instead.filter((id) => allowed.has(id));
    return { ...base, liveMatches: [], upcomingMatches: [], boundary };
  }

  const tokens = [...new Set(tokenize(expandPhrases(raw)))].map((token) => ({ token, root: stem(token) }));
  // Blank, or only filler words like "tools" or "what do you have": show the whole drawer.
  if (!phrase || !tokens.length) {
    return { ...base, liveMatches: [...available], upcomingMatches: scope ? [] : [...soon] };
  }

  searchIndex ??= TOOLS_CATALOG.map(indexTool);
  const index = scope ? searchIndex.filter(t => scope[t.entry.id]) : searchIndex;
  const { scores: terms, evidence } = jobTerms ? jobTerms.scoreTerms(raw) : NO_TERMS;
  const scored = index.map(tool => {
    const match = scoreTool(tool, tokens, phrase);
    match.score += TERM_WEIGHT * (terms.get(tool.entry.id) ?? 0);
    // Its words name an input ("video") or an upright video, so without the job it is no match at all.
    if (tool.entry.id === "reframe-video" && !wantsVerticalVideo(phrase)) match.score = 0;
    return match;
  });
  // A request of a few words where no tool shows any sign of its job, only
  // shared words like "photo" or "pdf", is a job ToolDrawer does not do.
  if (jobTerms && tokens.length >= 2 && !scored.some((r) => evidence.has(r.entry.id) || outcomeScore(r.entry.id, phrase) > 0)) {
    return { ...base, liveMatches: [], upcomingMatches: [], boundary: NO_TOOL };
  }
  // Drop weak hits that only brushed a long description, relative to the best match.
  const top = Math.max(0, ...scored.map((r) => r.score));
  const floor = Math.max(2, top * 0.4);
  const rank = (status) =>
    scored
      .filter((r) => (status === "live" ? r.entry.status === "live" : r.entry.status !== "live"))
      .filter((r) => r.score > 0 && r.score >= floor)
      // Requests often lead with the action and describe the input later.
      .sort((a, b) => b.score - a.score || a.firstHit - b.firstHit || a.index - b.index)
      .map((r) => r.entry);

  // `clear` is false when the words only brush a listing, like "photo" in "make
  // a photo collage": no named outcome and less than two tag words' weight.
  const clear = tokens.length < 2 || top >= 8 || scored.some((r) => outcomeScore(r.entry.id, phrase) > 0);
  const result = { ...base, liveMatches: rank("live"), upcomingMatches: rank("soon"), clear };
  if (jobTerms) {
    // How far the first live tool leads the second, for find_tool's word model.
    const [first = 0, second = 0] = scored.filter((r) => r.entry.status === "live").map((r) => r.score).sort((a, b) => b - a);
    result.lead = first - second;
  }
  return result;
}

// The frozen catalog is indexed once. The first entry matching a key wins, as
// in a linear search. Worker startup looks up every drawer tool by name.
let toolsByKey;
// "Clean Up Audio", "clean_up_audio" and "clean-up-audio" are one name.
const toolKey = (name) => normalize(name).replace(/[\s_]+/g, "-");
function toolKeyIndex() {
  if (toolsByKey) return toolsByKey;
  toolsByKey = new Map();
  for (const t of TOOLS_CATALOG) {
    for (const key of [t.id, t.name, t.mcpToolName, ...t.aliases].map(toolKey)) {
      if (key && !toolsByKey.has(key)) toolsByKey.set(key, t);
    }
  }
  return toolsByKey;
}

/** Find a tool by catalog id ("voice"), MCP tool name ("read_aloud") or another name people use ("tts"). */
export function getToolById(id) {
  const key = toolKey(id);
  if (!key) return null;
  return toolKeyIndex().get(key) ?? toolKeyIndex().get(toolIdForName(key)) ?? null;
}
