// One parity case per tool that runs on two or more surfaces (scripts/parity/inventory.mjs).
// tests/parity.test.mjs fails when a tool's surfaces and its case's surfaces differ, so a tool
// that gains a surface needs a case here before `npm run check` passes again.
//
// Each case names the surfaces it runs on, its input and the kind of output it compares:
//   wav    the saved audio: same sample rate and length, then sample differences
//   png    the saved picture: same size, then pixel and alpha differences
//   text   the saved or returned text: exact after trimming, then word and character errors
//   file   any saved file (generic sample cases): bytes, then by type as above
// Text inputs are written here. Binary inputs are built at run time (scripts/parity/inputs.mjs).
// All names, addresses and numbers are fictional.

export const VOICE_TEXT = "The green train leaves the station at noon.";
export const REDACT_TEXT = "Send the lease to Corwin Ashdale at corwin.ashdale@example.org or 415-555-0186.";
export const VIDEO_URL = "https://youtu.be/Parity00001";
export const CAPTIONS = "0:00\nWelcome to the harbor tour.\n0:04\nThe ferry leaves at noon.\n0:09\nBring a warm coat for the deck.";

const four = ["web", "panel", "cli", "local-mcp"];
// Also in the directory edition, the focused build with its own UI.
const five = ["web", "panel", "directory", "cli", "local-mcp"];
const pkg = ["cli", "local-mcp"];
const page = ["web", "panel"];
const pageAndDirectory = ["web", "panel", "directory"];

// Tools whose four surfaces each get the same input. `cli` and `mcp` build the package call
// from the input path or text and the output path; `pick` reads the text result from its JSON.
export const DEEP_CASES = {
  voice: {
    // Two Kokoro engines render the same words with slightly different timing, so the words
    // heard in each WAV are compared too (Speech to Text in the package).
    surfaces: four, output: "wav", input: { text: VOICE_TEXT }, heard: true,
    cli: ({ out }) => ["speak", VOICE_TEXT, "--voice", "af_heart", "-o", out],
    mcp: ({ out }) => ["speak", { text: VOICE_TEXT, voice: "af_heart", outputPath: out }],
  },
  transcribe: {
    surfaces: five, output: "text", input: { file: "transcribe.wav" },
    cli: ({ input }) => ["transcribe", input],
    mcp: ({ input }) => ["transcribe", { inputPath: input }],
    pick: json => json.text,
  },
  "clean-audio": {
    surfaces: four, output: "wav", input: { file: "clean-audio.wav" },
    cli: ({ input, out }) => ["clean-audio", input, "-o", out],
    mcp: ({ input, out }) => ["clean_audio", { inputPath: input, outputPath: out }],
  },
  cutout: {
    surfaces: four, output: "png", input: { file: "cutout.png" },
    cli: ({ input, out }) => ["cutout", input, "-o", out],
    mcp: ({ input, out }) => ["cutout", { inputPath: input, outputPath: out }],
  },
  upscale: {
    surfaces: four, output: "png", input: { file: "upscale.png" },
    cli: ({ input, out }) => ["upscale", input, "-o", out],
    mcp: ({ input, out }) => ["upscale", { inputPath: input, outputPath: out }],
  },
  extract: {
    surfaces: five, output: "text", input: { file: "extract.png" },
    cli: ({ input }) => ["ocr", input],
    mcp: ({ input }) => ["ocr", { inputPath: input }],
    pick: json => json.text,
  },
  redact: {
    surfaces: five, output: "text", input: { text: REDACT_TEXT },
    cli: () => ["redact", "--text", REDACT_TEXT],
    mcp: () => ["redact", { text: REDACT_TEXT }],
    pick: json => json.redactedText,
  },
  youtube: {
    surfaces: ["web", "cli", "local-mcp"], output: "text", input: { text: CAPTIONS, url: VIDEO_URL },
    cli: () => ["youtube", "--paste", CAPTIONS],
    mcp: () => ["youtube_transcript", { paste: CAPTIONS }],
    pick: json => json.text,
  },
  "convert-image": {
    surfaces: pkg, output: "png", input: { file: "convert-image.jpg" },
    cli: ({ input, out }) => ["convert-image", input, "--format", "png", "-o", out],
    mcp: ({ input, out }) => ["convert_image", { inputPath: input, format: "png", outputPath: out }],
    // The fields both report about the converted file, besides its own path.
    fields: ["format", "width", "height", "metadataStripped", "removedMetadata", "removedGps", "sha256"],
  },
  "image-info": {
    surfaces: pkg, output: "json", input: { file: "image-info.jpg" },
    cli: ({ input }) => ["image-info", input],
    mcp: ({ input }) => ["image_info", { inputPath: input }],
    fields: ["format", "width", "height", "orientation", "hasAlpha", "space", "metadata", "exifDetails", "hasGps", "sha256"],
  },
};

