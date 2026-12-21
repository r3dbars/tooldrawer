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

// Only Speech to Text is in the directory edition (src/edition.js).
const everywhere = ["web", "panel", "directory", "cli", "local-mcp"];
const noDirectory = everywhere.filter(s => s !== "directory");

// Tools whose surfaces each get the same input. `cli` and `mcp` build the package call
// from the input path or text and the output path; `pick` reads the text result from its JSON.
export const DEEP_CASES = {
  voice: {
    // Two Kokoro engines render the same words with slightly different timing, so the words
    // heard in each WAV are compared too (Speech to Text in the package).
    surfaces: noDirectory, output: "wav", input: { text: VOICE_TEXT }, heard: true,
    cli: ({ out }) => ["speak", VOICE_TEXT, "--voice", "af_heart", "-o", out],
    mcp: ({ out }) => ["speak", { text: VOICE_TEXT, voice: "af_heart", outputPath: out }],
  },
  transcribe: {
    surfaces: everywhere, output: "text", input: { file: "transcribe.wav" },
    cli: ({ input }) => ["transcribe", input],
    mcp: ({ input }) => ["transcribe", { inputPath: input }],
    pick: json => json.text,
  },
  "clean-audio": {
    surfaces: noDirectory, output: "wav", input: { file: "clean-audio.wav" },
    cli: ({ input, out }) => ["clean-audio", input, "-o", out],
    mcp: ({ input, out }) => ["clean_audio", { inputPath: input, outputPath: out }],
  },
  cutout: {
    surfaces: noDirectory, output: "png", input: { file: "cutout.png" },
    cli: ({ input, out }) => ["cutout", input, "-o", out],
    mcp: ({ input, out }) => ["cutout", { inputPath: input, outputPath: out }],
  },
  upscale: {
    surfaces: noDirectory, output: "png", input: { file: "upscale.png" },
    cli: ({ input, out }) => ["upscale", input, "-o", out],
    mcp: ({ input, out }) => ["upscale", { inputPath: input, outputPath: out }],
  },
};

export const SAMPLE_CASES = {};

export const DIRECTORY_SAMPLES = Object.freeze([]);

export const PARITY_CASES = Object.freeze({
  ...Object.fromEntries(Object.entries(DEEP_CASES).map(([tool, c]) => [tool, { tool, kind: "deep", ...c }])),
});

// Pairs of surfaces that run on the same runtime. The directory edition is its own build of the
// same app code, in the same browser. Their results must be identical;
// any difference is a bug. The other pairs cross from the browser (onnxruntime-web, Web Audio,
// canvas) to Node (onnxruntime-node, sharp) and get a measured tolerance (TOLERANCES).
export const SAME_RUNTIME = new Set(["web:panel", "web:directory", "panel:directory", "cli:local-mcp"]);
export const pairsOf = surfaces => surfaces.flatMap((a, i) => surfaces.slice(i + 1).map(b => a + ":" + b));
