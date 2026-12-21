import { workflowIntent } from "../tools/workflow-intent.js";
import { searchBoundary } from "../tools/search-boundary.js";
import { tagline } from "../tagline.js";
import { DRAWERS, FORMER_NAMES } from "../tools/drawers.js";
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
  redact: ["block out", "censor", "obscure", "account number", "address", "confidential", "pdf", "name"],
  "clean-audio": ["hum", "buzz", "fan", "rumble", "cleanup", "chatter", "traffic", "wind", "clicks", "rain"],
  cutout: ["foreground", "silhouette", "backdrop", "sticker", "headshot", "jpg", "jpeg", "webp"],
  extract: ["digitize", "printed", "selectable", "worksheet", "newspaper", "txt"],
  spreadsheet: ["google sheets", "cells", "line items", "tabular", "totals"],
  caption: ["subtitle track", "dialogue", "subtitling", "hardcode"],
  audiobook: ["md", "txt", "narrator", "ebook"],
  clip: ["passage", "segment", "highlight", "sound bite", "portion"],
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
    size: "32–35 MB",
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
    size: "~50 MB",
    tagline: "Turn a recording into text.",
    description:
      "Transcribe English audio, video or microphone recordings on your device with Moonshine-Tiny.",
    tags: ["speech to text", "stt", "speech", "audio", "transcribe", "transcript", "voice", "memo", "mic", "mp3", "m4a", "wav", "moonshine", "dictation", "meeting", "recording", "microphone"],
    examplePrompt: "Open ToolDrawer so I can transcribe this voice memo privately",
  }),
  // Neither chat bundle has a YouTube tool (src/edition.js hostedMcpOmits).
  // The Worker and the website keep it.
  ...typeof __CHAT_RESOURCE__ !== "undefined" ? [] : [tool({
    id: "youtube",
    mcpToolName: "youtube_transcript",
    name: "YouTube Transcript",
    fullName: "YouTube Transcript",
    art: "youtube",
    category: "Text",
    status: "live",
    path: "/youtube",
    model: "Public captions",
    size: "No model needed",
    // Runs no local model: no model_load events (docs/telemetry-reference.md#validation-and-limits).
    noModel: true,
    tagline: "Get a transcript from a YouTube link.",
    description: "Paste a YouTube link to search public captions, jump to a timestamp or save the transcript as text.",
    tags: ["youtube", "youtube transcript", "youtube captions", "video link", "timestamps"],
    examplePrompt: "Get the transcript of this YouTube video",
  })],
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
  // A privacy action is more specific than generic text and file format tags.
  [/\b(?:mask|obscure|black out|block(?:ed|ing)? out|anonymize)\b/g, " redact "],
  [/\b(?:remove|hide|cover)\s+(?:(?:my|our|their|the|a|an)\s+)?(?:address|names?|email|phone|sensitive|personal|private|account number)\b/g, " redact "],
  [/\baudio[\s-]*books?\b/g, " narrate chapters "],
  // Treat a filename like "interview.webm" as two searchable words.
  [/\.(mp3|m4a|wav|mp4|webm|mov|ogg|flac|pdf|txt|md|jpe?g|png|webp|csv|srt|vtt)\b/g, " $1"],
  [/\b(?:mp3|m4a|wav|mp4|webm|mov|ogg|flac)[\s-]+(?:in)?to[\s-]+(?:text|txt)\b/g, " stt "],
  [/\b(?:mp3|m4a|wav|mp4|webm|mov|ogg|flac)[\s-]+(?:in)?to[\s-]+(?:srt|vtt|webvtt)\b/g, " subtitles "],
  [/\b(?:pdf|md|markdown|txt)[\s-]+(?:in)?to[\s-]+(?:a\s+)?(?:wav|audio|speech)\b/g, " chapters "],
  [/\b(?:pdf|jpe?g|png|webp)[\s-]+(?:in)?to[\s-]+(?:text|txt)\b/g, " ocr "],
  [/\b(?:pdf|jpe?g|png|webp)[\s-]+(?:in)?to[\s-]+(?:csv|excel)\b/g, " spreadsheet "],
  [/\btext[\s-]*(?:in)?to[\s-]*(?:speech|audio|wav)\b/g, " tts "],
  [/\b(?:speech|audio|video)[\s-]*(?:in)?to[\s-]*(?:text|notes?)\b/g, " stt "],
  [/\bextract\s+(?:an?\s+)?(tables?|receipts?|invoices?)\b/g, " $1 "],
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
const visualOutcomes = {
  attention: /\b(?:heat ?map|attention|saliency|catch(?:es)? (?:the|my) eye|gaze|look first|highlight distracting areas)\b/,
  charts: /\b(?:charts?|figures?|graphs?|plots?|illustrations?|tables? as images)\b/,
  grab: /\b(?:grab (?:an? |one |that |the )?(?:item|object|anything)|magic touch|(?:tap|select|pick|lift|isolate).*?(?:object|item|subject|one thing)|tap to cut|thing i touch|transparent.*?from a tap)\b/,
  whiteboard: /\b(?:white ?board|straighten|perspective|deskew|board photo|board picture)\b/,
  takes: /\b(?:thumbs?[- ]up|good takes?|video takes?|gesture|take markers?|best takes?|marked takes?)\b/,
};
function visualIntent(phrase) {
  for (const id in visualOutcomes) {
    if (id === "takes" && /false starts?/.test(phrase)) continue;
    if (visualOutcomes[id].test(phrase)) return id;
  }
  return null;
}
const outcomes = {
  upscale: /\b(?:upscal\w*|super resolution|enlarge|sharpen|bigger|higher resolution|3x|low res(?:olution)?)\b/,
  cluster: /\b(?:clusters?|sort(?:ing)?|organi[sz]e|group(?:ing)?|themes?|by topic|similar ideas)\b/,
  voice: /\b(?:tts|voiceover|voice over|recording that says|read (?:\w+ ){0,3}aloud|speak|^say|hear (?:\w+ ){0,3}(?:sentence|paragraph|draft)|spoken version|reading (?:a|my|the|this)|(?:american|british) accent|listen to (?:\w+ ){0,3}pasted)\b/,
  trace: /\b(?:tracing|coloring|colouring|outline|stencil|line art)\b/,
  erase: /\b(?:inpaint|retouch|leash|eraser|erase (?!the background)|remove (?:a |the )?(?:distraction|object))\b/,
  compare: /\b(?:revisions?|versions|estimates?|what changed|diff)\b/,
  "client-check": /\b(?:wrong client|proposal|recipient|client names?)\b/,
  "fit-thread": /\b(?:thread|relevant messages|chat history)\b/,
  dumpling: /\b(?:dumpling|reaction gif|animated sticker)\b/,
  youtube: /\byoutube\b/,
  transcribe: /\b(?:stt|transcri\w*|dictat\w*|voicemail|into writing|write (?:out|down)|type up)\b/,
  redact: /\b(?:redact\w*|mask\w*|censor\w*|scrub|hide|obscure|cover|blur|black out|block(?:ed|ing)? out|anonym\w*)\b/,
  "clean-audio": /\b(?:denoise|noise|noisy|hiss\w*|buzz\w*|static|hum|humming|rumble|chatter|keyboard clicks|muffle\w*|clean up)\b/,
  cutout: /\b(?:transparent|erase (?:the )?(?:background|scene)|isolate(?! (?:the )?(?:speaker|voice|audio))|cutout|cut out|backdrop|remove (?:the )?background(?! noise))\b/,
  extract: /\b(?:ocr|digitize|selectable|(?:copy|extract|grab) (?:\w+ ){0,3}(?:words|text))\b/,
  spreadsheet: /\b(?:spreadsheet|csv|excel|sheets?|tabular|grid|columns|rows)\b/,
  caption: /\b(?:srt|(?:web)?vtt|subtitl\w*|caption\w*|words on (?:the )?screen)\b/,
  audiobook: /\b(?:chapters?|novel|audiobooks?|narrator|markdown)\b/,
  clip: /\b(?:trim\w*|snippets?|excerpts?|sound ?bites?|segment|portion|shorten|cut (?:\w+ ){0,3}(?:down|off|section|part|from)|find (?:\w+ ){0,2}(?:part|quote|moment)|keep (?:just|only))\b/,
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
  if (id === "voice" && notesToSpeech.test(phrase)) return 24;
  if (id === "audiobook" && /\.md\b.*\b(wav|audio|listen)\b/.test(phrase)) return 24;
  if (id === "upscale" && /\b(?:enlarge|upscal\w*|larger|super resolution)\b/.test(phrase)) return 26;
  if (id === "extract" && /\b(?:scans?|scanned)\b/.test(phrase) && /\b(?:plain text|get the text)\b/.test(phrase)) return 24;
  if (id === "trace" && /\b(?:colou?ring|tracing|outline|stencil|line art|drawing)\b/.test(phrase)) return 32;
  if (id === "erase" && /\b(?:brush (?:over|out)|leash|retouch|inpaint|blemish|(?:remove|erase|paint out) (?:\w+ ){0,3}(?:object|distraction|smudge))\b/.test(phrase)) return 28;
  if (id === "fit-thread" && /\b(?:thread|chat (?:history|context)|conversation|relevant messages)\b/.test(phrase)) return 30;
  if (id === "transcribe" && /\b(?:spoken words|speech|dialogue)\b/.test(phrase) &&
      /\b(?:video|mp4|webm|mov)\b/.test(phrase) && /\b(?:extract|copy|get|transcribe)\b/.test(phrase)) return 42;
  // Disambiguate by medium. "Transcribe" can refer to a scan, and
  // "transcript" may be how to find a clip rather than the desired result.
  // Editing pauses takes precedence over the generic request to trim a clip.
  if (id === "clean-audio" && /\b(?:shorten|shrink|trim|reduce|remove|cut|tighten) (?:\w+ ){0,3}(?:pauses?|silences?|gaps?|dead air)\b/.test(phrase)) return 30;
  if ((id === "extract" || id === "transcribe") && /\b(?:check|verify|confirm|compare) (?:\w+ ){0,3}(?:quotes?|quotations?)\b/.test(phrase)) {
    if (id === "extract" && /\b(?:documents?|pdfs?|scans?|scanned|screenshots?|images?|photos?|pages?)\b/.test(phrase)) return 22;
    if (id === "transcribe" && /\b(?:transcripts?|transcription|audio|recordings?|interviews?|meetings?|video|voice memo)\b/.test(phrase)) return 22;
  }
  if (id === "spreadsheet" && /\b(?:receipts?|invoices?)\b/.test(phrase) && /\btotals?\b/.test(phrase)) return 20;
  if (id === "transcribe" && /\b(?:audio|speech|recording|mp3|wav|m4a)\b/.test(phrase) &&
      /\b(?:extract|copy|get) (?:\w+ ){0,2}(?:text|words)\b/.test(phrase)) return 22;
  if (id === "clip" && /\b(?:trim|trimming|make a clip|save a clip|(?:find|save|clip|cut) (?:\w+ ){0,3}quotes?)\b/.test(phrase)) return 22;
  if (id === "extract" && /\b(?:printed|scan(?:ned)?|photo|pdf|screenshot)\b/.test(phrase) &&
      /\b(?:transcribe|copy(?! of)|type out|reading order)\b/.test(phrase)) return 19;
  if (id === "clean-audio" && /\b(?:reduce|turn down|cut down|soften|suppress|tone down)\b/.test(phrase) &&
      /\b(?:audio|sounds?|interview|podcast|background|recording|voice|speech)\b/.test(phrase)) return 18;
  if (id === "transcribe" && /\b(?:what (?:\w+ ){0,4}say|write down|word for word)\b/.test(phrase) &&
      /\b(?:audio|recording|video|voice|speaker)\b/.test(phrase)) return 20;
  if (outcomes[id]?.test(phrase)) return ["caption", "redact", "spreadsheet"].includes(id) ? 20 : 14;
  if (id === "audiobook" && /\b(?:pdf|book|ebook|textbook|pages)\b/.test(phrase) && /\b(?:read|hear|listen|narrat\w*|aloud)\b/.test(phrase)) return 18;
  if (id === "extract" && /\b(?:image|picture|scan|screenshot|photo|jpg|jpeg|png|pdf)\b/.test(phrase) && /\b(?:text|words|type|editable)\b/.test(phrase)) return 10;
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

function scoreTool({ entry, index, texts, wordsByInitial }, tokens, phrase) {
  let score = outcomeScore(entry.id, phrase);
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
  return { entry, index, score, firstHit };
}

/**
 * Search the drawer by plain keywords.
 * Blank queries return everything: live tools first, then the ones in the workshop.
 */
const NO_TOOL = Object.freeze({ id: "no-tool", message: "ToolDrawer can't help with this request." });
const NO_TERMS = Object.freeze({ scores: new Map(), evidence: new Set() });
// Weight of the job vocabulary in src/tools/search-terms.js against the keyword index.
const TERM_WEIGHT = 3;

/**
 * `jobTerms` is src/tools/search-terms.js, passed in by find_tool through
 * src/worker/find-tool-search.js. Browser bundles call without it, which keeps
 * the job vocabulary out of the self-contained chat panel and the home page.
 */
export function searchCatalog(query, scope, jobTerms) {
  const typed = typeof query === "string" ? query : "";
  // Read misspelled key terms as meant ("transcibe", "backgroud") before any matching.
  const raw = jobTerms ? normalize(typed).slice(0, 512).replace(/[a-z]+/g, jobTerms.correctWord) : typed;
  const phrase = normalize(raw);
  // Rank against the choices on screen so a hidden tool cannot set the threshold.
  const available = scope ? live.filter(t => scope[t.id]) : live;
  const base = { query: typed, totalLive: available.length, totalCatalog: scope ? available.length : TOOLS_CATALOG.length };

  // An exact MCP name identifies one drawer, even when its words match other tools.
  const exact = normalize(typed);
  const direct = available.find((entry) => entry.mcpToolName === exact || entry.name.toLowerCase() === exact ||
    entry.aliases.some((alias) => alias.toLowerCase() === exact));
  if (direct) return { ...base, liveMatches: [direct], upcomingMatches: [] };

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
  const preferred = workflowIntent(raw) || visualIntent(phrase);
  const index = scope ? searchIndex.filter(t => scope[t.entry.id]) : searchIndex;
  const { scores: terms, evidence } = jobTerms ? jobTerms.scoreTerms(raw) : NO_TERMS;
  const scored = index.map(tool => {
    const match = scoreTool(tool, tokens, phrase);
    if (tool.entry.id === preferred) match.score += 35;
    else if (tool.entry.workflow) match.score *= .5;
    match.score += TERM_WEIGHT * (terms.get(tool.entry.id) ?? 0);
    return match;
  });
  // A request of a few words where no tool shows any sign of its job, only
  // shared words like "photo" or "pdf", is a job ToolDrawer does not do.
  if (jobTerms && tokens.length >= 2 && !scored.some((r) => evidence.has(r.entry.id) || r.entry.id === preferred || outcomeScore(r.entry.id, phrase) > 0)) {
    return { ...base, liveMatches: [], upcomingMatches: [], boundary: { ...NO_TOOL, instead: [] } };
  }
  // Drop weak hits that only brushed a long description, relative to the best match.
  const top = Math.max(0, ...scored.map((r) => r.score));
  const floor = Math.max(2, top * (preferred ? 0.21 : 0.4));
  const rank = (status) =>
    scored
      .filter((r) => (status === "live" ? r.entry.status === "live" : r.entry.status !== "live"))
      .filter((r) => r.score > 0 && r.score >= floor)
      // Requests often lead with the action and describe the input later.
      .sort((a, b) => b.score - a.score || a.firstHit - b.firstHit || a.index - b.index)
      .map((r) => r.entry);

  const result = { ...base, liveMatches: rank("live"), upcomingMatches: rank("soon") };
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
function toolKeyIndex() {
  if (toolsByKey) return toolsByKey;
  toolsByKey = new Map();
  for (const t of TOOLS_CATALOG) {
    for (const key of [normalize(t.id), normalize(t.name), t.mcpToolName ? normalize(t.mcpToolName) : "", ...t.aliases.map(normalize)]) {
      if (key && !toolsByKey.has(key)) toolsByKey.set(key, t);
    }
  }
  return toolsByKey;
}

/** Find a tool by catalog id ("voice") or MCP tool name ("read_aloud"). */
export function getToolById(id) {
  const key = normalize(id);
  if (!key) return null;
  return toolKeyIndex().get(key) ?? null;
}
