// Read ToolDrawer's live and retired tool inventory directly from the repository
// so overlap detection never drifts from the current branch.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(fileURLToPath(new URL("../../../..", import.meta.url)));

function normalizeText(value) {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function tokenize(value) {
  const stop = new Set([
    "a", "an", "and", "or", "the", "of", "to", "in", "on", "for", "from", "with", "by", "at",
    "as", "is", "it", "its", "be", "that", "this", "into", "up", "my", "your", "our", "any",
    "one", "two", "can", "file", "files", "model", "models", "local", "tool", "tools", "free",
    "device", "browser", "save", "saved", "use", "using", "based", "open", "source", "ai", "ml",
    "onnx", "wasm", "webgpu", "cpu", "gpu", "nano", "tiny", "small", "mini", "base", "large",
  ]);
  return [...new Set(normalizeText(value).split(/\s+/).filter(w => w.length >= 3 && !stop.has(w)))];
}

// Parse RETIRED from src/tools/tool-names.js (it is not exported directly, only retiredTool() is).
export function parseRetiredTools(source) {
  const block = /const\s+RETIRED\s*=\s*\{([\s\S]*?)\n\};/.exec(source);
  if (!block) return [];
  const entries = [];
  const lineRe = /^\s*(?:"([^"]+)"|([a-zA-Z0-9_-]+))\s*:\s*\[([^\]]+)\]/gm;
  for (const match of block[1].matchAll(lineRe)) {
    const id = match[1] || match[2];
    const strings = [...match[3].matchAll(/"([^"]*)"/g)].map(m => m[1]);
    const [title = id, nearest = null, note = null] = strings;
    entries.push({
      id,
      title,
      nearest,
      note,
      terms: [...new Set([id, id.replaceAll("-", " "), title].map(normalizeText).filter(Boolean))],
      tokens: tokenize(`${id.replaceAll("-", " ")} ${title}`),
    });
  }
  return entries;
}

// Concept clusters tied to live and retired tools so overlap catches semantic matches
// (e.g. "speech-to-text" -> transcribe, "vocal separation" -> remove-music, "matting" -> cutout).
const LIVE_CONCEPTS = {
  voice: ["text to speech", "tts", "speech synthesis", "voice synthesis", "read aloud", "kokoro", "kitten tts", "piper tts", "vits tts"],
  transcribe: ["speech to text", "automatic speech recognition", "whisper", "moonshine", "transcribe audio", "transcription", "stt"],
  "clean-audio": ["noise suppression", "audio denoise", "denoiser", "rnnoise", "deepfilternet", "background noise removal", "remove noise"],
  cutout: ["background removal", "remove background", "image matting", "salient object", "foreground segmentation", "birefnet", "rmbg", "ormbg", "u2net", "modnet", "transparent background"],
  upscale: ["super resolution", "image upscaling", "photo upscaler", "esrgan", "realesrgan", "swinir", "espcn", "4x upscale", "2x upscale"],
  "edit-video": ["filler word", "remove fillers", "transcript video edit", "silence removal video", "remove pauses"],
  "add-captions": ["burn captions", "video captions", "karaoke subtitles", "auto captions"],
  "reframe-video": ["active speaker", "auto reframe", "vertical video crop", "9 16 crop", "speaker tracking crop"],
  "find-moments": ["video moment retrieval", "video highlight", "text video search", "scene search", "tinyclip", "clip video search"],
  "identify-speakers": ["speaker diarization", "diarize", "who spoke when", "speaker segmentation", "pyannote", "sortformer", "nemotron diarization"],
  "remove-music": ["music source separation", "vocal isolation", "vocal extraction", "separate vocals", "demucs", "scnet", "spleeter", "stem separation", "karaoke extraction"],
};

