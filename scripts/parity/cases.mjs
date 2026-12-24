// The parity cases for each tool that runs on two or more surfaces (scripts/parity/inventory.mjs).
// A case lists each surface of its tool: in `surfaces` to compare it, or in `leftOut` with the
// reason it cannot give the same result. tests/parity.test.mjs fails when one is missing, so a
// tool that gains a surface needs a case here before `npm run check` passes again.
//
// Each case names the surfaces it runs on, its input and the kind of output it compares:
//   wav    the saved audio: same sample rate and length, then sample differences
//   png    the saved picture: same size, then pixel and alpha differences
//   text   the saved or returned text: exact after trimming, then word and character errors
//   video  the saved video: same tracks and length, then frame, picture, sample and heard-word differences
// Text inputs are written here. Binary inputs are built at run time (scripts/parity/inputs.mjs).
// All names, addresses and numbers are fictional.

export const VOICE_TEXT = "The green train leaves the station at noon.";
// Longer than one model run: every surface has to split it at the same places, between sentences.
export const VOICE_SCRIPT = "The harbor was quiet when the ticket office opened. Is the boat still running tonight? " +
  "The ferry leaves in twenty minutes. If the wind turns, the captain waits at the pier. " +
  "By morning the fog had lifted, and the gulls were back on the rail. Bring a coat, a map and something warm to drink.";

// Every tool runs on all five surfaces.
const five = ["web", "panel", "directory", "cli", "local-mcp"];

// Tools whose surfaces each get the same input. `cli` and `mcp` build the package call
// from the input path or text and the output path; `pick` reads the text result from its JSON.
const speak = (text, voice) => ({
  // Two Kokoro engines render the same words with slightly different timing, so the words
  // heard in each WAV are compared too (Speech to Text in the package).
  surfaces: five, output: "wav", input: { text, voice }, heard: true,
  cli: ({ out }) => ["speak", text, "--voice", voice, "-o", out],
  mcp: ({ out }) => ["speak", { text, voice, outputPath: out }],
});
const transcribe = file => ({
  surfaces: five, output: "text", input: { file },
  cli: ({ input }) => ["transcribe", input],
  mcp: ({ input }) => ["transcribe", { inputPath: input }],
  pick: json => json.text,
});
const cleanAudio = file => ({
  surfaces: five, output: "wav", input: { file },
  cli: ({ input, out }) => ["clean-audio", input, "-o", out],
  mcp: ({ input, out }) => ["clean_audio", { inputPath: input, outputPath: out }],
});
const image = (tool, file) => ({
  surfaces: five, output: "png", input: { file }, photo: true,
  cli: ({ input, out }) => [tool, input, "-o", out],
  mcp: ({ input, out }) => [tool, { inputPath: input, outputPath: out }],
});

// About 580 MB of models on the CPU, in the page or in the Chrome the package starts.
const VIDEO = { output: "video", input: { file: "edit-video.mp4" }, heard: true, timeout: 900_000 };

const named = (variant, cases) => Object.freeze(Object.fromEntries(Object.entries(cases).map(([tool, c]) =>
  [tool, { tool, id: variant === "first" ? tool : tool + "+" + variant, variant, ...c }])));

