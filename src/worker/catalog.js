import { DRAWERS } from "../tools/drawers.js";
// ToolDrawer brand and tool catalog.
// One source of truth for the landing page and the MCP find_tool showcase.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

export const BRAND = Object.freeze({
  name: "ToolDrawer",
  slogan: "Your AI is the brain. ToolDrawer is the hands.",
  shortTagline: "Tiny AI tools that run on your own device. Free, private, no sign-up.",
  // Match the vermilion drawer and metal label pulls in the product artwork.
  iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none" aria-hidden="true"><path d="M2 5Q2 4 4 3L9 1.5h14L28 3q2 1 2 2v23q0 2-2 2H4q-2 0-2-2Z" fill="#141413"/><rect x="5" y="18" width="22" height="9" rx="1.6" fill="#fa500f"/><path stroke="#fff" opacity=".4" d="M5 6h22M5 12h22"/><path stroke="white" stroke-width="2" stroke-linecap="round" d="M13 7.5h6M13 13.5h6M13 21h6"/></svg>`,
});

const SEARCH_ALIASES = {
  voice: ["script", "narration", "voice over", "speech synthesis"],
  transcribe: ["transcription", "timestamps", "mp4", "webm", "mov", "ogg", "flac"],
  redact: ["block out", "censor", "obscure", "account number", "address", "confidential", "pdf", "name"],
  "clean-audio": ["hum", "buzz", "fan", "rumble", "cleanup"],
  cutout: ["backdrop", "sticker", "headshot", "jpg", "jpeg", "webp"],
  extract: ["digitize", "printed", "selectable", "txt"],
  spreadsheet: ["google sheets", "cells", "line items", "tabular", "totals"],
  caption: ["subtitle track", "dialogue", "subtitling", "hardcode"],
  audiobook: ["md", "txt", "narrator"],
  clip: ["segment", "highlight", "sound bite", "portion"],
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
    tagline: "Turn text into natural speech.",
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
    tagline: "Turn recordings into text.",
    description:
      "Moonshine-Tiny transcribes MP3, M4A, WAV, and video clips, or a live mic recording, 100% on your device. Your audio is never uploaded anywhere.",
    tags: ["speech to text", "stt", "speech", "audio", "transcribe", "transcript", "voice", "memo", "mic", "mp3", "m4a", "wav", "moonshine", "dictation", "meeting", "recording", "microphone"],
    examplePrompt: "Open ToolDrawer so I can transcribe this voice memo privately",
  }),
  ...DRAWERS.map(tool),
  tool({
    id: "upscale",
    mcpToolName: null,
    name: "Upscale",
    fullName: "Photo Upscaler",
    category: "Images",
    status: "soon",
    path: null,
    model: "Real-ESRGAN Tiny",
    size: "~30 MB",
    tagline: "Makes small, blurry photos big and crisp again.",
    description:
      "A tiny Real-ESRGAN model sharpens and enlarges low-res images locally, with no upload and no watermark.",
    tags: ["upscale", "sharpen", "enhance", "photo", "image", "resolution", "crisp"],
    examplePrompt: "Make this old photo bigger and sharper",
  }),
  tool({
    id: "cluster",
    mcpToolName: null,
    name: "Sort",
    fullName: "Note Sorter",
    category: "Text",
    status: "soon",
    path: null,
    model: "MiniLM Embeddings",
    size: "~25 MB",
    tagline: "Sorts a messy pile of notes into tidy groups by meaning.",
    description:
      "MiniLM embeddings group and search your notes by what they mean, not just the words they use, entirely on your device.",
    tags: ["embeddings", "search", "cluster", "sort", "group", "notes", "semantic", "similarity"],
    examplePrompt: "Group these meeting notes by topic",
  }),
]);

// Little filler words that should never decide a match.
const STOPWORDS = new Set([
  "a", "an", "and", "any", "are", "can", "do", "does", "for", "from", "get", "have", "help",
  "i", "in", "is", "it", "me", "my", "of", "on", "or", "please", "so", "some", "something",
  "that", "the", "this", "to", "tool", "tools", "tooldrawer", "with", "you", "your", "want",
  "need", "there", "what", "which", "who", "how", "into", "out", "up", "be", "has", "got",
]);

