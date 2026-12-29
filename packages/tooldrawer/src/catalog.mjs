// Static catalog of ToolDrawer's local tools.
// Kept free of heavy imports so `tooldrawer list` and `tooldrawer schema` start instantly.

import { VOICE_LIST } from "./tools/voices.mjs";
import { MEDIA_TOOLS } from "./catalog-media.mjs";
import {
  formatList, recordingFormats, IMAGES, EDIT_VIDEO,
  MAX_AUDIO_HOURS, MAX_SPEECH_CHARS, MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE,
  MAX_VIDEO_MINUTES,
} from "./core/composition.mjs";

export { MAX_SPEECH_CHARS };
// Kept here because this file loads instantly.
export const MAX_CUTS = 200;

// Every tool takes `full`. A saved file comes back as a short receipt unless it is true.
const FULL = Object.freeze({
  type: "boolean",
  default: false,
  description: "Return the complete result (CLI: --full). By default a saved file returns a short receipt: its path, size, SHA-256, counts and other short facts.",
});

// What every saved-file reply carries, short or full.
const SAVED = Object.freeze(["path", "bytes", "sha256"]);
const OUTPUT_PATH = Object.freeze({ type: "string", description: "The same as path. Always in the short receipt." });

export const LOCAL_TOOLS = Object.freeze([
  Object.freeze({
    id: "speak",
    cliName: "speak",
    mcpName: "speak",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/voice" },
    title: "Text to Speech",
    model: "Kokoro-82M (quantized ONNX)",
    approxSize: "~35 MB compact (~92 MB quantized) + 0.5 MB/voice",
    summary: "Read English text aloud locally in a preset voice and save it as a WAV file.",
    inputSummary: "English text (argument, --text-file, or stdin), optional voice name/description, speed (0.5–2.0, default 1.0).",
    outputSummary: "24 kHz mono PCM WAV file and metadata (path, voice, speed, durationSec, sha256, bytes).",
    exampleCli: 'tooldrawer speak "Hello from ToolDrawer" -v "warm female" -o hello.wav --json',
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          text: {
            type: "string",
            minLength: 1,
            maxLength: MAX_SPEECH_CHARS,
            description: "English script to synthesize. Required unless revising a previous takeId (MCP) or using --text-file / stdin (CLI).",
          },
          takeId: {
            type: "string",
            format: "uuid",
            description: "MCP only: previous takeId from this session to revise without resending unchanged fields.",
          },
          voice: {
            type: "string",
            minLength: 1,
            maxLength: 100,
            default: "af_heart",
            description:
              `Voice ID, name, or natural description. Supported voices: ${VOICE_LIST}.`,
          },
          speed: {
            type: "number",
            minimum: 0.5,
            maximum: 2.0,
            default: 1.0,
            description: "Speaking rate baked into the WAV (recommended 0.75–1.5).",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination WAV file path (CLI: --out).",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          compact: {
            type: "boolean",
            default: true,
            description: "Use the compact ~35 MB model file. False uses the full ~92 MB one (CLI: --no-compact).",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing model files from cache mirrors.",
          },
          full: FULL,
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "speak" },
          takeId: { type: "string", format: "uuid", description: "Session take ID (MCP)." },
          path: { type: "string", description: "Absolute path to the generated WAV file." },
          outputPath: OUTPUT_PATH,
          voice: { type: "string", description: "Resolved Kokoro voice ID." },
          voiceName: { type: "string", description: "The voice's display name." },
          speed: { type: "number", description: "Applied speaking rate." },
          durationSec: { type: "number", description: "Audio duration in seconds." },
          sampleRate: { type: "integer", default: 24000 },
          bytes: { type: "integer", description: "WAV size in bytes." },
          sha256: { type: "string", description: "SHA-256 hex digest of the WAV file." },
          characters: { type: "integer", description: "Characters in the script." },
          cachedModel: { type: "boolean", description: "True if the model was already on this computer." },
          warmSession: { type: "boolean", description: "True if this process already had the speech model loaded." },
          replay: { type: "boolean", description: "True if every sentence came from a finished take, not a new model run." },
          firstAudioMs: { type: "integer", description: "Milliseconds from the request to the first playable sentence." },
          wavMs: { type: "integer", description: "Milliseconds from the request to the complete WAV." },
          generatedGroups: { type: "integer", description: "Sentences voiced on this call." },
          reusedGroups: { type: "integer", description: "Sentences reused from a finished take in this process." },
          warning: { type: "string", description: "Present when words were skipped or spelled out. With full: true it names some of them." },
        },
        required: [...SAVED, "voice", "speed", "durationSec"],
      },
    }),
  }),
  Object.freeze({
    id: "transcribe",
    cliName: "transcribe",
    mcpName: "transcribe",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/transcribe" },
    title: "Speech to Text",
    model: "Moonshine-Tiny (quantized ONNX)",
    approxSize: `~21 MB gzip (~32 MB decoded) by default, or ~547 MB for Cohere word timing up to ${MAX_VIDEO_MINUTES} minutes`,
    summary: "Turn an English recording into text or a separate SRT or VTT subtitle file locally.",
    inputSummary: `Local audio file (${recordingFormats()}).`,
    outputSummary: "With outputPath, a saved transcript file and a short receipt without its contents. Without outputPath, or with full: true, the transcript text, timed segments and subtitles.",
    exampleCli: "tooldrawer transcribe memo.wav --format srt -o memo.srt --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: `Local recording up to ${MAX_AUDIO_HOURS} hours (${recordingFormats()}).`,
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Optional file path to write the transcript (CLI: --out).",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          format: {
            type: "string",
            enum: ["json", "text", "srt", "vtt"],
            description: "Transcript output format. text is one paragraph without times. txt is accepted as an alias for text. Default: the one outputPath ends in (.srt, .vtt or .json), otherwise text.",
          },
          wordTimestamps: { type: "boolean", default: false, description: `Time English words for add-captions with Cohere Transcribe 2 Nano (up to ${MAX_VIDEO_MINUTES} minutes, ~547 MB on first use). Save as JSON to keep word timings.` },
          cache: { type: "boolean", default: true, description: "Reuse timed words locally. Disable with the CLI flag (CLI: --no-cache)." },
          chunkSec: {
            type: "number",
            minimum: 5,
            maximum: 30,
            default: 25,
            description: "Chunk window in seconds for long recordings.",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing model files.",
          },
          full: {
            ...FULL,
            description: "With outputPath, also return the transcript text, timed segments and subtitles (CLI: --full). By default a saved transcript returns only a short receipt. Without outputPath the transcript is always returned.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "transcribe" },
          inputPath: { type: "string" },
          path: { type: ["string", "null"], description: "Absolute path to the saved transcript. Null or absent when outputPath was not given." },
          outputPath: { type: ["string", "null"], description: "The same as path." },
          model: { type: "string" },
          durationSec: { type: "number", description: "Recording length in seconds." },
          wordCount: { type: "integer", minimum: 0, description: "Words in the transcript, in the short receipt. 0 means no speech was found." },
          warning: { type: "string", description: "Present when no speech was found. The saved file then has no words." },
          segmentCount: { type: "integer", minimum: 0, description: "Timed segments in the transcript, in the short receipt." },
          bytes: { type: ["integer", "null"], description: "Saved file size in bytes." },
          sha256: { type: ["string", "null"], description: "SHA-256 hex digest of the saved file." },
          text: { type: "string", description: "Full plain-text transcript. Left out of the short receipt." },
          srt: { type: "string", description: "SRT subtitles. Left out of the short receipt." },
          vtt: { type: "string", description: "WebVTT subtitles. Left out of the short receipt." },
          words: { type: "array", items: { type: "object" } },
          analysisCached: { type: "boolean" },
          segments: {
            type: "array",
            description: "Timed segments. Left out of the short receipt.",
            items: {
              type: "object",
              properties: {
                start: { type: "number" },
                end: { type: "number" },
                text: { type: "string" },
              },
              required: ["start", "end", "text"],
            },
          },
        },
        required: ["durationSec"],
        oneOf: [
          {
            title: "Short receipt",
            description: "Default when outputPath is given. Holds no transcript.",
            properties: {
              path: { type: "string" },
              outputPath: { type: "string" },
              bytes: { type: "integer" },
              sha256: { type: "string" },
              text: false,
              srt: false,
              vtt: false,
              segments: false,
            },
            required: [...SAVED, "outputPath"],
          },
          {
            title: "Full transcript",
            description: "Returned when outputPath is not given, or when full is true.",
            required: ["text", "segments", "srt", "vtt"],
          },
        ],
      },
    }),
  }),
  Object.freeze({
    id: "cutout",
    cliName: "cutout",
    mcpName: "cutout",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/cutout" },
    title: "Background Remover",
    model: "OR-MBG (quantized ONNX)",
    approxSize: "~30 MB gzip (~44 MB decoded)",
    summary: "Remove the background from a photo locally and save the subject as a PNG.",
    inputSummary: `Local image file (${formatList(IMAGES)}) plus optional background fill, --trim, and --square. HEIC needs ffmpeg.`,
    outputSummary: "Cutout PNG file and image metadata (path, width, height, background, bytes, sha256).",
    exampleCli: "tooldrawer cutout product.jpg --bg transparent --trim --square 1024 -o cutout.png --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: `Path to a local image file (${formatList(IMAGES)}).`,
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination PNG file path (CLI: --out).",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          background: {
            type: "string",
            minLength: 1,
            default: "transparent",
            description: 'Background fill: "transparent", "white", "dark", or a hex color such as "#ffffff".',
          },
          solidBackground: { type: "boolean", description: "Remove only a uniform border-connected background. Keeps enclosed details." },
          trim: {
            type: "boolean",
            default: false,
            description: "Crop transparent padding tightly around the foreground subject.",
          },
          square: {
            type: "integer",
            minimum: 1,
            maximum: 4096,
            description: "Center the cutout on a square canvas of this pixel size (e.g. 1024 or 1200).",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing model files.",
          },
          full: FULL,
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "cutout" },
          inputPath: { type: "string" },
          path: { type: "string", description: "Absolute path to the exported PNG file." },
          outputPath: OUTPUT_PATH,
          width: { type: "integer" },
          height: { type: "integer" },
          originalWidth: { type: "integer" },
          originalHeight: { type: "integer" },
          background: { type: "string" },
          holesFound: { type: "integer", description: "Enclosed gaps detected inside the subject." },
          holesFilled: { type: "integer", description: "Gaps restored after a second model checked them." },
          transparentRatio: { type: "number", description: "Share of the picture removed, from 0 to 1." },
          trimmed: { type: "boolean" },
          square: { type: ["integer", "null"], description: "Square canvas size in pixels, or null." },
          bytes: { type: "integer" },
          sha256: { type: "string" },
          cachedModel: { type: "boolean", description: "True if the model was already on this computer." },
        },
        required: [...SAVED, "width", "height"],
      },
    }),
  }),
  Object.freeze({
    id: "clean-audio",
    cliName: "clean-audio",
    mcpName: "clean_audio",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/clean-audio" },
    title: "Clean Up Audio",
    model: "RNNoise (WASM, bundled)",
    approxSize: "0 MB download (bundled)",
    summary: "Reduce background noise in a voice recording locally, shorten long pauses if asked, and save a cleaned WAV.",
    inputSummary: `Local audio file (${recordingFormats()}) plus optional pause shortening controls.`,
    outputSummary: "Cleaned 48 kHz mono PCM WAV file and before/after level & pause-cut statistics.",
    exampleCli: "tooldrawer clean-audio noisy.wav --shorten-pauses --keep-ms 450 --min-ms 900 -o clean.wav --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: `Local audio or video up to ${MAX_AUDIO_HOURS} hours (${recordingFormats()}).`,
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination WAV file path (CLI: --out).",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          shortenPauses: {
            type: "boolean",
            default: false,
            description: "Shorten long silent intervals between speech.",
          },
          keepPauseMs: {
            type: "number",
            minimum: 0,
            maximum: 10000,
            default: 450,
            description: "Pause length in milliseconds to retain when shortening pauses (CLI: --keep-ms).",
          },
          minPauseMs: {
            type: "number",
            minimum: 50,
            maximum: 30000,
            default: 900,
            description: "Minimum quiet interval in milliseconds eligible for shortening (CLI: --min-ms).",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Skip optional diagnostics. The bundled runtime needs no model download.",
          },
          full: FULL,
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "clean-audio" },
          inputPath: { type: "string" },
          path: { type: "string", description: "Absolute path to the cleaned WAV file." },
          outputPath: OUTPUT_PATH,
          sampleRate: { type: "integer", default: 48000 },
          originalDurationSec: { type: "number" },
          durationSec: { type: "number" },
          shortenedPauses: { type: "boolean" },
          pauseCuts: { type: "integer" },
          removedSec: { type: "number" },
          inputRmsDb: { type: "number" },
          outputRmsDb: { type: "number" },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
        required: [...SAVED, "durationSec"],
      },
    }),
  }),
  Object.freeze({
    id: "upscale",
    cliName: "upscale",
    mcpName: "upscale",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/upscale" },
    title: "Image Upscaler",
    model: "Real-ESRGAN General x4v3",
    approxSize: "4.9 MB",
    summary: "Enlarge a small image up to 4× locally and save it as a PNG that keeps any transparency.",
    inputSummary: `Still image (${formatList(IMAGES)}) up to ${MAX_UPSCALE_MB} MB, ${MAX_UPSCALE_SIDE.toLocaleString("en-US")} pixels per side and ${MAX_UPSCALE_PIXELS.toLocaleString("en-US")} pixels total. HEIC needs ffmpeg.`,
    outputSummary: "PNG file, dimensions, detail, bytes and SHA-256.",
    exampleCli: "tooldrawer upscale photo.jpg -o enlarged.png --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: { type: "string", minLength: 1, description: `Local image path (${formatList(IMAGES)}).` },
          outputPath: { type: "string", minLength: 1, description: "Destination PNG (CLI: --out). Defaults to <name>-upscaled.png." },
          overwrite: { type: "boolean", default: false, description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file." },
          width: { type: "integer", minimum: 1, maximum: 4096, description: "Export width, up to 4× the original (default)." },
          detail: { type: "integer", minimum: 0, maximum: 100, default: 50, description: "Strength of the added detail." },
          offline: { type: "boolean", default: false, description: "Use only cached model files." },
          full: FULL,
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "upscale" },
          inputPath: { type: "string" },
          path: { type: "string" },
          outputPath: OUTPUT_PATH,
          width: { type: "integer" },
          height: { type: "integer" },
          detail: { type: "integer" },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
        required: [...SAVED, "width", "height", "detail"],
      },
    }),
  }),
  Object.freeze({
    id: "edit-video",
    cliName: "edit-video",
    mcpName: "edit_video",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/edit-video" },
    title: "Remove Fillers & Pauses",
    model: "Cohere Transcribe 2 Nano (Q4 ONNX) and Clarity Filler Detector, run in installed Chrome",
    approxSize: "~580 MB, one time",
    summary: "Cut filler words, long pauses and any words you choose from an English talking-head video locally, then save an edited MP4.",
    inputSummary: `Local English talking-head video up to ${MAX_VIDEO_MINUTES} minutes (${formatList(EDIT_VIDEO)}). Needs Google Chrome that can save H.264/AAC: normally on a Mac or Windows computer, usually not on Linux.`,
    outputSummary: "Re-encoded H.264/AAC MP4 file (made smaller if Chrome cannot encode the full size; HDR becomes SDR), before and after durations, cut counts, bytes and SHA-256 (or a numbered transcript only with --analyze-only).",
    exampleCli: "tooldrawer edit-video update.mp4 -o update-edited.mp4 --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: `English ${formatList(EDIT_VIDEO)} up to ${MAX_VIDEO_MINUTES} minutes in Chrome. FFmpeg with ffprobe supports clips up to 5 minutes and 4,096 pixels per side.`,
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination MP4 file path (CLI: --out). Defaults to <name>-edited.mp4 beside the input.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          removeFillers: {
            type: "boolean",
            default: true,
            description: "Cut filler words such as um and uh (CLI: --keep-fillers turns this off). Without cuts, cannot be off together with shortenPauses.",
          },
          shortenPauses: {
            type: "boolean",
            default: true,
            description: "Shorten long pauses between words (CLI: --keep-pauses turns this off). Without cuts, cannot be off together with removeFillers.",
          },
          analyzeOnly: {
            type: "boolean",
            default: false,
            description: "Return the transcript with a number on every word and pause, and save no video (CLI: --analyze-only). Keeps the numbers on this computer for the cuts that follow.",
          },
          cuts: {
            type: "array",
            maxItems: MAX_CUTS,
            description: "Ranges to cut, using the numbers from analyzeOnly for this same file (CLI: --cut 12-16, repeatable). Every run edits the original, so pass all the cuts to keep.",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["from"],
              properties: {
                from: { type: "integer", minimum: 1, description: "Number of the first word or pause to cut." },
                to: { type: "integer", minimum: 1, description: "Number of the last one, included. Default: the same as from." },
              },
            },
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing model files.",
          },
          full: FULL,
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "edit-video" },
          inputPath: { type: "string" },
          path: { type: "string", description: "Absolute path to the edited MP4 (omitted when analyzeOnly=true). Pass it to another tool as its input." },
          outputPath: OUTPUT_PATH,
          analyzedOnly: { type: "boolean", description: "True when analyzeOnly=true listed the words without saving an MP4." },
          analysisCached: { type: "boolean", description: "True when the saved numbers for this file were reused without listening again." },
          wordCount: { type: "integer", description: "Words in the numbered transcript." },
          transcript: { type: "string", description: "One line per sentence with its start time. Every word and long pause has a number to use in cuts." },
          originalDurationSec: { type: "number" },
          durationSec: { type: "number" },
          removedSec: { type: "number" },
          fillerCuts: { type: "integer", description: "Filler words cut. 0 with pauseCuts 0 means the MP4 is a re-encoded copy with nothing removed." },
          pauseCuts: { type: "integer", description: "Pauses shortened." },
          chosenWords: { type: "integer", description: "Words removed by cuts, not counting fillers already cut." },
          chosenCuts: {
            type: "array",
            description: "Each range from cuts with the words it removed. Check these before sharing.",
            items: {
              type: "object",
              properties: { from: { type: "integer" }, to: { type: "integer" }, text: { type: "string" } },
              required: ["from", "to", "text"],
            },
          },
          held: { type: "integer", description: "Possible cuts left in because cutting could damage speech, or because the picture changes during the pause." },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
        required: ["originalDurationSec"],
        oneOf: [
          {
            title: "Edited video",
            required: [...SAVED, "durationSec", "removedSec", "fillerCuts", "pauseCuts", "held"],
            properties: { analyzedOnly: false, transcript: false },
          },
          {
            title: "Numbered transcript",
            required: ["analyzedOnly", "analysisCached", "wordCount", "transcript"],
            properties: { analyzedOnly: { const: true }, path: false, outputPath: false, bytes: false, sha256: false },
          },
        ],
      },
    }),
  }),
  Object.freeze({
    id: "add-captions",
    cliName: "add-captions",
    mcpName: "add_captions",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/add-captions" },
    title: "Add Captions",
    model: "Cohere Transcribe 2 Nano (Q4 ONNX) locally",
    approxSize: "~547 MB once, shared with edit-video",
    summary: "Burn English captions onto a new MP4 locally, using speech or supplied timings.",
    inputSummary: `English ${formatList(EDIT_VIDEO)} up to ${MAX_VIDEO_MINUTES} minutes. Uses FFmpeg with libx264, AAC and ffprobe or desktop Chrome.`,
    outputSummary: "Captioned MP4, duration, word count, bytes and SHA-256. Full results include timed words.",
    exampleCli: "tooldrawer add-captions vertical.mp4 -o captioned.mp4 --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object", additionalProperties: false, required: ["inputPath"],
        properties: {
          inputPath: { type: "string", minLength: 1, description: `Local ${formatList(EDIT_VIDEO)} up to ${MAX_VIDEO_MINUTES} minutes. Chrome by default, with FFmpeg fallback. Previews require FFmpeg and ffprobe.` },
          outputPath: { type: "string", minLength: 1, description: "Default path is <name>-captioned.mp4 (CLI: --out)." },
          layoutPath: { type: "string", minLength: 1, description: "Full Reframe Video JSON or array of timed layouts (CLI: --layout-file)." },
          previewStart: { type: "number", minimum: 0, maximum: MAX_VIDEO_MINUTES * 60, description: "Preview start in seconds, with previewDuration." },
          previewDuration: { type: "number", minimum: 0.01, maximum: MAX_VIDEO_MINUTES * 60, description: "Render this many seconds with FFmpeg." },
          font: { type: "string", maxLength: 64, description: "Installed font family, for example Arial. Defaults to the preset font." },
          fontSize: { type: "integer", minimum: 8, maximum: 256, description: "Font size in pixels, 8 to 256. Default scales with video size." },
          maxWords: { type: "integer", minimum: 1, maximum: 12, default: 5, description: "Maximum words per phrase, 1 to 12 (default 5)." },
          maxLines: { type: "integer", minimum: 1, maximum: 2, default: 2, description: "Maximum lines per phrase, 1 or 2 (default 2)." },
          safeMargin: { type: "number", minimum: 0, maximum: 0.4, description: "Horizontal inset on each side as a fraction of width." },
          textColor: { type: "string", pattern: "^#[a-fA-F0-9]{6}$", description: "Plain word color as hex, for example #FFFFFF." },
          highlightColor: { type: "string", pattern: "^#[a-fA-F0-9]{6}$", description: "Accent hex color such as #FFD700. Overrides color." },
          position: { type: "string", enum: ["auto", "top", "center", "bottom"], default: "auto", description: "Auto uses supplied scenes or looks for stacked panels in portrait video." },
          cache: { type: "boolean", default: true, description: "Reuse timed words locally. Disable with the CLI flag (CLI: --no-cache)." },
          wordsPath: { type: "string", minLength: 1, description: "Timed JSON, SRT or VTT from the same timeline (CLI: --transcript or --words). Subtitle cue timings are used to estimate word times." },
          style: { type: "string", enum: ["highlight", "karaoke", "classic", "stack", "editorial", "solo"], default: "highlight", description: "Caption appearance (CLI: --style)." },
          color: { type: "string", enum: ["gold", "mint", "pink", "sky", "white"], default: "gold", description: "Accent color (CLI: --color)." },
          overwrite: { type: "boolean", default: false, description: "Allow replacing an existing output file (CLI: --overwrite)." },
          offline: { type: "boolean", default: false, description: "Use cached models only (CLI: --offline)." },
          full: FULL,
        },
      },
      output: {
        type: "object",
        description: "Receipt for a rendered MP4. The CLI-only --dry-run returns a plan with plannedOutput and needsRecognition instead of a saved file.",
        properties: {
          tool: { type: "string", const: "add-captions" },
          inputPath: { type: "string" }, path: { type: "string" }, outputPath: OUTPUT_PATH,
          durationSec: { type: "number" }, wordCount: { type: "integer" },
          bytes: { type: "integer" }, sha256: { type: "string" },
          engine: { type: "string" }, analysisCached: { type: "boolean" },
          width: { type: "integer" }, height: { type: "integer" },
          srt: { type: "string" },
          words: { type: "array", items: { type: "object", required: ["text", "start", "end"],
            properties: { text: { type: "string" }, start: { type: "number" }, end: { type: "number" } } } },
        },
        required: [...SAVED, "durationSec", "wordCount"],
      },
    }),
  }),
  Object.freeze({
    id: "reframe-video",
    cliName: "reframe-video",
    mcpName: "reframe_video",
    mcpEmptyInput: { status: "awaiting_input", completed: false, webUrl: "https://tooldrawer.app/reframe-video" },
    title: "Reframe Video",
    model: "LR-ASD, LeanScene, YuNet, D-FINE Nano and Silero VAD (ONNX), run locally in Node or Chrome",
    approxSize: "~23 MB, one time",
    summary: "Crop a wide video locally to a vertical 9:16 MP4 (up to 1080x1920) that follows whoever is speaking.",
    inputSummary: `Local wide video up to ${MAX_VIDEO_MINUTES} minutes (${formatList(EDIT_VIDEO)}). Use FFmpeg with libx264 and AAC plus ffprobe, or Chrome with H.264 encoding.`,
    outputSummary: "Vertical 9:16 H.264/AAC MP4 file (720x1280 or 1080x1920), its size, length, detected scenes, counts, bytes and SHA-256 (or scenes only with --analyze-only).",
    exampleCli: "tooldrawer reframe-video interview.mp4 -o interview-vertical.mp4 --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: `Path to a local wide ${formatList(EDIT_VIDEO)} video, up to ${MAX_VIDEO_MINUTES} minutes long.`,
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination MP4 file path (CLI: --out). Defaults to <name>-vertical.mp4 beside the input. Omit with analyzeOnly=true.",
          },
          mode: {
            type: "string",
            enum: ["auto", "split", "fit"],
            default: "auto",
            description: "auto follows the speaker. split stacks two people. fit keeps the whole picture over a blurred copy. Overrides that track people can still require models.",
          },
          size: {
            type: "number",
            enum: [720, 1080],
            description: "Output width in pixels: 720 (720x1280) or 1080 (1080x1920). Default: 720 for 720p sources, 1080 for 1080p or larger.",
          },
          autoSplit: {
            type: "boolean",
            default: true,
            description: "Automatically switch to split screen during crosstalk in auto mode (CLI: --no-auto-split disables).",
          },
          analyzeOnly: {
            type: "boolean",
            default: false,
            description: "Inspect detected scenes and speakers without encoding an MP4 (CLI: --analyze-only). Caches analysis locally for fast re-export.",
          },
          overrides: {
            type: "array",
            maxItems: 100,
            description: "Per-scene or time-range framing overrides (up to 100 items). Every call starts from the automatic framing, so send all the overrides to keep, new ones last. Later ones win where they overlap.",
            items: {
              type: "object",
              additionalProperties: false,
              properties: {
                scene: {
                  type: "integer",
                  minimum: 1,
                  description: "Scene number from scenes, counted before any override, with the same mode, size and autoSplit. Where a reply says null, use start and end instead.",
                },
                start: {
                  type: "number",
                  minimum: 0,
                  description: "Range start time in seconds of the original video. Required with end when scene is omitted. An edge within 0.08 s of a scene edge moves onto it.",
                },
                end: {
                  type: "number",
                  exclusiveMinimum: 0,
                  description: "Range end time in seconds, greater than start. Required with start when scene is omitted.",
                },
                layout: {
                  type: "string",
                  enum: ["follow", "split", "fit"],
                  description: "Override layout for this section: follow, split or fit.",
                },
                speaker: {
                  type: "string",
                  minLength: 1,
                  description: "Person to follow: left, right, middle, or a track id such as s0p2.",
                },
                offsetX: {
                  type: "number",
                  minimum: -1,
                  maximum: 1,
                  description: "Move a follow or split crop horizontally by a fraction of its width from -1 (left) to 1 (right), default 0.",
                },
                panel: {
                  type: "number",
                  enum: [0, 1],
                  description: "Split-screen panel to nudge with offsetX: 0 for top (default) or 1 for bottom. 1 is refused where there is no split screen.",
                },
              },
            },
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing model files.",
          },
          full: FULL,
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "reframe-video" },
          engine: { type: "string", description: "Local video engine used for rendering or fresh analysis." },
          inputPath: { type: "string" },
          path: { type: "string", description: "Absolute path to the vertical MP4 (omitted when analyzeOnly=true). Pass it to another tool as its input." },
          outputPath: OUTPUT_PATH,
          analyzedOnly: { type: "boolean", description: "True when analyzeOnly=true inspected scenes without encoding an MP4." },
          width: { type: "integer", description: "720 or 1080 (omitted when analyzeOnly=true)." },
          height: { type: "integer", description: "1280 or 1920 (omitted when analyzeOnly=true)." },
          originalWidth: { type: "integer" },
          originalHeight: { type: "integer" },
          durationSec: { type: "number" },
          shots: { type: "integer", description: "Camera shots found in the source. 1 with mode fit, which looks for none." },
          speakerCuts: { type: "integer", description: "Times the frame moved to another person inside a shot." },
          layout: { type: "string", enum: ["follow", "split", "fit", "mixed"], description: "What the result uses. It can differ from mode, for example when no face was found." },
          wholePictureScenes: { type: "integer", description: "Scenes shown whole because there was no one to follow. Check these before sharing." },
          sceneCount: { type: "integer", minimum: 0, description: "Number of detected scenes, in the short receipt." },
          speakerChecked: { type: "boolean", const: false, description: "Present when the speaker check did not finish. Scenes with several people follow the largest face from that point." },
          speakerCheckedTo: { type: "number", minimum: 0, description: "Seconds checked before losing the speaker. Absent if no part was checked." },
          fallbacks: {
            type: "array",
            items: {
              type: "object",
              properties: {
                from: { type: "string", const: "speaker_check" },
                to: { type: "string", const: "largest_face" },
                reason: { type: "string", const: "speaker_check_failed" },
              },
              required: ["from", "to", "reason"],
            },
          },
          frozenSeconds: { type: "number", minimum: 0, description: "Seconds of still picture substituted for unreadable frames in the source." },
          warning: { type: "string", description: "What to check before sharing when the speaker check failed (so scenes with several people follow the largest face), FFmpeg kept the whole picture without speaker tracking, or the picture froze." },
          scenes: {
            type: "array",
            description: "Ordered scene list with number, timing, layout, framed speaker side, present people and planner reason. Left out of the short receipt.",
            items: {
              type: "object",
              properties: {
                scene: { type: ["integer", "null"], minimum: 1, description: "Number an override can send. Null if a scene was cut or joined, or the analysis was skipped or unreliable. Use start and end then." },
                start: { type: "number" },
                end: { type: "number" },
                layout: { type: "string", enum: ["follow", "split", "slides", "fit"] },
                speaker: { type: ["string", "null"], enum: ["left", "right", "middle", null] },
                people: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      side: { type: "string", enum: ["left", "right", "middle"] },
                      speaking: { type: ["boolean", "null"], description: "Null when not checked, for example with one face in the picture." },
                    },
                    required: ["id", "side", "speaking"],
                  },
                },
                why: { type: "string" },
                edited: { type: "boolean" },
              },
              required: ["scene", "start", "end", "layout", "speaker", "people", "why"],
            },
          },
          analysisCached: { type: "boolean", description: "True when cached or supplied analysis was reused without re-running ML." },
          analysisPath: { type: "string", description: "Saved raw analysis JSON path when CLI --analysis-out is passed." },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
        required: ["tool", "inputPath", "originalWidth", "originalHeight", "durationSec", "shots", "speakerCuts", "layout", "wholePictureScenes"],
        oneOf: [
          {
            title: "Short receipt",
            required: [...SAVED, "outputPath", "width", "height", "sceneCount"],
            properties: { scenes: false, analyzedOnly: false },
          },
          {
            title: "Full video result",
            required: [...SAVED, "width", "height", "scenes"],
            properties: { analyzedOnly: false },
          },
          {
            title: "Scene analysis",
            required: ["analyzedOnly", "scenes"],
            properties: { analyzedOnly: { const: true }, path: false, outputPath: false, bytes: false, sha256: false },
          },
        ],
      },
    }),
  }),
  ...MEDIA_TOOLS,
]);