// A short input at the model's own sample rate for every tool.
export const PARITY_CASES = named("first", {
  voice: speak(VOICE_TEXT, "af_heart"),
  transcribe: transcribe("transcribe.wav"),
  "clean-audio": cleanAudio("clean-audio.wav"),
  cutout: image("cutout", "cutout.png"),
  upscale: { ...image("upscale", "upscale.png"), surfaces: ["panel", "directory", "cli", "local-mcp"],
    leftOut: { web: "The website makes 4x with a larger model. The others make 3x." } },
  "add-captions": {
    // Also check each normal export against that surface's repeatable software render.
    encoder: true, softwareReference: true,
    ...VIDEO, surfaces: five,
    cli: ({ input, out }) => ["add-captions", input, "-o", out, "--style", "solo", "--color", "pink"],
    mcp: ({ input, out }) => ["add_captions", { inputPath: input, outputPath: out, style: "solo", color: "pink" }],
  },
  // The automatic cleanup: Clean up video on a page, the defaults of the command and the MCP tool.
  // `edit` names the parts of the input (edit-video.json) that go and stay, and how many cuts that
  // takes. Every saved video is checked against it (videoProblems), not only against the others.
  "edit-video": {
    ...VIDEO, surfaces: five,
    edit: { gone: ["um"], kept: ["opening", "launch", "days", "question"], cuts: { fillers: 2, pauses: 1 } },
    cli: ({ input, out }) => ["edit-video", input, "-o", out],
    mcp: ({ input, out }) => ["edit_video", { inputPath: input, outputPath: out }],
  },
  // The automatic framing: Save video on a page, the defaults of the command and the MCP tool.
  // `framing` is what a right result shows: the picture's size, and where across the original
  // (0 left, 1 right) the middle of the vertical picture has to be to hold the one person in it.
  "reframe-video": {
    ...VIDEO, input: { file: "reframe-video.mp4" }, surfaces: five,
    framing: { width: 720, height: 1280, middle: [0.36, 0.6] },
    // Compares the frames given to the encoder, which has to be exact (scripts/parity/encoder.mjs).
    encoder: true,
    // Without this the MCP tool would reuse the scenes the command just found, and prove nothing.
    cli: ({ input, out }) => ["reframe-video", input, "-o", out, "--no-analysis-cache"],
    mcp: ({ input, out }) => ["reframe_video", { inputPath: input, outputPath: out }],
  },
  "find-moments": {
    surfaces: five, output: "text", input: { file: "reframe-video.mp4" },
    cli: ({ input, out }) => ["find-moments", input, "--highlights", "-o", out],
    mcp: ({ input, out }) => ["find_moments", { inputPath: input, highlights: true, outputPath: out }],
    pick: json => JSON.stringify(json.moments ?? []),
  },
  "identify-speakers": {
    surfaces: five, output: "text", input: { file: "transcribe.wav" },
    cli: ({ input, out }) => ["identify-speakers", input, "-o", out],
    mcp: ({ input, out }) => ["identify_speakers", { inputPath: input, outputPath: out }],
    pick: json => JSON.stringify(json.speakers ?? []),
  },
  "remove-music": {
    surfaces: five, output: "wav", input: { file: "clean-audio.wav" },
    cli: ({ input, out }) => ["remove-music", input, "-o", out],
    mcp: ({ input, out }) => ["remove_music", { inputPath: input, outputPath: out }],
  },
});

const ONLY_CLEANS = "Only cleans up. Choosing words needs the transcript.";

// What people bring: a script of several sentences in another voice, and a stereo 44.1 kHz MP3 of
// over a minute, which every surface has to decode, resample and split into parts. For video, a
// sentence chosen by hand.
export const SECOND_CASES = named("second", {
  voice: speak(VOICE_SCRIPT, "bm_george"),
  transcribe: transcribe("recording.mp3"),
  "clean-audio": cleanAudio("recording.mp3"),
  // Everything a person can do: delete a sentence in the transcript, remove the ums, then shorten
  // the pause.
  "edit-video": {
    ...VIDEO, surfaces: ["web", "panel", "directory"], leftOut: { cli: ONLY_CLEANS, "local-mcp": ONLY_CLEANS },
    edit: { from: /^quick$/i, to: /^friday\W?$/i, gone: ["opening", "um"], kept: ["launch", "days", "question"] },
  },
});
export const VARIANTS = Object.freeze({ first: PARITY_CASES, second: SECOND_CASES });

// Pairs of surfaces that run on the same runtime. The directory edition is its own build of the
// same app code, in the same browser. Their results must be identical;
// any difference is a bug. The other pairs cross from the browser (onnxruntime-web, Web Audio,
// canvas) to Node (onnxruntime-node, sharp, ffmpeg) and get a measured tolerance (TOLERANCES).
// The video tools have none: the package runs the page's own code in Chrome, so every pair is held to exact.
// Reframe Video and Add Captions also have to give the encoder exactly the same frames (encoder.mjs).
export const SAME_RUNTIME = new Set(["web:panel", "web:directory", "panel:directory", "cli:local-mcp"]);
export const pairsOf = surfaces => surfaces.flatMap((a, i) => surfaces.slice(i + 1).map(b => a + ":" + b));