function normalize(value) {
  return String(value ?? "").toLowerCase().trim();
}

// Everyday phrases people type, mapped to the words the catalog uses.
const PHRASES = [
  // A privacy action is more specific than generic text and file format tags.
  [/\b(?:mask|obscure|black out|block out|anonymize)\b/g, " redact "],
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
  [/\bbackground[\s-]+noise\b/g, " denoise "],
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

// Loose word match: exact, same stem, or one word is a prefix of the other.
function wordMatches(word, token) {
  if (word === token) return true;
  if (token.length >= 3 && word.startsWith(token)) return true;
  if (word.length >= 4 && token.startsWith(word)) return true;
  const a = stem(word);
  const b = stem(token);
  return a.length >= 4 && a === b;
}

function scoreTool(entry, tokens, phrase) {
  const fields = [
    { text: entry.id, weight: 6 },
    { text: entry.name, weight: 6 },
    { text: entry.fullName, weight: 5 },
    { text: entry.mcpToolName || "", weight: 5 },
    { text: entry.tags.join(" "), weight: 4 },
    { text: entry.category, weight: 3 },
    { text: entry.model, weight: 3 },
    { text: entry.tagline, weight: 2 },
    { text: entry.description, weight: 1 },
  ].map((f) => ({ weight: f.weight, text: normalize(f.text), words: tokenize(f.text) }));

  let score = 0;
  let hits = 0;
  let firstHit = Infinity;
  for (const [index, token] of tokens.entries()) {
    let best = 0;
    for (const f of fields) {
      if (f.words.some((w) => wordMatches(w, token))) {
        best = Math.max(best, f.weight);
      }
    }
    if (best > 0) {
      if (!hits) firstHit = index;
      hits += 1;
      score += best;
    }
  }
  if (phrase && phrase.length >= 3) {
    // Match at a word boundary so "read" does not promote "spreadsheet".
    if (fields.some((f) => f.text.startsWith(phrase) || f.text.includes(" " + phrase))) score += 4;
  }
  // Reward tools that match more of the request.
  if (tokens.length > 1 && hits === tokens.length) score += 3;
  return { score, firstHit };
}

/**
 * Search the drawer by plain keywords.
 * Blank queries return everything: live tools first, then the ones in the workshop.
 */
export function searchCatalog(query) {
  const raw = typeof query === "string" ? query : "";
  const phrase = normalize(raw);
  const live = TOOLS_CATALOG.filter((t) => t.status === "live");
  const soon = TOOLS_CATALOG.filter((t) => t.status !== "live");
  const base = { query: raw, totalLive: live.length, totalCatalog: TOOLS_CATALOG.length };

  // An exact MCP name identifies one drawer, even when its words match other tools.
  const direct = live.find((entry) => entry.mcpToolName === phrase);
  if (direct) return { ...base, liveMatches: [direct], upcomingMatches: [] };

  const tokens = [...new Set(tokenize(expandPhrases(raw)))];
  // Blank, or only filler words like "tools" or "what do you have": show the whole drawer.
  if (!phrase || !tokens.length) {
    return { ...base, liveMatches: [...live], upcomingMatches: [...soon] };
  }

  const scored = TOOLS_CATALOG.map((entry, index) => ({
    entry,
    index,
    ...scoreTool(entry, tokens, phrase),
  }));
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

  return { ...base, liveMatches: rank("live"), upcomingMatches: rank("soon") };
}

/** Find a tool by catalog id ("voice") or MCP tool name ("read_aloud"). */
export function getToolById(id) {
  const key = normalize(id);
  if (!key) return null;
  return (
    TOOLS_CATALOG.find(
      (t) => normalize(t.id) === key || (t.mcpToolName && normalize(t.mcpToolName) === key)
    ) || null
  );
}