export function findTool(query) {
  if (typeof query !== "string") return null;
  const raw = query.trim().toLowerCase();
  if (!raw) return null;
  const hyphenated = raw.replaceAll("_", "-");
  return (
    LOCAL_TOOLS.find(
      (tool) =>
        tool.id === raw ||
        tool.cliName === raw ||
        tool.mcpName === raw ||
        tool.id === hyphenated ||
        tool.cliName === hyphenated,
    ) ?? null
  );
}

// Keep the canonical commands first, then add distinct MCP spellings.
const BATCH_STEPS = [...new Set([...LOCAL_TOOLS.map(t => t.cliName), ...LOCAL_TOOLS.map(t => t.mcpName)])];
export const TOOL_READINESS = Object.freeze(["ready", "needs-model-download", "degraded", "unavailable"]);
const BATCH_READINESS = {
  type: "object", required: ["status", "tools", "missingBytes"], additionalProperties: false,
  description: "Offline checks for the work still needed. Check blocked separately for file problems.",
  properties: {
    status: { type: "string", enum: [...TOOL_READINESS, "no-work"] },
    missingBytes: { type: "integer", description: "Estimated space for missing or damaged models, counting shared files once." },
    fix: { type: "string", description: "How to make room when the combined model files would not fit." },
    tools: {
      type: "array", description: "One entry per remaining tool, in recipe order.",
      items: {
        type: "object", additionalProperties: false,
        required: ["tool", "mcp", "status", "models", "files", "verified", "missingBytes", "blockers", "warnings", "fix"],
        properties: {
          tool: { type: "string", enum: LOCAL_TOOLS.map(t => t.cliName) },
          mcp: { type: "string", enum: LOCAL_TOOLS.map(t => t.mcpName) },
          status: { type: "string", enum: TOOL_READINESS },
          voice: { type: "string", description: "Selected speech preset." },
          models: { type: "string", enum: ["bundled", "ready", "missing", "corrupt"] },
          files: { type: "integer" }, verified: { type: "integer" }, corrupt: { type: "integer" },
          missingBytes: { type: "integer" },
          blockers: { type: "array", items: { type: "string" } },
          warnings: { type: "array", items: { type: "string" } },
          fix: { type: ["string", "null"] },
        },
      },
    },
  },
};

