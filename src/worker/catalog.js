import { captionsOrFile, cutsVideoSpeech, otherVideoJob, wantsCaptionedVideo, wantsVerticalVideo } from "../tools/video-intent.js";
import { searchBoundary } from "../tools/search-boundary.js";
import { tagline } from "../tagline.js";
import { DOWNLOAD_SIZE, DRAWERS, FORMER_NAMES } from "../tools/drawers.js";
import { withinOneEdit } from "../tools/one-edit.js";
import { toolIdForName } from "../tools/tool-names.js";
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
  "edit-video": /\b(?:(?:videos?|footage) edit\w*|edit (?:\w+ ){0,3}(?:videos?|footage|vlogs?|mp4|mov)|(?:text|transcript) based (?:video )?edit\w*|(?:remove|cut|delete) filler words?|filler word remov\w*)\b/,
  "find-moments": /\b(?:(?:find|search|locate|jump to|scan|pull|spot) (?:\w+ ){0,5}(?:moments?|scenes?|highlights|highlight (?:clips?|moments?|reels?)|timestamps?|shots?)|(?:best|top|viral|standout|key) (?:\w+ ){0,2}(?:moments?|highlights|clips?)|visual search|reference (?:photo|image) (?:\w+ ){0,3}video|look(?:s|ing)? like this (?:photo|image|picture))\b/,
  "identify-speakers": /(?<!\b(?:without|no|not) (?:\w+ ){0,2})\b(?:diari[sz]\w*|who (?:spoke|speaks|said what|is talking|is speaking)|speaker (?:labels?|names?|turns?|identification|breakdown|timeline|separation)|(?:identify|label|separate|detect|tell apart) (?:\w+ ){0,3}speakers?)\b/,
  "remove-music": /\b(?:(?:remove|strip|cut|get rid of|take out|drop|clear|delete|separate|split) (?:\w+ ){0,4}(?:background )?(?:music|soundtrack|song|score|bgm|beat|instrumental|backing track)|(?:isolate|extract|keep) (?:\w+ ){0,3}(?:voice|vocals?|dialogue|talking|speech) (?:\w+ ){0,3}(?:from|without|over) (?:\w+ ){0,3}(?:music|soundtrack|song|score)|vocal(?:s)? (?:isolation|separation|extractor)|without (?:the )?(?:background )?(?:music|soundtrack))\b/,
  cutout: /\b(?:transparent|see through|erase (?:the )?(?:background|scene)|isolate(?! (?:the )?(?:speaker|voice|audio))|cutout|cut out|clip out|backdrop|(?:everything|room|trees|area) (?:\w+ ){0,2}(?:behind|around)|just the \w+ (?:from|in)|white (?:box|background)|plain white|bg|remove (?:the )?background(?! noise| music))\b/,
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

function outcomeScore(id, phrase) {
  if (id === "reframe-video") return wantsVerticalVideo(phrase) ? 48 : 0;
  if (id === "remove-music" && outcomes["remove-music"].test(phrase)) return 46;
  if (id === "identify-speakers" && outcomes["identify-speakers"].test(phrase) && !/\b(?:without|no|don t need) (?:\w+ ){0,3}(?:speaker|diari\w*)/.test(phrase)) return 46;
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
const notTypos = new Set(["audit", "chapter", "charter", "clatter", "clear", "recover", "remote", "render", "revolution", "shall", "smell", "sneak", "spoken", "stall", "steak"]);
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
  if ((entry.id === "edit-video" || entry.id === "add-captions" || entry.id === "reframe-video" || entry.id === "find-moments" || entry.id === "identify-speakers" || entry.id === "remove-music") && !outcome) score = Math.min(score, 3);
  return { entry, index, score, firstHit };
}

// Search found no sign of any tool's job. Not proof that none does it, so
// find_tool lists what every tool makes and lets the agent judge.
export const NO_TOOL = Object.freeze({ id: "no-tool", message: "No clear match for this request.", instead: Object.freeze([]) });
const NO_TERMS = Object.freeze({ scores: new Map(), evidence: new Set() });
// Weight of the job vocabulary in src/tools/search-terms.js against the keyword index.
const TERM_WEIGHT = 3;
// A job named outright counts as much as the strongest term for it.
const NAMED_JOB = 20;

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
    const { id } = tool.entry;
    const named = id === "add-captions" && wantsCaptionedVideo(phrase) ||
      id === "reframe-video" && wantsVerticalVideo(phrase) ||
      id === "identify-speakers" && outcomeScore(id, phrase) >= 46 ||
      id === "remove-music" && outcomeScore(id, phrase) >= 46;
    match.score += TERM_WEIGHT * Math.max(terms.get(id) ?? 0, jobTerms && named ? NAMED_JOB : 0);
    // Its words name an input ("video") or an upright video, so without the job it is no match at all.
    if (id === "reframe-video" && !named) match.score = 0;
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
  // Keep the other reading of "subtitles for my video" in the list, behind the likelier one.
  const other = scored.find((r) => r.entry.id === "add-captions");
  if (other && other.score < floor && captionsOrFile(phrase)) other.score = floor;
  // When someone asks to transcribe AND label speakers, keep Speech to Text behind Identify Speakers.
  const stt = scored.find((r) => r.entry.id === "transcribe");
  if (stt && stt.score < floor && /\btranscri\w*\b/.test(phrase) && outcomeScore("identify-speakers", phrase) >= 46) stt.score = floor;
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
