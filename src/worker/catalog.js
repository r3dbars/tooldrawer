import { workflowIntent } from "../tools/workflow-intent.js";
import { DRAWERS } from "../tools/drawers.js";
// ToolDrawer brand and tool catalog.
// One source of truth for the landing page and the MCP find_tool showcase.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

export const BRAND = Object.freeze({
  name: "ToolDrawer",
  slogan: "Make voiceovers, clean up audio and edit photos without another subscription.",
  shortTagline: "Turn a script into a voiceover or a photo into a transparent PNG. Free on your device.",
  iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none" aria-hidden="true"><rect width="32" height="32" rx="7.5" fill="#5924E6"/><path fill="#3D13AE" d="M5 11h23l-1 6.5-6.3-.4L20 28l-1 2-7.2-.7L11 17l-6-.5z"/><path fill="#D7CDC8" d="m11.5 13.5 9 1v10.7L19 28l-7.5-1z"/><path fill="#F9F1E5" d="M11.5 14H19v14l-7.5-.5z"/><path fill="#FFFBF3" d="M4 8.5 6 4.8q.3-.6 1-.6L27 5.5q1 .1 1 1v6.4l-2 3.3z"/><path fill="#D8D0DD" d="m26 9 2-3v7l-2 3z"/><path fill="#F4ECDF" d="m4 8 22 1.4v6.2q0 .8-.8.7L5 15q-1-.1-1-1z"/><rect x="11" y="10.5" width="8" height="3.1" rx="1.55" fill="#FF5319" transform="rotate(3.5 15 12)"/></svg>`,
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
  return Object.freeze({ ...def, tags: Object.freeze([...def.tags, ...(SEARCH_ALIASES[def.id] ?? [])]) });
}

export const TOOLS_CATALOG = Object.freeze([
  tool({
    id: "voice",
    mcpToolName: "read_aloud",
    name: "Voice",
    art: "voice",
    fullName: "Kokoro Voice",
    category: "Audio",
    status: "live",
    path: "/voice",
    model: "Kokoro-82M",
    size: "92 / 326 MB",
    tagline: "Choose a voice and save a WAV.",
    description:
      "Kokoro-82M reads drafts, emails, and articles aloud in natural voices, right on your device. Handy for catching clunky sentences before you hit send.",
    tags: ["text to speech", "tts", "speech", "read", "aloud", "audio", "voice", "kokoro", "narrate", "wav", "voiceover", "speak", "reader"],
    examplePrompt: "Read my last draft aloud in a warm voice",
  }),
  tool({
    id: "transcribe",
    mcpToolName: "transcribe_audio",
    name: "Transcribe",
    art: "transcribe",
    fullName: "Audio Transcriber",
    category: "Audio",
    status: "live",
    path: "/transcribe",
    model: "Moonshine-Tiny",
    size: "~50 MB",
    tagline: "Transcribe audio or get YouTube captions.",
    description:
      "Transcribe a recording on your device with Moonshine-Tiny, or paste a YouTube link to search public captions and jump to a timestamp.",
    tags: ["youtube", "youtube transcript", "speech to text", "stt", "speech", "audio", "transcribe", "transcript", "voice", "memo", "mic", "mp3", "m4a", "wav", "moonshine", "dictation", "meeting", "recording", "microphone"],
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
  [/\b(?:speech|audio|video)[\s-]*to[\s-]*text\b/g, " stt "],
  [/\bextract\s+(?:an?\s+)?(tables?|receipts?|invoices?)\b/g, " $1 "],
  [/\bout[\s-]*loud\b/g, " aloud "],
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
// For example "fan noise in a voice memo" has both Voice and Transcribe tags.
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
  transcribe: /\b(?:youtube|stt|transcri\w*|dictat\w*|voicemail|into writing|write (?:out|down)|type up)\b/,
  redact: /\b(?:redact\w*|mask\w*|censor\w*|scrub|hide|obscure|cover|blur|black out|block(?:ed|ing)? out|anonym\w*)\b/,
  "clean-audio": /\b(?:denoise|noise|noisy|hiss\w*|buzz\w*|static|hum|humming|rumble|chatter|keyboard clicks|muffle\w*|clean up)\b/,
  cutout: /\b(?:transparent|erase (?:the )?(?:background|scene)|isolate(?! (?:the )?(?:speaker|voice|audio))|cutout|cut out|backdrop|remove (?:the )?background(?! noise))\b/,
  extract: /\b(?:ocr|digitize|selectable|(?:copy|extract|grab) (?:\w+ ){0,3}(?:words|text))\b/,
  spreadsheet: /\b(?:spreadsheet|csv|excel|sheets?|tabular|grid|columns|rows)\b/,
  caption: /\b(?:srt|(?:web)?vtt|subtitl\w*|caption\w*|words on (?:the )?screen)\b/,
  audiobook: /\b(?:chapters?|novel|audiobooks?|narrator|markdown)\b/,
  clip: /\b(?:trim\w*|snippets?|excerpts?|sound ?bites?|segment|portion|shorten|cut (?:\w+ ){0,3}(?:down|off|section|part|from)|find (?:\w+ ){0,2}(?:part|quote|moment)|keep (?:just|only))\b/,
};

function outcomeScore(id, phrase) {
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
  if (id === "clean-audio" && /\b(?:shorten|trim|reduce|remove|cut|tighten) (?:\w+ ){0,3}(?:pauses?|silences?|gaps?|dead air)\b/.test(phrase)) return 30;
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
export function searchCatalog(query) {
  const raw = typeof query === "string" ? query : "";
  const phrase = normalize(raw);
  const base = { query: raw, totalLive: live.length, totalCatalog: TOOLS_CATALOG.length };

  // An exact MCP name identifies one drawer, even when its words match other tools.
  const direct = live.find((entry) => entry.mcpToolName === phrase || entry.name.toLowerCase() === phrase);
  if (direct) return { ...base, liveMatches: [direct], upcomingMatches: [] };

  const tokens = [...new Set(tokenize(expandPhrases(raw)))].map((token) => ({ token, root: stem(token) }));
  // Blank, or only filler words like "tools" or "what do you have": show the whole drawer.
  if (!phrase || !tokens.length) {
    return { ...base, liveMatches: [...live], upcomingMatches: [...soon] };
  }

  searchIndex ??= TOOLS_CATALOG.map(indexTool);
  const preferred = workflowIntent(raw) || visualIntent(phrase);
  const scored = searchIndex.map(tool => {
    const match = scoreTool(tool, tokens, phrase);
    if (tool.entry.id === preferred) match.score += 35;
    else if (tool.entry.workflow) match.score *= .5;
    return match;
  });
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

  return { ...base, liveMatches: rank("live"), upcomingMatches: rank("soon") };
}

/** Find a tool by catalog id ("voice") or MCP tool name ("read_aloud"). */
export function getToolById(id) {
  const key = normalize(id);
  if (!key) return null;
  return (
    TOOLS_CATALOG.find(
      (t) => normalize(t.id) === key || normalize(t.name) === key || (t.mcpToolName && normalize(t.mcpToolName) === key)
    ) || null
  );
}
