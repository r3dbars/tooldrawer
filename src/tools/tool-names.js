// Other names people and agents use for a tool, and the tools ToolDrawer no
// longer has. Plain data with no imports, so the CLI can share it through
// scripts/sync-cli-shared.mjs. Matching ignores case, spaces, hyphens and underscores.

// By catalog id. With ids and call names, these are all the names a tool answers to on every surface.
export const OTHER_NAMES = {
  voice: [
    "speak", "tts", "text to speech", "read aloud", "voices", "say", "narrate", "narration", "voiceover", "speech", "kokoro",
  ],
  transcribe: [
    "stt", "speech to text", "transcribe audio", "audio transcriber", "transcript", "transcription", "dictate", "dictation", "subtitle", "subtitles", "moonshine",
  ],
  "clean-audio": [
    "clean up audio", "audio enhancer", "enhance audio", "enhance", "denoise", "noise reduction", "noise removal", "remove noise", "clean",
    "cleanup", "audio cleaner", "rnnoise",
  ],
  "add-captions": ["captions", "auto captions", "caption generator", "video captions", "caption video", "burn captions", "burn in captions"],
  "edit-video": [
    "remove fillers", "remove um", "remove ums",
    "remove fillers & pauses", "remove fillers and pauses", "video editor", "video editing", "transcript editor", "edit by transcript", "text based video editing", "filler word remover", "remove filler words",
  ],
  "reframe-video": [
    "auto reframe", "video reframer", "vertical video", "vertical video maker", "crop video", "crop to 9:16", "9:16 video", "horizontal to vertical", "landscape to portrait video",
  ],
  "find-moments": [
    "find video moments", "video search", "search video", "find scene", "find highlights", "highlight finder", "clip finder", "video moments", "best moments", "tinyclip",
  ],
  "identify-speakers": [
    "identify speakers", "speaker diarization", "diarize", "diarization", "who spoke when", "speaker labels", "label speakers", "separate speakers", "nemotron diarization",
  ],
  "remove-music": [
    "remove background music", "strip music", "remove soundtrack", "vocal isolation", "isolate voice", "separate vocals", "vocal extractor", "remove song", "scnet",
  ],
  cutout: [
    "background remover", "background removal", "remove background", "remove bg", "bg remover", "bg remove", "no bg",
  ],
  upscale: ["image upscaler", "photo upscaler", "upscaler", "upscale image", "enlarge", "super resolution"],
};

// Retired tools by id: the name people knew, the tool that does the nearest job, if any, and
// a sentence for another reading of the name.
const RETIRED = {
  attention: ["Attention Heatmap"],
  audiobook: ["Audiobook", "voice"],
  bleep: ["Bleep Audio"],
  "blur-faces": ["Blur Faces"],
  caption: ["Caption", "transcribe", "To show the words on a video, use Add Captions."],
  charts: ["Pull the Charts"],
  "clean-contacts": ["Clean Contacts"],
  "client-check": ["Wrong Client Check"],
  clip: ["Clip"],
  "clip-proof": ["Clip the Proof"],
  cluster: ["Note Sorter"],
  compare: ["What Changed?"],
  "compare-estimates": ["Compare Estimates"],
  "convert-image": ["Convert Image"],
  "depth-pop": ["3D Photo Pop"],
  dumpling: ["Dumpling Double"],
  "edit-audio": ["Edit by Words"],
  erase: ["Erase a Distraction"],
  extract: ["Extract"],
  feedback: ["Feedback Themes"],
  "fill-forms": ["Fill Forms"],
  "find-screenshot": ["Find a Screenshot"],
  "find-sound": ["Find a Sound"],
  "find-source": ["Find the Source"],
  "fit-thread": ["Fit This Thread"],
  grab: ["Grab Anything", "cutout"],
  handwriting: ["Read Handwriting"],
  "image-info": ["Image Info"],
  "listening-queue": ["Listening Queue"],
  "missing-receipts": ["Missing Receipts"],
  ocr: ["Extract Text"],
  "private-copy": ["Private Copy"],
  "product-photos": ["Product Photos", "cutout"],
  redact: ["Redact"],
  "searchable-pdf": ["Searchable PDF"],
  "speaker-turns": ["Who Said What"],
  "split-song": ["Split Any Song"],
  spreadsheet: ["Spreadsheet"],
  "support-ticket": ["Support Ticket"],
  takes: ["Keep That Take"],
  trace: ["Trace My Toy"],
  "translate-subtitles": ["Translate Subtitles"],
  whiteboard: ["Whiteboard Rescue"],
  youtube: ["YouTube Transcript"],
};

// What the nearest tool makes, so nobody takes it for the retired one.
const NEAREST = {
  voice: "Text to Speech reads pasted text aloud and saves a WAV.",
  transcribe: "Speech to Text turns a recording into text, and its command line version can save SRT or VTT.",
  cutout: "Background Remover saves a photo's main subject as a PNG.",
};

export const fold = (name) => String(name ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");

let others, retired;

/** The catalog id someone means by another name for a live tool, such as "tts", or null. */
export function toolIdForName(name) {
  others ??= new Map(Object.entries(OTHER_NAMES).flatMap(([id, names]) => names.map((n) => [fold(n), id])));
  return others.get(fold(name)) ?? null;
}

/** { message, nearest } for a tool ToolDrawer no longer has, by id, call name or title, or null. `nearest` is a catalog id or null. */
export function retiredTool(name) {
  retired ??= new Map(Object.entries(RETIRED).flatMap(([id, entry]) => [[fold(id), entry], [fold(entry[0]), entry]]));
  const entry = retired.get(fold(name));
  if (!entry) return null;
  const [title, nearest = null, other] = entry;
  return { message: [`ToolDrawer no longer has ${title}.`, other, NEAREST[nearest]].filter(Boolean).join(" "), nearest };
}
