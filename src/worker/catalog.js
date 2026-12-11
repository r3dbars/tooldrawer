// ToolDrawer brand and tool catalog.
// One source of truth for the landing page and the MCP find_tool showcase.
// Writing rule: plain words, short sentences, and no em dashes anywhere.

export const BRAND = Object.freeze({
  name: "ToolDrawer",
  slogan: "Your AI is the brain. ToolDrawer is the hands.",
  shortTagline: "Tiny AI tools that run on your own device. Free, private, no sign-up.",
  // Open drawer with a tactile handle and a little orange tool peeking out.
  // Built on a 32 unit grid with chunky shapes so it stays crisp at 18px and 64px.
  iconSvg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" width="32" height="32" fill="none" role="img" aria-label="ToolDrawer"><rect x="4.5" y="4" width="23" height="18" rx="4" fill="#161513"/><rect x="9.5" y="9.6" width="7.5" height="2.6" rx="1.3" transform="rotate(-14 13.25 10.9)" fill="#faf8f4"/><circle cx="21.6" cy="12.4" r="3.3" fill="#f2542d"/><rect x="2.6" y="15" width="26.8" height="13.4" rx="3.8" fill="#ffffff" stroke="#161513" stroke-width="2.2"/><rect x="11.4" y="19.9" width="9.2" height="3" rx="1.5" fill="#161513"/></svg>`,
});

function tool(def) {
  return Object.freeze({ ...def, tags: Object.freeze([...def.tags]) });
}

export const TOOLS_CATALOG = Object.freeze([
  tool({
    id: "voice",
    mcpToolName: "read_aloud",
    name: "Voice",
    fullName: "Kokoro Voice",
    category: "Audio",
    status: "live",
    path: "/voice",
    model: "Kokoro-82M",
    size: "~92 MB",
    tagline: "Reads your words out loud, so you can hear what you actually wrote.",
    description:
      "Kokoro-82M reads drafts, emails, and articles aloud in natural voices, right on your device. Handy for catching clunky sentences before you hit send.",
    tags: ["tts", "speech", "read", "aloud", "audio", "voice", "kokoro", "narrate", "wav"],
    examplePrompt: "Read my last draft aloud in a warm voice",
  }),
  tool({
    id: "transcribe",
    mcpToolName: "transcribe_audio",
    name: "Transcribe",
    fullName: "Audio Transcriber",
    category: "Audio",
    status: "live",
    path: "/transcribe",
    model: "Moonshine-Tiny",
    size: "~50 MB",
    tagline: "Turns voice memos into text without them ever leaving your laptop.",
    description:
      "Moonshine-Tiny transcribes MP3, M4A, WAV, and video clips, or a live mic recording, 100% on your device. Your audio is never uploaded anywhere.",
    tags: ["stt", "speech", "audio", "transcribe", "transcript", "voice", "memo", "mic", "mp3", "m4a", "wav", "moonshine"],
    examplePrompt: "Open ToolDrawer so I can transcribe this voice memo privately",
  }),
  tool({
    id: "cutout",
    mcpToolName: null,
    name: "Cutout",
    fullName: "Background Cutout",
    category: "Images",
    status: "soon",
    path: null,
    model: "RMBG / MODNet",
    size: "~35 MB",
    tagline: "Snips the background off any photo. Clean PNG, no upload.",
    description:
      "A tiny segmentation model lifts the subject out of a photo and hands you a transparent PNG, all on your device.",
    tags: ["background", "remove", "cutout", "png", "transparent", "image", "photo"],
    examplePrompt: "Cut the background out of this product photo",
  }),
  tool({
    id: "ocr",
    mcpToolName: null,
    name: "OCR",
    fullName: "Screenshot OCR",
    category: "Text",
    status: "soon",
    path: null,
    model: "Local OCR",
    size: "~25 MB",
    tagline: "Pulls the words out of screenshots, receipts, and scans.",
    description:
      "Point it at a screenshot, receipt, or scanned page and get plain, copyable text back without sending the image anywhere.",
    tags: ["ocr", "screenshot", "text", "pdf", "receipt", "image", "extract", "scan"],
    examplePrompt: "Grab the text from this screenshot",
  }),
  tool({
    id: "scrub",
    mcpToolName: null,
    name: "Scrub",
    fullName: "Privacy Scrubber",
    category: "Privacy",
    status: "soon",
    path: null,
    model: "Tiny NER",
    size: "~30 MB",
    tagline: "Blacks out names, emails, and phone numbers before you share.",
    description:
      "A small entity model finds personal details in your text and redacts them locally, so you can paste the clean version anywhere.",
    tags: ["pii", "redact", "scrub", "privacy", "email", "phone", "ssn", "anonymize", "clean"],
    examplePrompt: "Scrub the personal details out of this email thread",
  }),
  tool({
    id: "denoise",
    mcpToolName: null,
    name: "Clean",
    fullName: "Voice Cleaner",
    category: "Audio",
    status: "soon",
    path: null,
    model: "Audio Denoiser",
    size: "~20 MB",
    tagline: "Hushes the hum, the fans, and the street noise in a recording.",
    description:
      "Cleans background noise out of voice recordings and podcasts so the voice sits up front, all processed on your device.",
    tags: ["clean", "denoise", "noise", "audio", "podcast", "voice", "mic", "isolate"],
    examplePrompt: "Clean up the background noise in this recording",
  }),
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
  [/\btext[\s-]*to[\s-]*speech\b/g, " tts "],
  [/\bspeech[\s-]*to[\s-]*text\b/g, " stt "],
  [/\bout[\s-]*loud\b/g, " aloud "],
  [/\bvoice[\s-]*notes?\b/g, " memo "],
  [/\bno[\s-]*background\b/g, " cutout "],
];

function expandPhrases(text) {
  let out = ` ${normalize(text)} `;
  for (const [pattern, replacement] of PHRASES) out = out.replace(pattern, replacement);
  return out.trim();
}

function tokenize(query) {
  return normalize(query)
    .split(/[^a-z0-9+.#-]+/)
    .map((t) => t.replace(/^[.#-]+|[.#-]+$/g, ""))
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
  for (const token of tokens) {
    let best = 0;
    for (const f of fields) {
      if (f.words.some((w) => wordMatches(w, token)) || (token.length >= 4 && f.text.includes(token))) {
        best = Math.max(best, f.weight);
      }
    }
    if (best > 0) {
      hits += 1;
      score += best;
    }
  }
  if (phrase && phrase.length >= 3) {
    if (fields.some((f) => f.text.includes(phrase))) score += 4;
  }
  // Reward tools that match more of the request.
  if (tokens.length > 1 && hits === tokens.length) score += 3;
  return score;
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

  const tokens = tokenize(expandPhrases(raw));
  // Blank, or only filler words like "tools" or "what do you have": show the whole drawer.
  if (!phrase || !tokens.length) {
    return { ...base, liveMatches: [...live], upcomingMatches: [...soon] };
  }

  const scored = TOOLS_CATALOG.map((entry, index) => ({
    entry,
    index,
    score: scoreTool(entry, tokens, phrase),
  }));
  // Drop weak hits that only brushed a long description, relative to the best match.
  const top = Math.max(0, ...scored.map((r) => r.score));
  const floor = Math.max(2, top * 0.4);
  const rank = (status) =>
    scored
      .filter((r) => (status === "live" ? r.entry.status === "live" : r.entry.status !== "live"))
      .filter((r) => r.score > 0 && r.score >= floor)
      .sort((a, b) => b.score - a.score || a.index - b.index)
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