const RETIRED_CONCEPTS = {
  extract: ["extract text", "extract words", "copy text from", "text extraction", "tesseract"],
  ocr: ["optical character recognition", "text recognition", "text extraction", "paddleocr", "rapidocr", "trocr", "easyocr", "surya ocr", "doctr", "tesseract"],
  handwriting: ["handwriting recognition", "handwritten text", "htr", "iam handwriting"],
  "blur-faces": ["face blur", "blur faces", "face anonymization", "anonymize faces", "face redaction"],
  "depth-pop": ["monocular depth", "depth estimation", "depth anything", "depth map", "midas depth", "marigold depth"],
  erase: ["object removal", "inpainting", "lama inpainting", "erase object", "magic eraser"],
  "split-song": ["stem separation", "four stem", "drums bass vocals", "split song", "music separation"],
  "find-sound": ["audio tagging", "sound event detection", "acoustic event", "audioset", "clap audio", "panns"],
  whiteboard: ["whiteboard", "document scan", "dewarp", "document enhancement", "shadow removal document"],
  redact: ["pii redaction", "redact text", "personal information detection", "presidio", "named entity redaction"],
  "translate-subtitles": ["subtitle translation", "translate subtitles", "srt translation", "machine translation"],
  "searchable-pdf": ["searchable pdf", "pdf ocr", "document ocr"],
  "speaker-turns": ["speaker diarization", "speaker turns", "who said what"],
  charts: ["chart extraction", "chart to table", "deplot", "unichart", "plot digitizer"],
  "fill-forms": ["form parsing", "form understanding", "key value extraction", "funsd", "donut form"],
  bleep: ["profanity bleep", "censor audio", "bleep words"],
  attention: ["saliency map", "attention heatmap", "gaze prediction", "visual saliency"],
  "convert-image": ["image format conversion", "convert heic", "convert webp"],
};

export async function loadRepoInventory(repoRoot = REPO_ROOT) {
  const drawersUrl = pathToFileURL(resolve(repoRoot, "src/tools/drawers.js")).href;
  const namesUrl = pathToFileURL(resolve(repoRoot, "src/tools/tool-names.js")).href;
  const [{ DRAWERS, FORMER_NAMES, DOWNLOAD_SIZE }, { OTHER_NAMES }] = await Promise.all([
    import(drawersUrl),
    import(namesUrl),
  ]);

  const toolNamesSrc = readFileSync(resolve(repoRoot, "src/tools/tool-names.js"), "utf8");
  const guidesSrc = readFileSync(resolve(repoRoot, "src/guides.js"), "utf8");
  const modelFiles = JSON.parse(readFileSync(resolve(repoRoot, "src/tools/model-files.json"), "utf8"));
  const retired = parseRetiredTools(toolNamesSrc).map(entry => ({
    ...entry,
    concepts: RETIRED_CONCEPTS[entry.id] ?? [],
  }));

  // Extract sub-model names mentioned in each entry's modelNote inside src/guides.js without crossing entry boundaries.
  const guideSubmodels = new Map();
  const guidesBody = /export\s+const\s+guides\s*=\s*\{([\s\S]*?)\n\};/.exec(guidesSrc)?.[1] ?? "";
  for (const chunk of guidesBody.split(/\n  (?=(?:"[a-z0-9-]+"|[a-z0-9-]+)\s*:\s*\{)/)) {
    const idMatch = /^\s*(?:"([a-z0-9-]+)"|([a-z0-9-]+))\s*:\s*\{/.exec(chunk);
    const noteMatch = /modelNote:\s*"([^"]+)"/.exec(chunk);
    if (!idMatch || !noteMatch) continue;
    const id = idMatch[1] || idMatch[2];
    const note = noteMatch[1];
    const found = [];
    for (const known of ["Silero VAD", "FireRedVAD", "CED-Tiny", "MarbleNet", "pyannote", "LeanScene", "YuNet", "D-FINE Nano", "LR-ASD", "TinyCLIP", "SCNet", "Nemotron-3-Diarization", "Kitten TTS"]) {
      if (note.toLowerCase().includes(known.toLowerCase())) found.push(known.toLowerCase());
    }
    if (found.length) guideSubmodels.set(id, found);
  }

  const drawerMap = new Map(DRAWERS.map(d => [d.id, d]));
  const liveIds = ["voice", "transcribe", ...DRAWERS.map(d => d.id)];
  const live = liveIds.map(id => {
    const d = drawerMap.get(id);
    const name = id === "voice" ? "Text to Speech" : id === "transcribe" ? "Speech to Text" : d.name;
    const category = id === "voice" || id === "transcribe" ? "audio" : d.category.toLowerCase();
    const model = id === "voice" ? "Kokoro 82M, Kitten TTS Nano" : id === "transcribe" ? "Moonshine Tiny" : d.model;
    const tagline = id === "voice"
      ? "Read text aloud in a natural voice and save a WAV."
      : id === "transcribe"
        ? "Turn an English recording into a transcript or timed subtitles."
        : d.tagline;
    const aliases = [...(OTHER_NAMES[id] ?? []), ...(FORMER_NAMES[id] ?? [])];
    const shippedSubmodels = [
      ...String(model ?? "").split(",").map(s => normalizeText(s)).filter(s => s.length >= 4),
      ...(guideSubmodels.get(id) ?? []).map(normalizeText),
    ];
    const terms = [...new Set([id, id.replaceAll("-", " "), name, model, ...aliases, ...shippedSubmodels].map(normalizeText).filter(Boolean))];
    return {
      id,
      name,
      category,
      model,
      tagline,
      size: DOWNLOAD_SIZE[id] ?? null,
      aliases,
      concepts: [...new Set([...(LIVE_CONCEPTS[id] ?? []), ...shippedSubmodels])],
      terms,
      tokens: tokenize(`${id.replaceAll("-", " ")} ${name} ${tagline} ${aliases.join(" ")}`),
    };
  });

  const pinnedModels = Object.entries(modelFiles).map(([repo, entry]) => ({
    repo,
    revision: entry.revision ?? null,
    npm: entry.npm ?? null,
    files: Object.keys(entry.files ?? {}),
  }));

  return { repoRoot, live, retired, pinnedModels };
}