// Batch runs the commands above. Keep it discoverable without advertising
// another model or requiring another browser panel.
export const BATCH = {
  id: "batch", cliName: "batch", mcpName: "run_batch", title: "Run a Batch",
  summary: "Apply one sequence of tools to local files and resume verified results on the next run.",
  exampleCli: "tooldrawer batch recordings/ --steps edit-video,transcribe -o finished --format srt --json",
  jsonSchema: {
    input: {
      type: "object", additionalProperties: false, required: ["inputs", "steps", "outputDir"],
      properties: {
        inputs: { type: "array", minItems: 1, items: { type: "string", minLength: 1 }, description: "Files or folders, one level deep." },
        steps: { type: "array", minItems: 1, items: { type: "string", enum: BATCH_STEPS }, description: "Tools to run on each file in order. Each must open what the one before it saves." },
        outputDir: { type: "string", minLength: 1, description: "Folder for the results and the manifest (CLI: --out). Use the same one to resume." },
        voice: { type: "string", minLength: 1, description: "Preset for all speak steps, e.g. Emma." },
        width: { type: "integer", minimum: 1, maximum: 4096, description: "Output width for upscale, at most 4× input." },
        keepPauses: { type: "boolean", description: "Only remove fillers in edit-video." },
        solidBackground: { type: "boolean", description: "Use cutout on a flat background touching the border." },
        format: { type: "string", enum: ["text", "json", "srt", "vtt"], description: "Only for a final transcribe or identify-speakers step." },
        dryRun: { type: "boolean", description: "Preview file conflicts, tool readiness and estimated downloads offline without writing or returning paths (CLI: --dry-run)." },
        failFast: { type: "boolean", description: "Stop after the first file that fails. Remaining files stay pending for a later run (CLI: --fail-fast)." },
        offline: { type: "boolean", description: "Fail instead of downloading missing model files." },
      },
    },
    output: {
      type: "object", required: ["ok", "total", "skipped"],
      oneOf: [
        { required: ["succeeded", "failed", "manifestPath", "outputDir"] },
        {
          required: ["dryRun", "wouldRun", "blocked", "pending", "collisions", "unsupported", "omitted", "estimatedDownloadBytes", "downloads", "readiness", "items"],
          properties: {
            outputDir: false, manifestPath: false, firstFailure: false,
            items: {
              type: "array", items: {
                type: "object", required: ["index", "reason"], additionalProperties: false,
                properties: {
                  index: { type: "integer", minimum: 1, description: "Position after expanding folders and removing duplicate files." },
                  reason: { type: "string" },
                  nextStep: { type: "integer", minimum: 1 }, conflictStep: { type: "integer", minimum: 1 },
                },
              },
            },
          },
        },
      ],
      properties: {
        ok: { type: "boolean" }, total: { type: "integer" }, succeeded: { type: "integer" }, failed: { type: "integer" },
        dryRun: { const: true },
        readiness: BATCH_READINESS,
        wouldRun: { type: "integer", description: "Inputs needing work before decoding or model checks." },
        blocked: { type: "integer" }, collisions: { type: "integer" },
        unsupported: { type: "integer", description: "Explicit unsupported inputs. Folder exclusions appear in omitted." },
        estimatedDownloadBytes: { type: "integer" },
        downloads: { type: "array", items: { type: "object", properties: { tool: { type: "string" }, bytes: { type: "integer" } } } },
        skipped: { type: "integer", description: "Verified previous results included in succeeded on a real run." },
        pending: { type: "integer", description: "Files not started, such as after --fail-fast. Execution omits this when 0." },
        outputDir: { type: "string" }, manifestPath: { type: "string" },
        firstFailure: { type: "object", properties: { file: { type: "string" }, path: { type: "string" }, step: { type: "string" }, code: { type: "string" }, reason: { type: "string" }, message: { type: "string", description: "Why it failed, in CLI JSON and the saved manifest." } } },
        omitted: { type: "object", properties: { files: { type: "integer" }, folders: { type: "integer" } } },
        warning: { type: "string" },
        items: {
          type: "array",
          description: "Previews use item and step numbers starting at 1, with no paths. Execution returns per-file receipts in CLI JSON and the saved manifest.",
        },
      },
    },
  },
};