// Tools on the website and the chat panel, and some also in the directory edition (DIRECTORY
// below). Each runs the tool's own built-in sample and saves the tool's main result. `save` is the
// button that saves it; `steps` run before saving. The recipes follow the export test in
// tests/qa/embedded.spec.mjs. A tool with a seeded input (scripts/parity/seeded.mjs) runs that too.
export const SAMPLE_CASES = {
  attention: { save: "Save PNG" },
  audiobook: { steps: ["click:Make audiobook"], save: "Save WAV" },
  "blur-faces": { steps: ["check-last"], save: "Save PNG" },
  bleep: { steps: ["word", "click:Preview edit"], save: "Save WAV" },
  caption: { save: "Save SRT" },
  charts: { save: "Save PNG" },
  "clean-contacts": { save: "Save CSV" },
  "client-check": { steps: ["click:Check names"], save: "Save TXT" },
  clip: { save: "Save clip WAV" },
  "clip-proof": { steps: ["list"], save: "Save WAV" },
  cluster: { steps: ["click:Group notes"], save: "Save TXT" },
  compare: { steps: ["click:Compare versions"], save: "Save TXT" },
  "compare-estimates": { save: "Save TXT" },
  "depth-pop": { steps: ["depth-map"], save: "Save PNG" },
  dumpling: { save: "Save GIF" },
  "edit-audio": { steps: ["word", "click:Preview edit"], save: "Save WAV" },
  erase: { steps: ["brush", "click:Erase"], save: "Save PNG" },
  feedback: { save: "Save TXT" },
  "fill-forms": { steps: ["fill:Cedar", "check-last"], save: "Save filled forms" },
  "find-screenshot": { steps: ["search:lemon", "check-first"], save: "Save TXT" },
  "find-sound": { steps: ["list"], save: "Save WAV" },
  "find-source": { steps: ["search:delivery", "check-first"], save: "Save TXT" },
  "fit-thread": { steps: ["click:Find excerpts"], save: "Save TXT" },
  grab: { steps: ["touch"], save: "Save transparent PNG" },
  handwriting: { steps: ["click:Read line"], save: "Save TXT" },
  "listening-queue": { steps: ["click:Set up chapters", "click:Make audiobook"], save: "Save WAV" },
  "missing-receipts": { save: "Save exceptions" },
  "private-copy": { steps: ["check-last"], save: "Save TXT" },
  "product-photos": { save: "Save PNG" },
  "searchable-pdf": { save: "Save PDF" },
  "speaker-turns": { save: "Save TXT" },
  "split-song": { steps: ["click:Karaoke"], save: "Save WAV" },
  spreadsheet: { save: "Save CSV" },
  "support-ticket": { steps: ["click:Build report", "check-last"], save: "Save TXT" },
  takes: { save: "Save timing TXT" },
  trace: { save: "Save PNG" },
  "translate-subtitles": { save: "Save SRT" },
  whiteboard: { steps: ["click:Straighten"], save: "Save PNG" },
};

// The sample tools the directory edition also serves. Typed here, not read from
// src/edition.js, so a tool joining or leaving that edition fails tests/parity.test.mjs until
// its case says so.
export const DIRECTORY_SAMPLES = Object.freeze(["spreadsheet", "compare", "client-check", "fit-thread", "cluster",
  "clean-contacts", "missing-receipts", "find-source", "private-copy", "support-ticket", "compare-estimates", "feedback", "fill-forms"]);

export const PARITY_CASES = Object.freeze({
  ...Object.fromEntries(Object.entries(DEEP_CASES).map(([tool, c]) => [tool, { tool, kind: "deep", ...c }])),
  ...Object.fromEntries(Object.entries(SAMPLE_CASES).map(([tool, c]) => [tool,
    { tool, kind: "sample", surfaces: DIRECTORY_SAMPLES.includes(tool) ? pageAndDirectory : page, output: "file", ...c }])),
});

// Pairs of surfaces that run on the same runtime. The directory edition is its own build of the
// same app code, in the same browser. Their results must be identical;
// any difference is a bug. The other pairs cross from the browser (onnxruntime-web, Web Audio,
// canvas) to Node (onnxruntime-node, sharp) and get a measured tolerance (TOLERANCES).
export const SAME_RUNTIME = new Set(["web:panel", "web:directory", "panel:directory", "cli:local-mcp"]);
export const pairsOf = surfaces => surfaces.flatMap((a, i) => surfaces.slice(i + 1).map(b => a + ":" + b));