function phraseHit(haystack, phrase) {
  const norm = normalizeText(phrase);
  if (!norm || norm.length < 3) return false;
  return (` ${haystack} `).includes(` ${norm} `);
}

export function detectOverlap(candidate, inventory) {
  const textParts = [
    candidate.id,
    candidate.title,
    candidate.task,
    candidate.summary,
    candidate.inferredJob,
    ...(candidate.tags ?? []),
    ...(candidate.topics ?? []),
  ].filter(Boolean);
  const haystack = normalizeText(textParts.join(" "));
  const candTokens = new Set(tokenize(haystack));

  const liveMatches = [];
  for (const tool of inventory.live) {
    const matched = [];
    for (const concept of tool.concepts) {
      if (phraseHit(haystack, concept)) matched.push(concept);
    }
    if (phraseHit(haystack, tool.name)) matched.push(tool.name.toLowerCase());
    if (candidate.hfId && inventory.pinnedModels.some(m => candidate.hfId.toLowerCase().includes(m.repo.toLowerCase()))) {
      if (tool.terms.some(t => candidate.hfId.toLowerCase().includes(t.replaceAll(" ", "")))) {
        matched.push("pinned-model-match");
      }
    }
    const overlapTokens = tool.tokens.filter(t => candTokens.has(t));
    if (matched.length || overlapTokens.length >= 4) {
      liveMatches.push({
        id: tool.id,
        name: tool.name,
        strength: matched.length ? "direct" : "partial",
        matched: [...new Set([...matched, ...overlapTokens.slice(0, 4)])],
      });
    }
  }

  const retiredMatches = [];
  for (const tool of inventory.retired) {
    const matched = [];
    for (const concept of tool.concepts) {
      if (phraseHit(haystack, concept)) matched.push(concept);
    }
    // Extract was an OCR tool. The verb alone also describes unrelated jobs.
    if (tool.id !== "extract" && tool.title.length >= 6 && phraseHit(haystack, tool.title)) matched.push(tool.title.toLowerCase());
    if (matched.length) {
      retiredMatches.push({
        id: tool.id,
        title: tool.title,
        nearestLive: tool.nearest,
        matched: [...new Set(matched)],
      });
    }
  }

  const directLive = liveMatches.filter(m => m.strength === "direct");
  const status = directLive.length
    ? "existing-overlap"
    : retiredMatches.length
      ? "retired-overlap"
      : liveMatches.length
        ? "adjacent-live"
        : "none";

  return {
    status,
    liveMatches,
    retiredMatches,
    note: status === "existing-overlap"
      ? `Overlaps live tool(s): ${directLive.map(m => `${m.name} (${m.id})`).join(", ")}. Treat as potential engine upgrade, not a duplicate new tool.`
      : status === "retired-overlap"
        ? `Overlaps retired tool(s): ${retiredMatches.map(m => `${m.title} (${m.id})`).join(", ")}. Check git history for retirement reason before rebuilding.`
        : status === "adjacent-live"
          ? `Adjacent to live tool(s): ${liveMatches.map(m => m.id).join(", ")}. Verify the job boundary stays distinct.`
          : "No direct overlap with live or retired ToolDrawer tools.",
  };
}
