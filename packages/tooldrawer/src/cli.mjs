import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { addAbortSignal } from "node:stream";
import { parseArgs as readArgs } from "node:util";
import { CODES, EXIT_CODES, IN_CHECKOUT, ToolError, batchError, batchExitCode, inputError, serializeError } from "./core/errors.mjs";
import { aboutTool } from "./cli-list.mjs";
import { BATCH, LOCAL_TOOLS, findTool } from "./catalog.mjs";
import { MAX_AUDIO_HOURS, MAX_SPEAKERS, MAX_VIDEO_MINUTES } from "./core/composition.mjs";
import { NO_SPEECH_COUNT, isNoSpeech } from "./core/speech-warning.mjs";
import { VERSION } from "./version.mjs";
import { retiredCommand, suggestCommand, websiteOnly } from "./suggest.mjs";
import { LOCAL_NAME, LOCAL_NPX } from "./shared/connectors.js";
import { getVoice, VOICES } from "./tools/voices.mjs";

const TOOL_NAMES = LOCAL_TOOLS.map((tool) => tool.cliName).join(", ");
const viaNpx = () => process.env.npm_command === "exec" && process.env.npm_lifecycle_event === "npx";
// The names the MCP server uses work as commands too, and so do the usual flags.
const COMMAND_ALIASES = new Map([
  ...[...LOCAL_TOOLS, BATCH].map((tool) => [tool.mcpName, tool.cliName]),
  ["-h", "help"], ["--help", "help"], ["-v", "version"], ["--version", "version"],
  ["capabilities", "schema"],
]);

const REMOVE_SERVER = `To disconnect an app, remove ${LOCAL_NAME} from its MCP settings and restart it.`;
const REMOVE_GLOBAL = "If you installed the CLI globally with npm, run `npm uninstall -g tooldrawer`.";

// A name this package once had, or that only the website has.
function movedError(name) {
  const retired = retiredCommand(name), page = websiteOnly(name);
  if (retired) return inputError(retired, "Run `tooldrawer --help` to see the commands in this release.");
  if (page) return inputError(`"${name}" runs in the browser, not from a terminal.`, `Open ${page}.`);
}

function unknownCommandError(name) {
  if (name.toLowerCase() === "uninstall") {
    return inputError("ToolDrawer has no uninstall command. Nothing changed.", `${REMOVE_SERVER} ${REMOVE_GLOBAL}`);
  }
  const moved = movedError(name);
  if (moved) return moved;
  const suggestion = suggestCommand(name);
  return inputError(
    `Unknown command "${name}".`,
    suggestion
      ? `Did you mean \`tooldrawer ${suggestion}\`? Run \`tooldrawer --help\` to see all commands.`
      : "Run `tooldrawer --help` to see all commands.",
    suggestion ? { suggestion } : undefined,
  );
}

function unknownToolError(name, valid = TOOL_NAMES) {
  const moved = movedError(name);
  if (moved) return moved;
  const suggestion = suggestCommand(name, { toolsOnly: true });
  return inputError(
    `Unknown tool "${name}".`,
    `${suggestion ? `Did you mean \`${suggestion}\`? ` : ""}Valid tools: ${valid}.`,
    suggestion ? { suggestion } : undefined,
  );
}

// Every command that takes --out takes --output too.
function parseArgs({ options, ...config }) {
  const parsed = readArgs({ ...config, options: options.out ? { ...options, output: { type: "string" } } : options });
  const { out, output } = parsed.values;
  if (options.out && output !== undefined) {
    if (out !== undefined) throw inputError("Provide either -o/--out or --output, not both.");
    parsed.values.out = output;
    delete parsed.values.output;
  }
  return parsed;
}

// Node's own sentence is about dashes. Only the option's name is safe to repeat, never its value.
function argumentError(err, command) {
  if (err.code !== "ERR_PARSE_ARGS_UNKNOWN_OPTION") return inputError(err.message);
  const [, name] = /^Unknown option '(--?[a-z0-9][a-z0-9-]{0,39})'/i.exec(err.message) ?? [];
  return inputError(name ? `${command} has no option ${name}.` : `${command} does not have that option.`,
    `Run \`tooldrawer ${command} --help\` to see its options.`);
}

// Example names, never the person's own.
const TWO_FILES = {
  transcribe: "talk.wav call.wav", "clean-audio": "talk.wav call.wav", "identify-speakers": "talk.wav call.wav", "remove-music": "talk.wav call.wav",
  cutout: "dog.jpg cup.jpg", upscale: "dog.jpg cup.jpg",
};
const oneFileError = (command) => inputError(`${command} takes one file at a time.`,
  `For several files, run \`tooldrawer batch ${TWO_FILES[command] ?? "talk.mp4 walk.mp4"} --steps ${command} -o finished\`. ` +
  "If it is one file with spaces in its name, put quotes around it.");

const VALID_FORMATS = new Set(["json", "text", "srt", "vtt"]);

function hasFlagBeforeDoubleDash(argv, flag) {
  for (const arg of argv) {
    if (arg === "--") break;
    if (arg === flag) return true;
  }
  return false;
}

// 7.25s, and 14:12 from a minute up.
const lasted = (seconds, digits = 2) => {
  if (seconds < 60) return `${seconds.toFixed(digits)}s`;
  const whole = Math.round(seconds), two = (n) => String(n).padStart(2, "0");
  const hours = Math.floor(whole / 3600), minutes = Math.floor(whole / 60) % 60;
  return `${hours ? `${hours}:${two(minutes)}` : minutes}:${two(whole % 60)}`;
};

function numberRangeLabel({ minimum: min = -Infinity, maximum: max = Infinity, exclusiveMinimum, exclusiveMaximum }) {
  const lo = exclusiveMinimum !== undefined
    ? `> ${exclusiveMinimum}`
    : Number.isFinite(min) ? `>= ${min}` : null;
  const hi = exclusiveMaximum !== undefined
    ? `< ${exclusiveMaximum}`
    : Number.isFinite(max) ? `<= ${max}` : null;
  if (exclusiveMinimum === undefined && exclusiveMaximum === undefined && Number.isFinite(min) && Number.isFinite(max)) {
    return `between ${min} and ${max}`;
  }
  if (lo && hi) return `${lo} and ${hi}`;
  return lo ?? hi ?? "a finite number";
}

// The limits are the ones in the catalog's schema for this option.
function parseFiniteNumber(raw, flagName, schema = {}) {
  if (raw === undefined) return undefined;
  const { type, minimum: min = -Infinity, maximum: max = Infinity, exclusiveMinimum, exclusiveMaximum } = schema;
  const trimmed = String(raw).trim();
  if (!trimmed) {
    throw inputError(`${flagName} requires a numeric value.`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    throw inputError(`${flagName} must be a valid number (received "${raw}").`);
  }
  if (type === "integer" && !Number.isInteger(num)) {
    throw inputError(`${flagName} must be an integer (received "${raw}").`);
  }
  const belowMin = exclusiveMinimum !== undefined ? num <= exclusiveMinimum : num < min;
  const aboveMax = exclusiveMaximum !== undefined ? num >= exclusiveMaximum : num > max;
  if (belowMin || aboveMax) {
    throw inputError(`${flagName} must be ${numberRangeLabel(schema)} (received ${num}).`);
  }
  return num;
}

function normalizeFormat(raw, flagName = "--format") {
  if (raw === undefined) return undefined;
  const val = String(raw).trim().toLowerCase();
  const mapped = val === "txt" ? "text" : val;
  if (!VALID_FORMATS.has(mapped)) {
    throw inputError(
      `Unsupported ${flagName} "${raw}".`,
      "Choose one of: json, text, srt, vtt.",
    );
  }
  return mapped;
}

// An agent's shell can hold stdin open without sending anything. Say so, and keep waiting.
async function readStreamText(stream, signal, onWait) {
  const { checkScriptSize, decodeScript } = await import("./core/speech-input.mjs");
  signal?.throwIfAborted();
  if (signal && typeof stream.destroy === "function") addAbortSignal(signal, stream);
  const chunks = [];
  let size = 0;
  const timer = setTimeout(onWait, 2000);
  try {
    for await (const chunk of stream) {
      clearTimeout(timer);
      const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += bytes.length;
      checkScriptSize(size);
      chunks.push(bytes);
    }
  } finally {
    clearTimeout(timer);
  }
  return decodeScript(Buffer.concat(chunks));
}

// The first signal lets a job close files, release locks and report cancellation.
// A second signal forces an exit even if a job is stuck. One Ctrl-C under npx
// arrives twice, from the terminal and from npm, so an echo of the first one
// does not count.
const SIGNAL_ECHO_MS = 500;
async function cancelOnSignal(run, reportStopped) {
  const controller = new AbortController();
  let first, leaving = false;
  const stop = (_name, number) => {
    if (!controller.signal.aborted) {
      first = performance.now();
      controller.abort();
      return;
    }
    if (performance.now() - first < SIGNAL_ECHO_MS) return;
    const leave = () => process.exit(128 + number);
    const report = !leaving && reportStopped();
    leaving = true;
    if (report) void report.finally(leave);
    else leave();
  };
  for (const name of ["SIGINT", "SIGTERM"]) process.on(name, stop);
  try {
    return await run(controller.signal);
  } finally {
    for (const name of ["SIGINT", "SIGTERM"]) process.off(name, stop);
  }
}

function mainHelpText() {
  const rows = LOCAL_TOOLS.map(
    (t) => `  ${t.cliName.padEnd(18)} ${t.summary}`,
  ).join("\n");

  return [
    `tooldrawer v${VERSION} — local AI CLI and stdio MCP server (zero uploads, zero API keys)`,
    "",
    "Usage:",
    "  tooldrawer <command> [arguments] [options]",
    "",
    "Quick commands (add --offline for cached models, --json for a receipt):",
    '  tooldrawer speak "Hello" -o voice.wav                         24 kHz mono PCM',
    "  tooldrawer transcribe audio.wav -o audio.txt                  text by extension",
    "  tooldrawer edit-video in.mp4 -o cut.mp4                       remove fillers and shorten pauses",
    "  tooldrawer reframe-video in.mp4 --size 720 -o tall.mp4        720x1280",
    "  tooldrawer add-captions tall.mp4 -o final.mp4                 gold word highlights",
    "",
    "AI Tools:",
    rows,
    "",
    "Many files:",
    "  batch         Run one or more tools over files and folders, and resume where it stopped",
    "",
    "Utility & Agent Commands:",
    "  capabilities  Show command schemas and supported file types as JSON",
    "  install       Add ToolDrawer to the AI apps on this computer",
    `  mcp           Start the local stdio MCP server (${LOCAL_TOOLS.length} tools plus run_batch)`,
    "  list          List all local tools, models, sizes, and example commands",
    "  schema [tool] Print JSON Schema input/output contracts for coding agents",
    "  cache         Prepare verified models for offline use, inspect or clear the cache",
    "  doctor        Check Node, FFmpeg, Chrome, the cache and which tools can run",
    "  help [cmd]    Show general help or help for a specific command",
    "",
    "Global Options:",
    "  --json        Emit strict JSON only to stdout ({ ok: true, ... } or { ok: false, error })",
    "  --offline     Run tools and batches with cached models only",
    "  --full        With --json on a single tool, print every field of a saved result",
    "  -q, --quiet   Suppress progress. Use --quiet with find-moments because -q sets the query.",
    "  -h, --help    Show help",
    "  -V, --version Print version",
    "",
    "Examples:",
    '  tooldrawer speak "Build passed." -v "warm female" -o done.wav --json',
    "  tooldrawer transcribe meeting.wav --format srt -o meeting.srt --json",
    "  tooldrawer upscale photo.jpg -o enlarged.png --json",
    "  tooldrawer cutout photo.jpg --bg transparent --trim -o subject.png --json",
    "  tooldrawer clean-audio memo.wav --shorten-pauses -o clean.wav --json",
    "  tooldrawer edit-video update.mp4 -o update-edited.mp4 --json",
    "  tooldrawer reframe-video interview.mp4 -o interview-vertical.mp4 --json",
    '  tooldrawer find-moments demo.mp4 -q "person holding up a red shoe" --top 5 --json',
    '  tooldrawer identify-speakers interview.wav --speakers "Host,Guest" -o speakers.json --json',
    "  tooldrawer remove-music vlog.mp4 -o vlog-voice.mp4 --json",
    "  tooldrawer batch recordings/ --steps edit-video,transcribe -o finished --format srt --json",
    "  tooldrawer mcp",
  ].join("\n");
}

// The beta server is started separately. Never accept a destination or
// put a prompt or reference file in the link.
const IMAGE_BETA_URL = "http://127.0.0.1:61548/generate-image?td_probe=audit";
const IMAGE_BETA_HELP = [
  "Usage: tooldrawer generate-image [--json]",
  "Print the local Image Generator beta link. The CLI does not generate images.",
  "Run npm run dev:flux:beta from the ToolDrawer repository, then open the link in a desktop browser with WebGPU.",
  "Enter your prompt there, check the image and save the PNG.",
].join("\n");

function isImageHandoff(name) {
  // The private preview launcher is available only in the source checkout.
  return name === "generate-image" && process.env.TOOLDRAWER_FLUX_BETA === "1" &&
    import.meta.url.endsWith("/packages/tooldrawer/src/cli.mjs") &&
    existsSync(new URL("../../../scripts/flux-dev.mjs", import.meta.url));
}

const COMMAND_HELP = {
  speak: [
    "Usage: tooldrawer speak [text] [options]",
    'Example: tooldrawer speak "Good morning." --voice Emma',
    "",
    "Synthesize English speech locally with Kokoro-82M into a 24 kHz mono WAV.",
    "Reads stdin automatically when no text argument or --text-file is provided.",
    "",
    "Options:",
    "  --text-file <path>   Read English script from a UTF-8 text file",
    "  -v, --voice <name>   Voice name or description, e.g. Emma (British). Default Heart (US)",
    `                       Voices: ${VOICES.map((voice) => voice.name).join(", ")}`,
    "  --speed <num>        Speaking rate baked into WAV (0.5–2.0, default: 1.0)",
    "  -o, --out <path>     Output WAV path (default: a name such as heart-1a2b3c4d.wav in this folder)",
    "  --overwrite          Replace the output file if it already exists",
    "  --compact            Use the compact ~35 MB weights (the default)",
    "  --no-compact         Use full quantized ~92 MB weights instead of ~35 MB compact",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Print a short receipt with the path, size and SHA-256",
    "  --full               With --json, print every field of the result",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  transcribe: [
    "Usage: tooldrawer transcribe <file> [options]",
    "Example: tooldrawer transcribe talk.m4a -o talk.txt",
    "",
    `Transcribe English audio or video locally with Moonshine Tiny (up to ${MAX_AUDIO_HOURS} hours).`,
    "",
    "Options:",
    "  -o, --out <path>     Write transcript to a file instead of printing raw text",
    "  --overwrite          Replace the output file if it already exists",
    "  --format <fmt>       Output format: text | json | srt | vtt (txt is an alias for",
    "                       text; default: from the --out file name, otherwise text).",
    "                       text is one paragraph without times; the others have them",
    `  --word-timestamps    Time words for add-captions with Cohere (up to ${MAX_VIDEO_MINUTES} minutes, ~547 MB).`,
    "                       Save as .json to keep individual word times.",
    "  --no-cache           Skip reading and saving recognized words with --word-timestamps",
    "  --chunk-sec <num>    Moonshine chunk window in seconds (5–30, default: 25)",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Emit JSON only to stdout. With --out it is a short receipt",
    "                       with the path; without --out it holds the transcript",
    "  --full               With --json and --out, include the whole transcript too",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  upscale: [
    "Usage: tooldrawer upscale <file> [options]",
    "Example: tooldrawer upscale dog.jpg",
    "",
    "Enlarge a still image up to 4×. Choose up to 12 MB, 1,024 pixels per side and 600,000 pixels total.",
    "PNG, JPEG, WebP, HEIC, AVIF, TIFF or GIF. HEIC needs ffmpeg with HEVC.",
    "Existing transparency is kept. Skip cutout if the background is already clear.",
    "",
    "Options:",
    "  -o, --out <file>     Output PNG path (default: <name>-upscaled.png beside the picture)",
    "  --overwrite          Replace the output file if it already exists",
    "  --width <px>         Export width up to 4× the original (default), preserving aspect ratio",
    "  --detail <0-100>     Strength of added detail (default 50)",
    "  --offline            Use only cached model files",
    "  --json               Print a short JSON receipt with the path",
    "  --full               With --json, print every field of the result",
    "  -q, --quiet          Suppress progress and print only the output path",
    "  -h, --help           Show this help",
  ].join("\n"),

  cutout: [
    "Usage: tooldrawer cutout <file> [options]",
    "Example: tooldrawer cutout dog.jpg",
    "",
    "Remove photo backgrounds locally with OR-MBG ONNX and export a PNG.",
    "PNG, JPEG, WebP, HEIC, AVIF, TIFF or GIF. HEIC needs ffmpeg with HEVC.",
    "",
    "Options:",
    "  -o, --out <path>     Output PNG path (default: <name>-cutout.png beside the photo)",
    "  --overwrite          Replace the output file if it already exists",
    "  --bg, --background <value>",
    "                       Background fill: transparent | white | dark | #hex (default: transparent)",
    "  --solid-background   Remove a uniform outer background, keeping enclosed details",
    "  --trim               Trim transparent padding around the subject",
    "  --square <px>        Center cutout on a square canvas of <px> x <px>",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Print a short receipt with the path, size and SHA-256",
    "  --full               With --json, print every field of the result",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  "clean-audio": [
    "Usage: tooldrawer clean-audio <file> [options]",
    "Example: tooldrawer clean-audio talk.m4a",
    "",
    "Denoise voice recordings up to 12 hours long with bundled RNNoise WASM and export a 48 kHz WAV.",
    "--shorten-pauses runs after noise reduction, which lowers the room tone so quiet gaps",
    "can be found. It cuts only gaps between words, keeps the sound around each word and",
    "crossfades the room tone, where a fixed-level silence filter can clip quiet word endings.",
    "",
    "Options:",
    "  -o, --out <path>     Output WAV path (default: <name>-clean.wav beside the recording)",
    "  --overwrite          Replace the output file if it already exists",
    "  --shorten-pauses     Shorten long silent intervals between words",
    "  --keep-ms <num>      With --shorten-pauses, pause length to retain in ms (default: 450)",
    "  --min-ms <num>       With --shorten-pauses, minimum quiet interval to shorten in ms (default: 900)",
    "  --offline            Skip diagnostics. The bundled runtime needs no model download.",
    "  --json               Print a short receipt with the path, size and SHA-256",
    "  --full               With --json, print every field of the result",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  "add-captions": [
    "Usage: tooldrawer add-captions <file> [options]",
    "Example: tooldrawer add-captions talk.mp4 --style karaoke",
    "Burn word-timed English captions into MP4, up to 30 minutes. Uses Chrome by default.",
    "FFmpeg and ffprobe can take over if Chrome cannot start or encode MP4.",
    "Previews and dry runs require FFmpeg and ffprobe.",
    "  --config <file>      JSON style options using the same keys as local MCP",
    "  --font <family>      Installed font family, --font-size <pixels> sets the size (8–256)",
    "  --highlight-color <#RRGGBB>  Override preset accent, --text-color <#RRGGBB> for plain words",
    "  --max-words <n>      Up to 12 words per phrase, --max-lines 1 or 2 (default 2)",
    "  --safe-margin <n>    Horizontal inset per side, e.g. 10% or 0.1",
    "  --preview-start <s>  Start of preview, with --preview-duration <s> (seconds, FFmpeg only)",
    "  --position <name>    auto (default), top, center or bottom",
    "  --transcript <file>  Timed JSON or SRT/VTT (word timing estimated within subtitle cues)",
    "  --no-cache           Skip reading and saving recognized words",
    "  --progress-json      Send progress as JSON lines on stderr",
    "  --dry-run            Check inputs and return plannedOutput in JSON without saving a video",
    "  --format mp4         H.264 video with AAC audio when present",
    "  -o, --out <path>     Save as <name>-captioned.mp4 by default",
    "  --style <name>       highlight (default), karaoke, classic, stack, editorial, solo",
    "  --color <name>       gold (default), mint, pink, sky, white",
    "  --layout-file <file> Center captions between speakers in split scenes from Reframe Video JSON",
    "  --words <file>       Alias for --transcript. Choose either flag.",
    "  --offline            Use cached models only",
    "  --overwrite          Replace an existing output",
    "  --json               Return a short file receipt",
    "  --full               Include SRT and timed words with --json for review and reuse",
    "  -q, --quiet          Suppress progress",
    "  -h, --help           Show this help",
  ].join("\n"),
  "edit-video": [
    "Usage: tooldrawer edit-video <file> [options]",
    "Example: tooldrawer edit-video talk.mp4",
    "",
    "Cut filler words, long pauses and any words you choose from an English talking-head",
    "video up to 30 minutes long, and save a new H.264/AAC MP4. The original stays as it was.",
    "",
    "To choose words, run --analyze-only first. It numbers every word and pause. Then pass",
    "the numbers with --cut. Every run edits the original, so pass all the cuts to keep.",
    "",
    "If Chrome cannot start or encode MP4, FFmpeg and ffprobe can take over",
    "for clips up to 5 minutes and 4,096 pixels per side.",
    "Longer clips need desktop Google Chrome that can make H.264 video and AAC sound. Chrome on a Mac",
    "or Windows computer normally can. Chrome on Linux usually cannot make AAC.",
    "Chrome runs in the background and opens no window.",
    "Check yours with `tooldrawer doctor`.",
    "The first run downloads about 580 MB of model files. The video is never uploaded.",
    "",
    "The whole video is re-encoded, even with nothing to cut. A picture too large for",
    "Chrome's encoder is made smaller, and HDR becomes standard color (SDR).",
    "Doubtful cuts, such as a pause where the picture changes, stay in the video and are",
    "counted in `held`. Time before the first word and after the last always stays in.",
    "",
    "Options:",
    "  -o, --out <path>     Output MP4 path (default: <name>-edited.mp4)",
    "  --overwrite          Replace the output file if it already exists",
    "  --keep-fillers       Only shorten pauses",
    "  --keep-pauses        Only cut filler words",
    "  --analyze-only       Print the numbered transcript and save no video",
    "  --cut <from-to>      Cut these numbers, such as 12-16 or 40 (repeat for more)",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Print a short receipt with the path, size and SHA-256",
    "  --full               With --json, print every field of the result",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
    "",
    "Cut a false start:",
    "  tooldrawer edit-video update.mp4 --analyze-only",
    "  tooldrawer edit-video update.mp4 --cut 12-16 --cut 40 -o update-edited.mp4 --json",
    "",
    "The saved MP4 works as input for the next command (transcribe needs ffmpeg for MP4):",
    "  tooldrawer edit-video update.mp4 -o update-edited.mp4 --json",
    "  tooldrawer transcribe update-edited.mp4 -o update.srt --json",
  ].join("\n"),

  "reframe-video": [
    "Usage: tooldrawer reframe-video <file> [options]",
    "Example: tooldrawer reframe-video talk.mp4",
    "",
    "Turn a wide video up to 30 minutes long into a vertical 9:16 MP4 (720x1280 or 1080x1920)",
    "that follows whoever is speaking. The length and sound stay the same, and so does",
    "the original file.",
    "",
    "Uses Google Chrome by default so saved frames match the website. Falls back to FFmpeg",
    "with libx264, AAC and ffprobe if Chrome cannot launch or encode MP4.",
    "Set TOOLDRAWER_VIDEO_ENGINE=ffmpeg to request FFmpeg directly.",
    "Check yours with `tooldrawer doctor`.",
    "Speaker tracking downloads about 23 MB on first use. The video is never uploaded.",
    "",
    "The choice of speaker can be wrong. Inspect scenes with --analyze-only, adjust scenes",
    "or time ranges with --overrides (reusing the automatic local analysis cache), or open",
    "https://tooldrawer.app/reframe-video in desktop Chrome for a visual preview.",
    "If the check of who is speaking cannot finish, the video is still saved. A warning says",
    "so, --json has speakerChecked: false, and the next run checks again.",
    "A 720p source saves at 720x1280, and 1080p or larger at 1080x1920, unless --size is set.",
    "",
    "Options:",
    "  -o, --out <path>          Output MP4 path (default: <name>-vertical.mp4)",
    "  --mode <mode>             auto   follow the speaker (default)",
    "                            split  stack two people; a scene with one keeps following them",
    "                            fit    keep the whole picture over a blurred copy without tracking",
    "  --size <720|1080>         Output width in pixels (720x1280 or 1080x1920)",
    "  --no-auto-split           Disable automatic split screen during crosstalk in auto mode",
    "  --analyze-only            Inspect detected scenes and speakers without encoding an MP4",
    "  --overrides <json>        JSON array of per-scene or time-range framing overrides",
    "  --overrides-file <path>   Read overrides JSON array from a UTF-8 file",
    "  --analysis-out <path>     Save raw JSON when the run uses scene analysis",
    "  --analysis-in <path>      Reuse an analysis file saved from this same video and skip ML analysis",
    "  --no-analysis-cache       Bypass reading/writing the automatic local analysis cache",
    "  --overwrite               Replace existing output files",
    "  --offline                 Fail instead of downloading missing model files",
    "  --json                    Print a file receipt or, with --analyze-only, the scenes",
    "  --full                    With --json, print every field including detected scenes",
    "  -q, --quiet               Suppress stderr progress logs",
    "  -h, --help                Show this help",
    "",
    "Inspect scenes first, then override a scene quickly from cache:",
    "  tooldrawer reframe-video interview.mp4 --analyze-only --size 1080 --json",
    '  tooldrawer reframe-video interview.mp4 --overrides \'[{"scene":2,"speaker":"right"}]\' --size 1080 -o interview-vertical.mp4 --json',
    "Every run starts from the automatic framing, so pass all the overrides to keep, new ones",
    "last. Scene numbers count the scenes before any override, with the same --mode, --size and",
    "--no-auto-split. Use start and end when scene is null (#- in text). The scene was cut",
    "or joined, or the analysis was skipped or unreliable.",
    "",
    "Cut the words first, then change the shape:",
    "  tooldrawer edit-video talk.mp4 -o talk-edited.mp4 --json",
    "  tooldrawer reframe-video talk-edited.mp4 -o talk-vertical.mp4 --json",
  ].join("\n"),

  "find-moments": [
    "Usage: tooldrawer find-moments <video> [options]",
    'Example: tooldrawer find-moments trip.mp4 --query "a dog on the beach"',
    "",
    "Search a local video by plain-English query, multiple queries, reference photo or",
    "automatic highlights using TinyCLIP ViT-40M-32 (ONNX). Requires ffmpeg on PATH.",
    "The first run downloads ~89 MB once and caches frame embeddings locally for fast re-queries.",
    "",
    "Options:",
    "  -q, --query <text>     Plain-English visual query (repeatable for multiple queries)",
    "  --image <path>         Match moments visually similar to a local reference photo",
    "  --highlights           Find highlights (default without a query or image)",
    "  --top <n>              Maximum ranked moments to return (1-25, default: 5)",
    "  --fps <num>            Frame sampling rate (0.1-2.0, default: adaptive 1.0/0.5/0.25)",
    "  --pad <sec>            Padding before and after each matched range in seconds (0-60, default: 2)",
    "  --min-score <num>      Similarity floor from -1 to 1 (text 0.16, image 0.35, ignored for highlights)",
    "  --start <sec>          Start time of search window in seconds (default: 0)",
    "  --end <sec>            End time of search window in seconds (greater than 0 and --start)",
    "  --export-clips <dir>   Export each matched moment as an MP4 clip into <dir>",
    "  --thumbnails <dir>     Save a JPEG thumbnail at each moment's peak frame into <dir>",
    "  --no-index-cache       Skip reading and writing the cached frame-embedding index",
    "  -o, --out <path>       Save ranked moments and YouTube chapters as JSON (default: only print them)",
    "  --output <path>        Alias for --out",
    "  --overwrite            Replace existing output, clip or thumbnail files",
    "  --offline              Fail instead of downloading missing model files",
    "  --json                 Emit JSON only to stdout",
    "  --full                 Add per-query lists to saved JSON. With --json, return them and chapters.",
    "  --quiet                Hide progress. With -o, print only the report path unless --json is set",
    "  -h, --help             Show this help",
  ].join("\n"),

  "identify-speakers": [
    "Usage: tooldrawer identify-speakers <file> [options]",
    'Example: tooldrawer identify-speakers call.wav --speakers "Host,Guest"',
    "",
    `Identify who speaks and when (up to ${MAX_SPEAKERS} speakers) in a local audio or video recording`,
    "using Nemotron-3-Diarization (Q4 ONNX). WAV works natively; other formats need ffmpeg.",
    "The first run downloads ~83 MB once. Optionally align an existing JSON, SRT or VTT transcript.",
    "",
    "Options:",
    "  -o, --out <path>       Destination file path (default: <name>-speakers.<format>)",
    "  --output <path>        Alias for --out",
    "  --format <fmt>         json | srt | vtt | txt (alias: text). Defaults to the file extension or json.",
    "  --transcript <path>    Align detected speakers with a ToolDrawer JSON, SRT or VTT transcript",
    "  --speakers <a,b,...>   Comma-separated custom speaker names in order of appearance",
    "  --speaker <name>       Custom speaker name (repeatable; combines with --speakers)",
    `  --max-speakers <1-${MAX_SPEAKERS}>   Maximum number of speakers to keep (default: ${MAX_SPEAKERS})`,
    "  --min-turn <sec>       Minimum speaking turn length in seconds (0.05-30, default: 0.25)",
    "  --overwrite            Replace the output file if it already exists",
    "  --offline              Fail instead of downloading missing model files",
    "  --json                 Emit a short JSON receipt with speaker breakdown and counts",
    "  --full                 With --json, include the full timed turns array",
    "  -q, --quiet            Suppress stderr progress logs",
    "  -h, --help             Show this help",
  ].join("\n"),

  "remove-music": [
    "Usage: tooldrawer remove-music <file> [options]",
    "Example: tooldrawer remove-music talk.mp4",
    "",
    "Separate speech from background music locally using SCNet (ONNX) at 44.1 kHz stereo.",
    "WAV works natively; MP3, M4A, FLAC, OGG and video files (MP4, M4V, MOV, MKV, WebM) need ffmpeg.",
    "Video inputs copy the original video stream by default unless the output ends in .wav.",
    "",
    "Options:",
    "  -o, --out <path>       Output path (default beside the file: <name>-voice.wav, or <name>-no-music with a video's ending)",
    "  --output <path>        Alias for --out",
    "  --stem <name>          Which stem to save: voice (default) | music | both",
    "  --music-output <path>  Destination .wav path for the separated music stem",
    "  --keep-video           Copy the video stream with the separated audio. Requires video output.",
    "  --audio-only           Export a 44.1 kHz stereo WAV even when the input is a video",
    "  --overwrite            Replace existing output files",
    "  --offline              Fail instead of downloading missing model files",
    "  --json                 Emit a short JSON receipt with path and separation metrics",
    "  --full                 With --json, print every field of the result",
    "  -q, --quiet            Suppress stderr progress logs",
    "  -h, --help             Show this help",
  ].join("\n"),

  batch: [
    "Usage: tooldrawer batch <file-or-folder>... --steps <tool,tool> -o <folder> [options]",
    "",
    "Run the same steps over many files on this computer. Each step opens the file the",
    "step before it saved. A file that fails does not stop the others, unless you pass",
    "--fail-fast. Run the same command again to continue: finished files are skipped",
    "and failed ones are retried. A folder adds the files directly inside it that the",
    "first step can open.",
    "",
    "Options:",
    "  --steps <a,b>        Tools to run in order, by command name, separated by commas",
    "  -o, --out <folder>   Folder for the results and the manifest",
    "  -v, --voice <name>   Voice for every speak step, e.g. Emma (British)",
    "  --width <px>         Width for every upscale step, up to 4× the input",
    "  --keep-pauses        Edit videos for fillers only",
    "  --solid-background   Cut out only the flat background touching the border",
    "  --format <fmt>       Output format for transcribe or identify-speakers: text | json | srt | vtt",
    "                       (txt is an alias for text; identify-speakers also accepts txt as canonical)",
    "  --dry-run            Check files, conflicts and tool readiness offline without writing or showing paths",
    "  --fail-fast          Stop after the first file that fails; the rest stay pending",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Emit counts, per-file receipts and the manifest path as JSON only to stdout",
    "  -q, --quiet          Suppress progress and print only the output folder",
    "  -h, --help           Show this help",
    "",
    "Each step saves a file. A short hash separates inputs with the same name.",
    "SRT and VTT files share the preceding media file's name. Check the",
    "manifest for exact paths. Review captions against the source script.",
    "Skipped files are included in succeeded. Fix failures before retrying.",
    "For a preview, check blocked and readiness.tools before running. A successful",
    "preview can still find missing models. Item and step numbers start at 1.",
    "",
    "Examples:",
    "  tooldrawer batch scripts/ --steps speak,transcribe --format vtt -o narrated",
    "  tooldrawer batch memos/ --steps transcribe,speak -o readings",
    "  tooldrawer batch photos/ --steps upscale,cutout -o products",
    "  tooldrawer batch recordings/ --steps edit-video,transcribe -o finished --format srt --json",
  ].join("\n"),

  install: [
    "Usage: tooldrawer install [client] [options]",
    "",
    "Add the local MCP server to your AI apps, then start it once to check it.",
    "Also install a personal ToolDrawer skill: Claude Code in ~/.claude, Codex in",
    "$CODEX_HOME (default ~/.codex), Gemini CLI in ~/.gemini, Cursor in ~/.cursor,",
    "plus a shared ~/.agents copy other compatible agents can discover.",
    "Without a client it sets up every supported app it finds. It shows each change",
    "and asks first, saves a backup of a file it edits, and keeps your other servers.",
    "",
    "Clients: claude-code, codex, gemini, cursor, vscode, claude-desktop",
    "You can also use the names VS Code, Gemini CLI and Codex CLI.",
    "",
    "For a separate profile, use a local copy of ToolDrawer that will stay in place.",
    "  tooldrawer install cursor --config ./mcp.json --dry-run",
    "  tooldrawer install cursor --config ./mcp.json --yes",
    "This checks the current copy without npx and writes only the named settings",
    "file and its backup. It skips app discovery, client commands and skills.",
    "",
    "Options:",
    "  --config <file>  One Codex .toml file or a .json file for claude-code,",
    "                   claude-desktop, gemini, cursor, vscode, windsurf, lmstudio,",
    "                   cline or zed",
    "  --no-skill       Set up only the MCP server",
    "  --refresh-skill  Update existing, unedited guides only. Without a client,",
    "                   check all supported skill folders. Leave MCP settings alone.",
    "                   Use separately from --config.",
    "  --dry-run        Show the changes and make none",
    "  -y, --yes        Make the changes without asking (needed outside a terminal)",
    "  --json           Print only JSON. Use with --yes or --dry-run",
    "",
    REMOVE_SERVER,
    REMOVE_GLOBAL,
  ].join("\n"),

  mcp: [
    "Usage: tooldrawer mcp [--two-stage]",
    "",
    `Start ToolDrawer's stdio MCP server exposing ${LOCAL_TOOLS.length} local tools plus run_batch:`,
    "  " + LOCAL_TOOLS.map(t => t.mcpName).join(", "),
    "",
    "  --two-stage  List only find_tool, run_tool and run_batch. Known jobs",
    "               still work by name. Query find_tool for a job's schema.",
  ].join("\n"),

  list: [
    "Usage: tooldrawer list [--query <task> [--limit <n>]] [--json]",
    "       tooldrawer list --json --index [--query <task> [--limit <n>]]",
    "",
    "List local commands and MCP tools with model, size and example invocation.",
    "Use --json --index for just the command names and what each one does.",
    "Use --query to find matching tools. Run tooldrawer schema <command> for details.",
  ].join("\n"),

  schema: [
    "Usage: tooldrawer schema [tool]",
    "",
    "Print JSON Schema contracts for one tool or all tools to stdout.",
    "Accepts CLI names or MCP names (e.g. clean-audio or clean_audio).",
  ].join("\n"),

  cache: [
    "Usage: tooldrawer cache [status|clear] [--json]",
    "       tooldrawer cache prepare <tool|all> [--voice name] [--no-compact] [--skip-check] [--offline] [--json]",
    `Prepare one of: ${TOOL_NAMES}, or all.`,
    "edit-video downloads about 580 MB and reframe-video about 23 MB, so each first",
    "checks for a supported MP4 encoder and stops if not. --skip-check saves the",
    "files anyway, for example to copy the cache to another computer.",
    "",
    "Inspect or clear local models, recognized words and scene analyses (~/.cache/tooldrawer).",
    "Override cache location with TOOLDRAWER_CACHE_DIR or XDG_CACHE_HOME.",
  ].join("\n"),

  doctor: [
    "Usage: tooldrawer doctor [--json] [--read-only] [--offline] [--site <url>]",
    "",
    "Check that this machine can run the local tools: Node version, OS and CPU,",
    "a writable model cache, free disk, FFmpeg (encoders, ffprobe, canvas), Chrome",
    "H.264/AAC MP4 encoding, verified model files, and a ready / needs-model-download",
    "/ degraded / unavailable status for each of the 11 tools with a next step.",
    "With --json, read `tools[]` (and `summary`) for agents; `labels` is counts and",
    "fixed enums only, never a cache path or file name.",
    "Use --read-only for a private check without writes, network access or program launches.",
    "",
    "Options:",
    "  --read-only   Hide paths and inspect permissions and installed runtimes offline",
    "  --offline     Skip network checks but test cache writes and video encoders",
    "  --site <url>  Site to compare with (default: TOOLDRAWER_SITE or https://tooldrawer.app)",
    "  --json        Emit the report as JSON only to stdout",
    "",
    "Exit codes: 0 ready (warnings and unavailable tools allowed), 1 cache not writable,",
    "3 model host unreachable with models missing, 4 Node too old.",
  ].join("\n"),

  help: [
    "Usage: tooldrawer help [command] [--json]",
    "",
    "Show general help, or help for one command.",
  ].join("\n"),

  version: [
    "Usage: tooldrawer version [--json]",
    "",
    "Print the version.",
  ].join("\n"),
};

const toolContract = (tool) => ({ ...aboutTool(tool), ...tool.jsonSchema });

function formatBatchPreview(result, formatBytes) {
  const { total, wouldRun, skipped, blocked, pending, collisions, unsupported, omitted, estimatedDownloadBytes, readiness } = result;
  const lines = [
    `Dry run · ${total} file${total === 1 ? "" : "s"} · ${wouldRun} to process · ${skipped} already done · ${blocked} blocked · ${pending} pending`,
    `Output conflicts ${collisions} · unsupported inputs ${unsupported} · excluded files ${omitted.files} · excluded subfolders ${omitted.folders}`,
  ];
  if (readiness.fix) lines.push(readiness.fix);
  for (const row of readiness.tools) {
    const tool = row.voice ? `${row.tool} (${getVoice(row.voice).name})` : row.tool;
    const status = row.warnings.includes("script_captions_possible") ? "may need a model download"
      : row.status === "needs-model-download" ? "needs a model download" : row.status;
    lines.push(`${tool} · ${status}${row.fix ? ". " + row.fix : ""}`);
  }
  lines.push(`Estimated model downloads: ${formatBytes(estimatedDownloadBytes)}. No files written or downloaded.`);
  for (const item of result.items) {
    if (["would_run", "already_done", "fail_fast"].includes(item.reason)) continue;
    lines.push(`Item ${item.index}${item.conflictStep ? ", step " + item.conflictStep : ""} · ${item.reason.replaceAll("_", " ")}`);
  }
  return lines.join("\n");
}

const FAILURES_SHOWN = 5;

const isKnownFailure = ({ code }) => Object.hasOwn(CODES, code) && code !== "error";

// The reason alone, for an agent. A path in it, or a system's own words, stay in the saved list.
function failureReason(error) {
  if (!error?.message || !isKnownFailure(error)) return undefined;
  const reason = error.message.replace(/: (?:[/~]|[a-z]:[/\\]|\\\\)[^]*$/i, ".");
  return /(?:^|\s)(?:[/~]|[a-z]:[/\\]|\\\\)\S/i.test(reason) ? undefined : reason;
}

// Which files failed, why, and what to do. The words are the tools' own. A system
// error or anything unexpected keeps its text in the saved list.
function formatBatchFailures(failures, items) {
  const lines = failures.slice(0, FAILURES_SHOWN).map((item) => {
    const { inputPath, error } = item;
    const name = basename(inputPath);
    // Count successful and pending names too. Use the manifest order without printing folders.
    const duplicate = items.some(other => other !== item && other.inputPath && basename(other.inputPath) === name);
    const label = duplicate ? `${name} (item ${items.indexOf(item) + 1})` : name;
    const { step, code, message = "" } = error;
    const why = isKnownFailure(error) && message ? message.replace(`: ${inputPath}`, ".") : `This step did not finish (${code}).`;
    return `Failed: ${label} (${step}): ${why}`;
  });
  const more = failures.length - FAILURES_SHOWN;
  if (more > 0) lines.push(`and ${more} more`);
  // A bad file needs fixing. A full drive, a lost connection or a file in the way has its own fix.
  const ownFix = ["output_conflict", "input_changed"];
  const hints = new Set(failures.map(({ error, reason }) =>
    error.code === "invalid_input" && !ownFix.includes(reason) ? undefined : error.hint));
  const [hint] = hints.size === 1 ? hints : [];
  lines.push(hint ?? `Fix or remove ${failures.length === 1 ? "it" : "them"}, then run the same command again. Finished files are kept.`);
  return lines.join("\n");
}

function formatHumanList() {
  const lines = [`ToolDrawer local tools (v${VERSION})`, ""];
  for (const tool of [...LOCAL_TOOLS, BATCH]) {
    lines.push(`${tool.cliName}  (MCP: ${tool.mcpName}) — ${tool.title}`);
    if (tool.model) lines.push(`  Model:   ${tool.model} (${tool.approxSize})`);
    lines.push(`  Summary: ${tool.summary}`);
    lines.push(`  Example: ${tool.exampleCli}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

// Agents can keep --offline and --quiet on when looking up the next command.
const PRINT_OPTIONS = {
  json: { type: "boolean" }, quiet: { type: "boolean", short: "q" },
  offline: { type: "boolean" }, help: { type: "boolean", short: "h" },
};
const HELP_OPTIONS = { ...PRINT_OPTIONS, full: { type: "boolean" } };

// Global options work before the command too: tooldrawer --json speak "Hi".
function commandFirst(argv) {
  const at = argv.findIndex((arg) => !["--json", "-q", "--quiet", "--full", "--offline"].includes(arg));
  if (at <= 0) return argv;
  const cmd = COMMAND_ALIASES.get(argv[at].toLowerCase()) ?? argv[at].toLowerCase();
  const leading = cmd === "find-moments"
    ? argv.slice(0, at).map((arg) => (arg === "-q" ? "--quiet" : arg))
    : argv.slice(0, at);
  return [argv[at], ...leading, ...argv.slice(at + 1)];
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  argv = commandFirst(argv.map(String));
  const first = COMMAND_ALIASES.get(argv[0]?.toLowerCase()) ?? argv[0]?.toLowerCase();
  // These commands only print catalog data, even on errors. Offline jobs still
  // need delivery tracking so their receipts can name the source of a model.
  if (!first || isImageHandoff(first) || ["help", "version", "list", "schema"].includes(first)) return executeCli(argv, io);

  const runtime = await import("./cli-runtime.mjs");
  const tool = LOCAL_TOOLS.find(t => t.cliName === first);
  // Only quiet can precede help in a short option group. For find-moments
  // -q takes a query instead, so -qh searches for the literal "h".
  const helpGroup = first === "find-moments" ? /^-h/ : /^-q*h/;
  const end = argv.indexOf("--");
  const options = end < 0 ? argv : argv.slice(0, end);
  const skip = (!tool && first !== "batch") || (first === "batch" && options.includes("--dry-run")) ||
    options.some(arg => arg === "--offline" || arg === "--help" || helpGroup.test(arg));
  const execute = (job) => runtime.trackDelivery(() => executeCli(argv, job, runtime));
  const run = (job) => skip ? execute(job)
    : runtime.measure(tool?.cliName ?? "batch", VERSION, null, false, () => execute(job));
  const prepares = first === "cache" && argv.some(arg => arg.toLowerCase() === "prepare");
  if (io.signal || (!tool && first !== "batch" && !prepares)) return run(io);
  // The report goes out while signals are still handled, or an echo would cut it off.
  return cancelOnSignal(signal => run({ ...io, signal }), runtime.reportStopped);
}

async function executeCli(args, io, runtime = {}) {
  const { createProgressLogger, deliveryFields, ensureReadableFile, formatBytes, foundMusic, noteFailure, receiptFor, batchItemReceipt, withoutBytes } = runtime;
  // Files given with an option. "File not found." alone would mean the recording.
  let sideFiles = {};
  const missingSideFile = async () => {
    for (const [name, path] of Object.entries(sideFiles)) {
      const err = path && await ensureReadableFile(path).then(() => null, (cause) => cause);
      if (err?.message === "File not found.") return inputError(`The --${name} file was not found.`, err.hint);
    }
  };
  const stdin = io.stdin ?? process.stdin;
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const signal = io.signal;

  const writeOut = (text) => {
    const str = String(text ?? "");
    stdout.write(str.endsWith("\n") ? str : `${str}\n`);
  };

  const writeErr = (text, quiet = false) => {
    if (quiet) return;
    const str = String(text ?? "");
    stderr.write(str.endsWith("\n") ? str : `${str}\n`);
  };

  // A saved result answers --json with a short receipt, so the file's contents
  // stay out of an agent's context until it asks for them with --full.
  // Nothing saved means the reply is the only copy, so it is always complete.
  // `more` holds fields the short receipt leaves out but nobody should miss.
  const writeSaved = (cliName, result, full, more) => {
    const path = result.path ?? result.outputPath;
    const body = path && !full ? receiptFor(cliName, result) : { ...withoutBytes(result), path, outputPath: path };
    writeOut(JSON.stringify({ ok: true, ...body, ...more, ...deliveryFields() }));
  };

  const first = args[0] || "help";
  const rawCommand = first.toLowerCase();
  const command = COMMAND_ALIASES.get(rawCommand) ?? rawCommand;
  const rest = args.slice(1);
  const wantsJson = hasFlagBeforeDoubleDash(args, "--json");
  const preview = command === "batch" && hasFlagBeforeDoubleDash(rest, "--dry-run");
  let previewStarted = false;
  let jsonMode = command === "schema" || wantsJson;
  const schema = (command === "batch" ? BATCH : findTool(command))?.jsonSchema.input.properties;

  const writeHelp = (name) => {
    const help = isImageHandoff(name) ? IMAGE_BETA_HELP : name ? COMMAND_HELP[name] : mainHelpText();
    writeOut(wantsJson ? JSON.stringify({ ok: true, command: name, help }) : help);
  };

  try {
    switch (command) {
      case "help": {
        const { values, positionals } = parseArgs({ args: rest, strict: true, allowPositionals: true, options: HELP_OPTIONS });
        if (positionals.length > 1) throw inputError("Expected at most one command name.", "Usage: tooldrawer help [command]");
        const typed = positionals[0] ?? (values.help ? command : undefined);
        const name = COMMAND_ALIASES.get(typed?.toLowerCase()) ?? typed?.toLowerCase();
        if (typed && !isImageHandoff(name) && !Object.hasOwn(COMMAND_HELP, name)) throw unknownCommandError(typed);
        writeHelp(name);
        return EXIT_CODES.OK;
      }

      case "generate-image": {
        if (!isImageHandoff(command)) throw unknownCommandError(first);
        let values;
        try {
          ({ values } = parseArgs({ args: rest, strict: true, allowPositionals: false, options: HELP_OPTIONS }));
        } catch {
          // Parser errors can echo private input.
          throw inputError("This command only prints a link. Enter prompts and choose reference images in the browser.");
        }
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        writeOut(wantsJson
          ? JSON.stringify({ ok: true, command, mode: "browser-handoff", url: IMAGE_BETA_URL, generated: false })
          : IMAGE_BETA_URL);
        return EXIT_CODES.OK;
      }

      case "version": {
        const { values } = parseArgs({ args: rest, strict: true, allowPositionals: false, options: HELP_OPTIONS });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        writeOut(values.json ? JSON.stringify({ ok: true, name: "tooldrawer", version: VERSION }) : VERSION);
        return EXIT_CODES.OK;
      }

      case "list": {
        const { values } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: false,
          options: {
            ...PRINT_OPTIONS,
            index: { type: "boolean" },
            query: { type: "string" },
            limit: { type: "string" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        if (values.index && !jsonMode) {
          throw inputError("--index needs --json.", "Run `tooldrawer list --json --index`.");
        }
        const queryText = typeof values.query === "string" ? values.query.trim() : "";
        const limitVal = values.limit !== undefined
          ? parseFiniteNumber(values.limit, "--limit", { type: "integer", minimum: 1, maximum: 100 })
          : undefined;
        let listed = LOCAL_TOOLS;
        if (queryText) {
          // Discovery also loads the MCP SDK and Zod. Only a filtered list needs it.
          const { searchLocalTools } = await import("./mcp-discovery.mjs");
          listed = searchLocalTools(queryText, LOCAL_TOOLS, limitVal ? { limit: limitVal } : {}).matches;
        } else if (limitVal) {
          listed = LOCAL_TOOLS.slice(0, limitVal);
        }
        if (jsonMode) {
          // Keep the job descriptions from help without building the full list entries.
          const describe = values.index ? ({ cliName, summary }) => ({ cliName, summary }) : aboutTool;
          writeOut(
            JSON.stringify({
              ok: true,
              name: "tooldrawer",
              version: VERSION,
              ...(queryText ? { query: queryText, total: LOCAL_TOOLS.length } : limitVal ? { total: LOCAL_TOOLS.length } : {}),
              count: listed.length,
              ...(values.index ? { schema: "tooldrawer schema <cliName>" } : {}),
              batch: describe(BATCH),
              tools: listed.map(describe),
            }),
          );
        } else {
          writeOut(queryText || limitVal
            ? (listed.length
              ? listed.map((t) => `  ${t.cliName.padEnd(18)} ${t.summary}`).join("\n")
              : `No tool matched “${queryText}”. Run \`tooldrawer list\` to see all ${LOCAL_TOOLS.length}.`)
            : formatHumanList());
        }
        return EXIT_CODES.OK;
      }

      case "schema": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: PRINT_OPTIONS,
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        if (positionals.length > 1) {
          throw inputError("Expected at most one tool name.", "Usage: tooldrawer schema [tool]");
        }
        if (positionals.length === 1) {
          const tool = ["batch", "run_batch"].includes(positionals[0]) ? BATCH : findTool(positionals[0]);
          if (!tool) throw unknownToolError(positionals[0], `${TOOL_NAMES}, batch`);
          writeOut(JSON.stringify({ ok: true, ...toolContract(tool) }));
          return EXIT_CODES.OK;
        }

        writeOut(
          JSON.stringify({
            ok: true,
            $schema: "https://json-schema.org/draft/2020-12/schema",
            name: "tooldrawer",
            version: VERSION,
            count: LOCAL_TOOLS.length,
            batch: toolContract(BATCH),
            tools: LOCAL_TOOLS.map(toolContract),
          }),
        );
        return EXIT_CODES.OK;
      }

      case "cache": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            voice: { type: "string" },
            "no-compact": { type: "boolean" },
            "skip-check": { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const action = (positionals[0] ?? "status").toLowerCase();
        if (action === "prepare") {
          if (positionals.length !== 2) throw inputError("cache prepare takes one tool.", `Choose one of: ${TOOL_NAMES}, or all.`);
          const rawTarget = positionals[1].toLowerCase();
          const target = rawTarget === "all" ? { cliName: "all" } : findTool(positionals[1]);
          if (!target) throw unknownToolError(positionals[1]);
          const { prepareCache } = await import("./core/prepare.mjs");
          const { checkVideoSupport } = await import("./core/video-support.mjs");
          const info = await prepareCache(target.cliName, {
            voice: values.voice, compact: !values["no-compact"], offline: values.offline, signal,
            checkVideo: values["skip-check"] ? undefined : io.checkVideo ?? checkVideoSupport,
            onProgress: createProgressLogger(writeErr, Boolean(values.quiet)),
          });
          writeOut(jsonMode ? JSON.stringify({ ok: true, action, ...info, ...deliveryFields() }) :
            `Ready for offline use — ${info.tool}${info.voice ? " (" + info.voice + ")" : ""}. Verified ${info.hashes.length} model files.`);
          return EXIT_CODES.OK;
        }
        if (positionals.length > 1 || values.voice !== undefined || values["no-compact"] || values["skip-check"] || values.offline) {
          throw inputError("Only `cache prepare` takes a tool, --voice, --no-compact, --skip-check or --offline.");
        }
        const { clearCache, getCacheDir, listCache } = await import("./core/assets.mjs");
        if (action === "status" || action === "list") {
          const info = await listCache();
          const normalized = Array.isArray(info)
            ? {
                cacheDir: getCacheDir(),
                fileCount: info.length,
                totalBytes: info.reduce((sum, f) => sum + (f.bytes ?? f.size ?? 0), 0),
                files: info,
              }
            : { cacheDir: getCacheDir(), ...info };
          if (jsonMode) {
            writeOut(JSON.stringify({ ok: true, action: "status", ...normalized }));
          } else {
            const count = normalized.fileCount ?? normalized.files?.length ?? 0;
            const total = normalized.totalBytes ?? 0;
            const lines = [
              `Cache directory: ${normalized.cacheDir}`,
              `Cached files:    ${count} (${formatBytes(total)})`,
            ];
            if (normalized.fallbackDirs?.length) {
              lines.push(`Fallback caches: ${normalized.fallbackDirs.join(", ")}`);
            }
            for (const file of normalized.files ?? []) {
              lines.push(`  - ${file.name} (${formatBytes(file.bytes ?? file.size ?? 0)})`);
            }
            writeOut(lines.join("\n"));
          }
          return EXIT_CODES.OK;
        }
        if (action === "clear") {
          const cleared = await clearCache();
          const normalized =
            cleared && typeof cleared === "object"
              ? { cacheDir: getCacheDir(), ...cleared }
              : { cacheDir: getCacheDir(), cleared: true };
          if (jsonMode) {
            writeOut(JSON.stringify({ ok: true, action: "clear", ...normalized }));
          } else {
            const removed = normalized.removedFiles ?? 0;
            const freed = normalized.freedBytes ?? 0;
            writeOut(
              `Cleared ${removed} cached file${removed === 1 ? "" : "s"} (${formatBytes(freed)}) from ${normalized.cacheDir}`,
            );
          }
          return EXIT_CODES.OK;
        }
        const prepareTarget = findTool(positionals[0]) ?? findTool(suggestCommand(positionals[0], { toolsOnly: true }) ?? "");
        throw inputError(
          `Unknown cache action "${positionals[0]}".`,
          prepareTarget
            ? `Did you mean \`tooldrawer cache prepare ${prepareTarget.cliName}\`?`
            : "Use `tooldrawer cache status`, `tooldrawer cache clear` or `tooldrawer cache prepare <tool>`.",
        );
      }

      case "doctor": {
        const { values } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: false,
          options: {
            offline: { type: "boolean" },
            site: { type: "string" },
            "read-only": { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const { runDoctor, formatDoctor, resolveSite } = await import("./core/doctor.mjs");
        const { checkVideoSupport } = await import("./core/video-support.mjs");
        const readOnly = Boolean(values["read-only"]);
        const site = readOnly ? undefined : resolveSite(values.site ?? process.env.TOOLDRAWER_SITE);
        const { nativeSupport } = await import("./core/native-support.mjs");
        const report = await runDoctor({ checkNative: nativeSupport, checkVideo: checkVideoSupport, ...io.doctor, readOnly, offline: Boolean(values.offline), site, version: VERSION });
        writeOut(jsonMode ? JSON.stringify(report) : formatDoctor(report));
        return report.exitCode;
      }

      case "install": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            config: { type: "string", multiple: true },
            "no-skill": { type: "boolean" },
            "refresh-skill": { type: "boolean" },
            "dry-run": { type: "boolean" },
            yes: { type: "boolean", short: "y" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" }, // global, and there is no progress to hide
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        if (values.config?.length > 1) throw inputError("Choose one settings file.", "Pass --config only once.");
        const { install } = await import("./install.mjs");
        const result = await install({
          client: positionals.length ? positionals.join(" ") : undefined,
          configFile: values.config?.[0],
          viaNpx: viaNpx(),
          skill: !values["no-skill"],
          refreshSkill: Boolean(values["refresh-skill"]),
          dryRun: Boolean(values["dry-run"]),
          yes: Boolean(values.yes),
          say: jsonMode ? undefined : writeOut,
          terminal: !jsonMode && stdin.isTTY && stdout.isTTY ? { stdin, stdout } : null,
        });
        if (jsonMode) writeOut(JSON.stringify(result));
        return result.ok ? EXIT_CODES.OK : EXIT_CODES.ERROR;
      }

      case "mcp": {
        const { values } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: false,
          options: {
            "two-stage": { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        const { startMcpServer } = await import("./mcp-server.mjs");
        await startMcpServer({
          version: VERSION,
          ...(values["two-stage"] ? { discoveryMode: "two-stage" } : {}),
        });
        return EXIT_CODES.OK;
      }

      case "batch": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            steps: { type: "string" },
            voice: { type: "string", short: "v" },
            width: { type: "string" },
            "keep-pauses": { type: "boolean" },
            "solid-background": { type: "boolean" },
            out: { type: "string", short: "o" },
            format: { type: "string" },
            "dry-run": { type: "boolean" },
            "fail-fast": { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const usage = "Usage: tooldrawer batch <file-or-folder>... --steps <tool,tool> -o <folder>";
        if (positionals.length === 0) throw inputError("Missing files or folders to work on.", usage);
        if (!values.steps?.trim()) throw inputError("Missing --steps.", usage);
        if (!values.out?.trim()) throw inputError("Missing output folder.", usage);
        const steps = values.steps.split(",").map((raw) => {
          const name = raw.trim();
          if (!name) throw inputError("--steps has an empty step.", "Separate tools with one comma and no spaces, such as edit-video,transcribe.");
          const step = findTool(name);
          if (!step) throw unknownToolError(name);
          return step.cliName;
        });
        const format = normalizeFormat(values.format);
        const quiet = Boolean(values.quiet);
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const runBatch = io.runBatch ?? (await import("./core/batch.mjs")).runBatch;
        const options = {
          ...(values.voice !== undefined && { voice: values.voice }),
          ...(values.width !== undefined && { width: parseFiniteNumber(values.width, "--width", schema.width) }),
          ...(values["keep-pauses"] && { keepPauses: true }),
          ...(values["solid-background"] && { solidBackground: true }),
          ...(values["dry-run"] && { dryRun: true }),
          ...(values["fail-fast"] && { failFast: true }),
          inputs: positionals, steps, outputDir: values.out, format, offline: Boolean(values.offline),
          signal, onProgress,
        };
        previewStarted = preview;
        const result = await runBatch(options);
        if (result.dryRun) {
          writeOut(jsonMode ? JSON.stringify(result) : formatBatchPreview(result, formatBytes));
          return EXIT_CODES.OK;
        }
        const { ok, total, succeeded, failed, skipped, pending, manifestPath, outputDir, omitted, warning, firstFailure, items } = result;
        const done = Boolean(ok) && failed === 0 && !pending;
        const { error } = done ? {} : serializeError(batchError(result));
        const compactItems = Array.isArray(items) && batchItemReceipt ? items.map(batchItemReceipt) : undefined;
        const failures = compactItems?.filter((item) => item.status === "failed" && item.error) ?? [];

        if (jsonMode) {
          const message = failureReason(failures[0]?.error);
          writeOut(JSON.stringify({
            ok: done, total, succeeded, failed, skipped, ...(pending ? { pending } : {}),
            manifestPath, outputDir, omitted, warning,
            firstFailure: firstFailure && message ? { ...firstFailure, message } : firstFailure, error,
            ...(compactItems && { items: compactItems }),
          }));
        } else {
          // `succeeded` already includes the files an earlier run finished.
          const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
          const meta = [
            `${succeeded} of ${total} done`, skipped > 0 && `${skipped} already finished`,
            failed > 0 && `${failed} failed`, pending > 0 && `${pending} not started`,
            omitted?.files > 0 && `${count(omitted.files, "file")} left out: not a type these tools open`,
            omitted?.folders > 0 && `${count(omitted.folders, "subfolder")} left out`,
          ];
          // Name the recordings without speech here. The saved warning only counts them.
          const silent = compactItems?.filter((item) => item.outputs?.some((output) => isNoSpeech(output.warning))).map((item) => basename(item.inputPath)) ?? [];
          if (silent.length) meta.push(`no speech in ${silent.length}: ${silent.slice(0, 3).join(", ")}${silent.length > 3 ? ` and ${silent.length - 3} more` : ""}`);
          const note = silent.length ? warning?.replace(NO_SPEECH_COUNT, "").trim() : warning;
          if (note && !quiet) meta.push(note);
          writeOut(quiet ? outputDir : `${outputDir}\n${meta.filter(Boolean).join(" · ")}`);
          if (warning && quiet) writeErr(warning);
          if (failures.length) writeErr(`${quiet ? `Error: ${error.message}\n` : ""}${formatBatchFailures(failures, compactItems)}`);
          else if (error) writeErr(`Error: ${error.message}\nHint: ${error.hint}`);
          if (!quiet) writeOut(`Full list: ${manifestPath}`);
          else if (failures.length) writeErr(`Full list: ${manifestPath}`);
        }
        return batchExitCode({ failed, succeeded, pending: pending || 0 });
      }

      case "speak": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            "text-file": { type: "string" },
            voice: { type: "string", short: "v" },
            speed: { type: "string" },
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            compact: { type: "boolean" },
            "no-compact": { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (values["text-file"] !== undefined && positionals.length > 0) {
          throw inputError("Provide either inline text or --text-file, not both.");
        }

        let text, scriptPath;
        if (values["text-file"] !== undefined) {
          const { readScript } = await import("./core/speech-input.mjs");
          const script = await readScript(values["text-file"], {
            signal,
            onReadError(err) {
              signal?.throwIfAborted();
              if (err?.message === "This file is empty.") throw err;
              throw inputError("Could not read --text-file.", "Pass the absolute path to an existing, readable text file.");
            },
          });
          scriptPath = script.path;
          text = script.text;
        } else if (positionals.length > 0) {
          text = positionals.join(" ");
          if (positionals.length === 1 && /\.(txt|md|markdown)$/i.test(text.trim()) && existsSync(text.trim())) {
            writeErr(`Note: speaking the words "${text.trim()}". To read that file aloud, use --text-file ${text.trim()}`, quiet);
          }
        } else if (!stdin.isTTY) {
          text = await readStreamText(stdin, signal, () => writeErr("Waiting for text on stdin. Pass the text as an argument or use --text-file."));
        } else {
          throw inputError(
            "Missing text to speak.",
            'Pass text as an argument, use --text-file <path>, or pipe via stdin (e.g. echo "Hello" | tooldrawer speak).',
          );
        }

        if (!text.trim()) {
          throw inputError("Input text is empty.", "Provide non-empty English text to synthesize.");
        }

        const speed = parseFiniteNumber(values.speed, "--speed", schema.speed);
        const compact = values["no-compact"] ? false : (values.compact ?? true);
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { speak } = await import("./tools/speak.mjs");
        const result = await speak({
          text,
          scriptPath,
          voice: values.voice,
          speed,
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          compact,
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });
        if (result.warning && !jsonMode) writeErr(result.warning);

        const cleaned = withoutBytes(result);
        if (jsonMode) {
          writeSaved("speak", result, values.full);
        } else {
          const outPath = cleaned.path ?? cleaned.outputPath ?? "";
          if (quiet) {
            writeOut(outPath);
          } else {
            const voiceLabel = cleaned.voiceName
              ? `${cleaned.voiceName} (${cleaned.voice})`
              : (cleaned.voice ?? "");
            const dur = typeof cleaned.durationSec === "number" ? lasted(cleaned.durationSec) : "";
            const size = typeof cleaned.bytes === "number" ? formatBytes(cleaned.bytes) : "";
            const meta = [voiceLabel, dur, size].filter(Boolean).join(" · ");
            writeOut(meta ? `${outPath}\n${meta}` : outPath);
          }
        }
        return EXIT_CODES.OK;
      }

      case "transcribe": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            format: { type: "string" },
            "word-timestamps": { type: "boolean" }, "no-cache": { type: "boolean" },
            "chunk-sec": { type: "string" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing audio file path.", "Usage: tooldrawer transcribe <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }

        const format = normalizeFormat(values.format);
        const chunkSec = parseFiniteNumber(values["chunk-sec"], "--chunk-sec", schema.chunkSec);
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { transcribe } = await import("./tools/transcribe.mjs");
        const result = await transcribe({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          format,
          chunkSec, wordTimestamps: values["word-timestamps"], cache: !values["no-cache"],
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });

        const cleaned = withoutBytes(result);
        if (jsonMode) {
          writeSaved("transcribe", result, values.full);
        } else if (values.out) {
          writeOut(cleaned.outputPath);
        } else if (format === "json") {
          writeOut(JSON.stringify(cleaned, null, 2));
        } else if (format === "srt" || format === "vtt") {
          writeOut(cleaned.formatted ?? cleaned[format] ?? cleaned.text ?? "");
        } else {
          writeOut(cleaned.text ?? cleaned.formatted ?? "");
        }
        if (cleaned.warning && !jsonMode) writeErr(cleaned.warning);
        return EXIT_CODES.OK;
      }

      case "upscale": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            detail: { type: "string" },
            width: { type: "string" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing image file path.", "Usage: tooldrawer upscale <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }

        const detail = parseFiniteNumber(values.detail, "--detail", schema.detail);
        const width = parseFiniteNumber(values.width, "--width", schema.width);
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { upscale } = await import("./tools/upscale.mjs");
        const result = await upscale({
          inputPath: positionals[0],
          outputPath: values.out,
          width,
          detail,
          offline: Boolean(values.offline),
          overwrite: Boolean(values.overwrite),
          signal,
          onProgress,
        });

        if (jsonMode) writeSaved("upscale", result, values.full);
        else if (quiet) writeOut(result.path);
        else writeOut(`${result.path}\n${result.width}x${result.height} · ${formatBytes(result.bytes)}`);
        return EXIT_CODES.OK;
      }

      case "cutout": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            bg: { type: "string" },
            background: { type: "string" },
            "solid-background": { type: "boolean" },
            trim: { type: "boolean" },
            square: { type: "string" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing image file path.", "Usage: tooldrawer cutout <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }

        const square = parseFiniteNumber(values.square, "--square", schema.square);
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { cutout } = await import("./tools/cutout.mjs");
        const result = await cutout({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          background: values.bg ?? values.background,
          trim: Boolean(values.trim),
          solidBackground: values["solid-background"],
          square,
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });

        const cleaned = withoutBytes(result);
        if (jsonMode) {
          writeSaved("cutout", result, values.full);
        } else {
          const outPath = cleaned.path ?? cleaned.outputPath ?? "";
          if (quiet) {
            writeOut(outPath);
          } else {
            const dims =
              cleaned.width && cleaned.height ? `${cleaned.width}x${cleaned.height}` : "";
            const size = typeof cleaned.bytes === "number" ? formatBytes(cleaned.bytes) : "";
            const meta = [dims, cleaned.background, size].filter(Boolean).join(" · ");
            writeOut(meta ? `${outPath}\n${meta}` : outPath);
          }
        }
        return EXIT_CODES.OK;
      }

      case "clean-audio": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            "shorten-pauses": { type: "boolean" },
            "keep-ms": { type: "string" },
            "min-ms": { type: "string" },
            offline: { type: "boolean" }, // accepted for scripts; runs locally
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing audio file path.", "Usage: tooldrawer clean-audio <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }

        const keepPauseMs = parseFiniteNumber(values["keep-ms"], "--keep-ms", schema.keepPauseMs);
        const minPauseMs = parseFiniteNumber(values["min-ms"], "--min-ms", schema.minPauseMs);
        if (!values["shorten-pauses"] && (keepPauseMs ?? minPauseMs) !== undefined) {
          throw inputError("--keep-ms and --min-ms work only with --shorten-pauses.", "Add --shorten-pauses, or leave them out.");
        }
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { cleanAudio } = await import("./tools/clean-audio.mjs");
        const result = await cleanAudio({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          shortenPauses: Boolean(values["shorten-pauses"]),
          keepPauseMs,
          minPauseMs,
          signal,
          onProgress,
        });

        const cleaned = withoutBytes(result);
        if (jsonMode) {
          writeSaved("clean-audio", result, values.full);
        } else {
          const outPath = cleaned.path ?? cleaned.outputPath ?? "";
          if (quiet) {
            writeOut(outPath);
          } else {
            const dur = typeof cleaned.durationSec === "number" ? lasted(cleaned.durationSec) : "";
            const cuts =
              typeof cleaned.pauseCuts === "number" && cleaned.pauseCuts > 0
                ? `${cleaned.pauseCuts} pause${cleaned.pauseCuts === 1 ? "" : "s"} trimmed (-${cleaned.removedSec ?? 0}s)`
                : values["shorten-pauses"] ? "no pause was long enough to shorten" : "";
            const size = typeof cleaned.bytes === "number" ? formatBytes(cleaned.bytes) : "";
            const meta = [dur, size, cuts].filter(Boolean).join(" · ");
            writeOut(meta ? `${outPath}\n${meta}` : outPath);
          }
        }
        return EXIT_CODES.OK;
      }

      case "add-captions": {
        const { values, positionals } = parseArgs({ args: rest, allowPositionals: true, options: {
          out: { type: "string", short: "o" }, style: { type: "string" }, color: { type: "string" },
          font: { type: "string" }, "font-size": { type: "string" }, "max-words": { type: "string" }, "max-lines": { type: "string" },
          "highlight-color": { type: "string" }, "text-color": { type: "string" }, "safe-margin": { type: "string" },
          config: { type: "string" }, "dry-run": { type: "boolean" }, format: { type: "string" },
          "preview-start": { type: "string" }, "preview-duration": { type: "string" },
          transcript: { type: "string" }, position: { type: "string" }, "no-cache": { type: "boolean" },
          "progress-json": { type: "boolean" }, words: { type: "string" }, "layout-file": { type: "string" }, overwrite: { type: "boolean" }, offline: { type: "boolean" },
          json: { type: "boolean" }, full: { type: "boolean" },
          quiet: { type: "boolean", short: "q" }, help: { type: "boolean", short: "h" },
        } });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        if (positionals.length === 0) throw inputError("Expected one video file path.", "Usage: tooldrawer add-captions <file>");
        if (positionals.length > 1) throw oneFileError(command);
        const captionProps = findTool("add-captions").jsonSchema.input.properties;
        if (values.style !== undefined && !captionProps.style.enum.includes(values.style)) {
          throw inputError(`Unknown caption style "${values.style}".`, `Choose one of: ${captionProps.style.enum.join(", ")}.`);
        }
        if (values.color !== undefined && !captionProps.color.enum.includes(values.color)) {
          throw inputError(`Unknown caption color "${values.color}".`, `Choose one of: ${captionProps.color.enum.join(", ")}.`);
        }
        const { addCaptions } = await import("./tools/edit-video.mjs");
        sideFiles = { config: values.config, words: values.words, transcript: values.transcript, "layout-file": values["layout-file"] };
        if (values.config !== undefined) {
          const { captionConfig } = await import("./tools/edit-video.mjs");
          const defaults = await captionConfig(values.config);
          for (const [key, value] of Object.entries(defaults)) {
            const flag = key.replace(/[A-Z]/g, c => "-" + c.toLowerCase());
            values[flag] ??= String(value);
          }
        }
        if (values.words && values.transcript) throw inputError("Use either --words or --transcript.");
        if (values.format !== undefined && values.format !== "mp4") throw inputError("Use --format mp4 for captioned video.");
        if (values.position !== undefined && !captionProps.position.enum.includes(values.position)) throw inputError("Choose auto, top, center or bottom.");
        const margin = values["safe-margin"];
        if (margin !== undefined && !/^(?:[0-9]+(?:[.][0-9]+)?|[.][0-9]+)%?$/.test(margin)) throw inputError("Use a margin such as 0.1 or 10%.");

        const result = withoutBytes(await addCaptions({
          inputPath: positionals[0], outputPath: values.out, style: values.style, color: values.color,
          dryRun: values["dry-run"], configPath: values.config,
          previewStart: parseFiniteNumber(values["preview-start"], "--preview-start", captionProps.previewStart),
          previewDuration: parseFiniteNumber(values["preview-duration"], "--preview-duration", captionProps.previewDuration),
          font: values.font, fontSize: parseFiniteNumber(values["font-size"], "--font-size", captionProps.fontSize),
          maxWords: parseFiniteNumber(values["max-words"], "--max-words", captionProps.maxWords),
          maxLines: parseFiniteNumber(values["max-lines"], "--max-lines", captionProps.maxLines),
          textColor: values["text-color"], highlightColor: values["highlight-color"],
          safeMargin: margin?.endsWith("%") ? Number(margin.slice(0, -1)) / 100 : parseFiniteNumber(margin, "--safe-margin", captionProps.safeMargin),
          position: values.position, cache: !values["no-cache"], wordsPath: values.words ?? values.transcript,
          layoutPath: values["layout-file"], offline: Boolean(values.offline), overwrite: Boolean(values.overwrite), full: jsonMode && Boolean(values.full),
          signal, onProgress: values["progress-json"] ? event => writeErr(JSON.stringify(event), values.quiet) : createProgressLogger(msg => writeErr(msg, values.quiet), values.quiet),
        }));
        if (values["dry-run"]) writeOut(JSON.stringify({ ok: true, ...result }));
        else if (jsonMode) writeSaved("add-captions", result, values.full);
        else writeOut(result.path);
        return EXIT_CODES.OK;
      }

      case "edit-video": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            "keep-fillers": { type: "boolean" },
            "keep-pauses": { type: "boolean" },
            "analyze-only": { type: "boolean" },
            cut: { type: "string", multiple: true },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing video file path.", "Usage: tooldrawer edit-video <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }
        const cuts = values.cut?.map((range) => {
          const [, from, to] = /^\s*(\d+)(?:\s*-\s*(\d+))?\s*$/.exec(range) ?? [];
          if (!from) throw inputError(`--cut needs numbers such as 12-16 or 40 (received "${range}").`, "See the numbers with --analyze-only.");
          return { from: Number(from), ...(to && { to: Number(to) }) };
        });
        if (values["keep-fillers"] && values["keep-pauses"] && !cuts && !values["analyze-only"]) {
          throw inputError("Nothing to edit: --keep-fillers and --keep-pauses leave the video as it is.", "Pass only one of them, neither, or add --cut.");
        }

        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);
        const { editVideo } = await import("./tools/edit-video.mjs");
        const cleaned = withoutBytes(await editVideo({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          removeFillers: !values["keep-fillers"],
          shortenPauses: !values["keep-pauses"],
          ...(values["analyze-only"] && { analyzeOnly: true }),
          ...(cuts && { cuts }),
          offline: Boolean(values.offline),
          signal,
          onProgress,
        }));

        if (cleaned.analyzedOnly) {
          writeOut(jsonMode ? JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }) : cleaned.transcript);
        } else if (jsonMode) {
          writeSaved("edit-video", cleaned, values.full);
        } else if (quiet) {
          writeOut(cleaned.path);
        } else {
          const { fillerCuts, pauseCuts, chosenWords = 0, held } = cleaned;
          const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
          const meta = [
            lasted(cleaned.durationSec),
            fillerCuts > 0 && `${count(fillerCuts, "filler")} cut`,
            pauseCuts > 0 && `${count(pauseCuts, "pause")} shortened`,
            chosenWords > 0 && `${count(chosenWords, "chosen word")} cut`,
            cleaned.removedSec > 0 ? `-${cleaned.removedSec}s` : "nothing cut, saved a re-encoded copy",
            held > 0 && `${count(held, "possible cut")} left in`,
            formatBytes(cleaned.bytes),
          ];
          writeOut(`${cleaned.path}\n${meta.filter(Boolean).join(" · ")}`);
        }
        return EXIT_CODES.OK;
      }

      case "reframe-video": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            mode: { type: "string" },
            size: { type: "string" },
            "no-auto-split": { type: "boolean" },
            "analyze-only": { type: "boolean" },
            overrides: { type: "string" },
            "overrides-file": { type: "string" },
            "analysis-in": { type: "string" },
            "analysis-out": { type: "string" },
            "no-analysis-cache": { type: "boolean" },
            overwrite: { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing video file path.", "Usage: tooldrawer reframe-video <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }
        if (values.mode !== undefined && !["auto", "split", "fit"].includes(values.mode)) {
          throw inputError(`Unknown mode "${values.mode}".`, "Use --mode auto, split or fit.");
        }

        const size = values.size === undefined ? undefined : Number(values.size);
        if (size !== undefined && !schema.size.enum.includes(size)) {
          throw inputError(`--size must be 720 or 1080 (received "${values.size}").`, "Omit --size to match the source resolution.");
        }

        if (values.overrides !== undefined && values["overrides-file"] !== undefined) {
          throw inputError(
            "Provide either --overrides or --overrides-file, not both.",
            "Pass inline JSON with --overrides or a JSON file path with --overrides-file.",
          );
        }
        let overrides, overridesPath;
        if (values.overrides !== undefined) {
          try {
            overrides = JSON.parse(values.overrides);
          } catch {
            throw inputError(
              "Invalid JSON for --overrides.",
              'Pass a JSON array of override objects, e.g. \'[{"scene":2,"speaker":"right"}]\'.',
            );
          }
        } else if (values["overrides-file"] !== undefined) {
          let rawOverrides;
          try {
            overridesPath = await ensureReadableFile(values["overrides-file"]);
            rawOverrides = await readFile(overridesPath, { encoding: "utf8", signal });
          } catch {
            signal?.throwIfAborted();
            throw inputError(
              "Could not read --overrides-file.",
              "Check that the overrides file exists and is readable.",
            );
          }
          try {
            overrides = JSON.parse(rawOverrides.replace(/^\uFEFF/, ""));
          } catch {
            throw inputError(
              "Invalid JSON in --overrides-file.",
              "The overrides file must contain a JSON array of override objects.",
            );
          }
        }

        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);
        const { reframeVideo, resultNotice } = await import("./tools/reframe-video.mjs");
        const made = withoutBytes(await reframeVideo({
          inputPath: positionals[0],
          outputPath: values.out,
          mode: values.mode,
          size,
          autoSplit: !values["no-auto-split"],
          analyzeOnly: Boolean(values["analyze-only"]),
          overrides,
          overridesPath,
          analysisIn: values["analysis-in"],
          analysisOut: values["analysis-out"],
          useAnalysisCache: !values["no-analysis-cache"],
          overwrite: Boolean(values.overwrite),
          offline: Boolean(values.offline),
          signal,
          onProgress,
        }));
        // The video is finished but may follow the wrong person or stand still for a while.
        // --quiet hides progress, not this.
        const notice = resultNotice(made, { supplied: Boolean(values["analysis-in"]) });
        if (notice.warning) writeErr(`Warning: ${notice.warning}`);

        if (jsonMode) {
          if (made.path) writeSaved("reframe-video", made, values.full, notice);
          else writeOut(JSON.stringify({ ok: true, ...made, ...notice, ...deliveryFields() }));
        } else if (made.analyzedOnly) {
          const formatScene = (s) => {
            const who = s.speaker ? `speaker:${s.speaker}` : "";
            const ppl = s.people?.length
              ? `people:[${s.people.map((p) => `${p.id}:${p.side}${p.speaking ? "*" : ""}`).join(", ")}]`
              : "";
            const ed = s.edited ? "[edited]" : "";
            return [`#${s.scene ?? "-"}`, `${s.start.toFixed(2)}-${s.end.toFixed(2)}s`, s.layout, who, ppl, `(${s.why})`, ed]
              .filter(Boolean)
              .join("  ");
          };
          const header = `${made.originalWidth}x${made.originalHeight} · ${lasted(made.durationSec)} · ${made.scenes.length} scene${made.scenes.length === 1 ? "" : "s"}${made.analysisCached ? " · cached" : ""}`;
          const lines = quiet ? made.scenes.map(formatScene) : [header, ...made.scenes.map(formatScene)];
          if (made.analysisPath) lines.push(made.analysisPath);
          writeOut(lines.join("\n"));
        } else if (quiet) {
          writeOut(made.path);
        } else {
          const { shots, speakerCuts, wholePictureScenes } = made;
          const count = (n, noun) => `${n} ${noun}${n === 1 ? "" : "s"}`;
          const meta = [
            `${made.width}x${made.height}`,
            lasted(made.durationSec),
            values.mode === "fit" ? "whole picture" : count(shots, "camera shot"),
            speakerCuts > 0 && count(speakerCuts, "speaker change"),
            values.mode !== "fit" && wholePictureScenes > 0 && `${count(wholePictureScenes, "scene")} kept whole`,
            formatBytes(made.bytes),
          ];
          writeOut(`${made.path}\n${meta.filter(Boolean).join(" · ")}`);
        }
        return EXIT_CODES.OK;
      }

      case "find-moments": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            query: { type: "string", short: "q", multiple: true },
            image: { type: "string" },
            highlights: { type: "boolean" },
            top: { type: "string" },
            fps: { type: "string" },
            pad: { type: "string" },
            "min-score": { type: "string" },
            start: { type: "string" },
            end: { type: "string" },
            "export-clips": { type: "string" },
            thumbnails: { type: "string" },
            "no-index-cache": { type: "boolean" },
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing video file path.", "Usage: tooldrawer find-moments <video>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }

        const top = parseFiniteNumber(values.top, "--top", schema.top);
        const fps = parseFiniteNumber(values.fps, "--fps", schema.fps);
        const padSec = parseFiniteNumber(values.pad, "--pad", schema.padSec);
        const minScore = parseFiniteNumber(values["min-score"], "--min-score", schema.minScore);
        const startSec = parseFiniteNumber(values.start, "--start", schema.startSec);
        const endSec = parseFiniteNumber(values.end, "--end", schema.endSec);
        if (endSec !== undefined && endSec <= (startSec ?? 0)) throw inputError("--end must be later than --start.");
        for (const name of ["export-clips", "thumbnails"]) {
          if (values[name] !== undefined && !values[name].trim()) {
            throw inputError(`--${name} needs an output folder.`, "Pass a folder path or leave out this option.");
          }
        }
        const rawQueries = Array.isArray(values.query) ? values.query : [];
        // The tool checks these too, with the field names an agent's server uses.
        const words = rawQueries.some((text) => text.trim());
        if (words && values.image) throw inputError("Search with words or with a picture, not both.", "Leave out --image or --query.");
        if (values.highlights && (words || values.image)) {
          throw inputError("Search for something or ask for the highlights, not both.", `Leave out --highlights or ${words ? "--query" : "--image"}.`);
        }
        const query = rawQueries.length === 1 ? rawQueries[0] : undefined;
        const queries = rawQueries.length > 1 ? rawQueries : undefined;
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        sideFiles = { image: values.image };
        const { findMoments } = await import("./tools/find-moments.mjs");
        const result = await findMoments({
          inputPath: positionals[0],
          query,
          queries,
          imagePath: values.image,
          highlights: Boolean(values.highlights),
          top,
          fps,
          padSec,
          minScore,
          startSec,
          endSec,
          exportClipsDir: values["export-clips"],
          thumbnailsDir: values.thumbnails,
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          offline: Boolean(values.offline),
          noIndexCache: Boolean(values["no-index-cache"]),
          full: Boolean(values.full),
          signal,
          onProgress,
        });

        const cleaned = withoutBytes(result);
        const reportPath = cleaned.path ?? cleaned.outputPath;
        if (jsonMode) {
          if (reportPath) writeSaved("find-moments", result, values.full);
          else writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else if (quiet && reportPath) {
          writeOut(reportPath);
        } else {
          const lines = [];
          if (!quiet) {
            lines.push(
              `${cleaned.matchCount} moment${cleaned.matchCount === 1 ? "" : "s"} (${cleaned.mode}) · ${lasted(cleaned.durationSec, 1)} · ${cleaned.sampledFrames} frames${cleaned.indexCached ? " · cached" : ""}`,
            );
            if (!cleaned.matchCount) {
              lines.push(cleaned.mode === "highlights" ? "Nothing stood out in this video. Search for something with --query."
                : `Nothing in this video matched. Try ${values.image ? "another picture" : "other words"}, or --highlights to see the busiest parts.`);
            }
          }
          for (const m of cleaned.moments ?? []) {
            const parts = [
              `#${m.rank}`,
              `${m.end < 60 ? m.start.toFixed(1) : lasted(m.start, 1)}-${lasted(m.end, 1)} (peak ${lasted(m.peakSec, 1)})`,
              `score ${m.score.toFixed(3)} (${m.confidence})`,
              m.query ? `[${m.query}]` : "",
              m.clipPath || "",
            ].filter(Boolean);
            lines.push(parts.join("  "));
          }
          if (reportPath) lines.push(reportPath);
          writeOut(lines.join("\n"));
        }
        return EXIT_CODES.OK;
      }

      case "identify-speakers": {
        const { values, positionals, tokens } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          tokens: true,
          options: {
            out: { type: "string", short: "o" },
            format: { type: "string" },
            transcript: { type: "string" },
            speakers: { type: "string" },
            speaker: { type: "string", multiple: true },
            "max-speakers": { type: "string" },
            "min-turn": { type: "string" },
            overwrite: { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing audio or video file path.", "Usage: tooldrawer identify-speakers <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }
        if (values.format !== undefined && !["json", "srt", "vtt", "txt", "text"].includes(values.format.toLowerCase())) {
          throw inputError(`Unsupported format: ${values.format}.`, "Use json, srt, vtt, or txt.");
        }

        const maxSpeakers = parseFiniteNumber(values["max-speakers"], "--max-speakers", schema.maxSpeakers);
        const minTurnSec = parseFiniteNumber(values["min-turn"], "--min-turn", schema.minTurnSec);
        // Parsed values group names by flag. Tokens keep both flags in the order given.
        const speakerNamesList = tokens
          .filter(({ kind, name }) => kind === "option" && (name === "speaker" || name === "speakers"))
          .flatMap(({ name, value }) => name === "speakers" ? value.split(",") : [value])
          .map((name) => name.trim())
          .filter(Boolean);
        const speakerNames = speakerNamesList.length > 0 ? speakerNamesList : undefined;
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        sideFiles = { transcript: values.transcript };
        const { identifySpeakers } = await import("./tools/identify-speakers.mjs");
        const result = await identifySpeakers({
          inputPath: positionals[0],
          outputPath: values.out,
          format: values.format,
          transcriptPath: values.transcript,
          speakerNames,
          maxSpeakers,
          minTurnSec,
          overwrite: Boolean(values.overwrite),
          offline: Boolean(values.offline),
          full: Boolean(values.full),
          signal,
          onProgress,
        });

        const cleaned = withoutBytes(result);
        if (jsonMode) {
          writeSaved("identify-speakers", result, values.full);
        } else if (quiet) {
          writeOut(cleaned.path);
        } else {
          const lines = [
            cleaned.path,
            `${cleaned.speakerCount} speaker${cleaned.speakerCount === 1 ? "" : "s"} · ${cleaned.turnCount} turn${cleaned.turnCount === 1 ? "" : "s"} · ${lasted(cleaned.durationSec)} · ${formatBytes(cleaned.bytes)}`,
          ];
          for (const s of cleaned.speakers ?? []) {
            lines.push(`  ${s.label}: ${lasted(s.speakingSec, 1)} (${Math.round(s.share * 100)}%, ${s.turnCount} turn${s.turnCount === 1 ? "" : "s"})`);
          }
          writeOut(lines.join("\n"));
        }
        return EXIT_CODES.OK;
      }

      case "remove-music": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            stem: { type: "string" },
            "music-output": { type: "string" },
            "keep-video": { type: "boolean" },
            "audio-only": { type: "boolean" },
            overwrite: { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            full: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeHelp(command);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing audio or video file path.", "Usage: tooldrawer remove-music <file>");
        }
        if (positionals.length > 1) {
          throw oneFileError(command);
        }
        if (values.stem !== undefined && !["voice", "music", "both"].includes(values.stem.toLowerCase())) {
          throw inputError(`Unsupported stem: ${values.stem}.`, "Use voice, music, or both.");
        }
        if (values["keep-video"] && values["audio-only"]) {
          throw inputError("Cannot combine --keep-video and --audio-only.", "Pass one or neither.");
        }
        const keepVideo = values["keep-video"] ? true : values["audio-only"] ? false : undefined;
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { removeMusic } = await import("./tools/remove-music.mjs");
        const result = await removeMusic({
          inputPath: positionals[0],
          outputPath: values.out,
          stem: values.stem,
          musicOutputPath: values["music-output"],
          keepVideo,
          overwrite: Boolean(values.overwrite),
          offline: Boolean(values.offline),
          full: Boolean(values.full),
          signal,
          onProgress,
        });

        const cleaned = withoutBytes(result);
        if (jsonMode) {
          writeSaved("remove-music", result, values.full);
        } else if (quiet) {
          writeOut(cleaned.path);
        } else {
          const meta = [
            lasted(cleaned.durationSec),
            cleaned.videoCopied && "video copied",
            formatBytes(cleaned.bytes),
            foundMusic(cleaned) ? "music removed" : "almost no music was found in this recording",
          ];
          const lines = [cleaned.path];
          if (cleaned.musicPath) lines.push(cleaned.musicPath);
          lines.push(meta.filter(Boolean).join(" · "));
          if (cleaned.lowVoiceWarning) {
            lines.push("Note: very little voice was detected in this file.");
          }
          writeOut(lines.join("\n"));
        }
        return EXIT_CODES.OK;
      }

      default:
        throw unknownCommandError(first);
    }
  } catch (err) {
    // Argument parser errors can echo an option value, including a private path.
    const normalizedErr = preview && !previewStarted
      ? inputError("Check the batch arguments.", "Use files or folders, --steps and --out. Run `tooldrawer batch --help` for options.")
      : typeof err?.code === "string" && err.code.startsWith("ERR_PARSE_ARGS_") ? argumentError(err, command)
        : err?.code === "ERR_MODULE_NOT_FOUND" && err.message.startsWith("Cannot find package '")
          ? new ToolError("A required ToolDrawer package is missing.", {
            code: "runtime_missing",
            hint: IN_CHECKOUT ? "Run `npm ci --prefix packages/tooldrawer` from the repository root." : "Reinstall the tooldrawer package.",
          })
        : (err?.message === "File not found." && await missingSideFile()) || err;

    const serialized = serializeError(normalizedErr);
    noteFailure?.(normalizedErr);
    // npx only puts the executable on PATH for the duration of this command.
    if (normalizedErr?.errCode === "offline" && viaNpx() && serialized.error.hint) {
      serialized.error.hint = serialized.error.hint.replace("`tooldrawer cache prepare ", "`" + LOCAL_NPX + " cache prepare ");
    }
    const stopped = serialized.error.code === "aborted";
    if (stopped) {
      const kept = command === "batch" ? "Finished files were kept." : command === "cache" ? "Finished downloads were kept." : null;
      // One tool saves all of its files together, at the end, or none.
      serialized.error.message = kept ? "Stopped." : "Stopped. Nothing was saved.";
      if (kept) serialized.error.hint = `${kept} Run the same command again to continue.`;
    }
    const { exitCode } = serialized.error;
    if (exitCode === EXIT_CODES.INPUT) {
      serialized.error.hint ??= `Run \`tooldrawer ${command} --help\` for valid options.`;
    }

    if (jsonMode) {
      writeOut(JSON.stringify({ ...serialized, ...deliveryFields?.({ failed: true }) }));
    } else if (stopped) {
      writeErr([serialized.error.message, serialized.error.hint].filter(Boolean).join("\n"), false);
    } else {
      writeErr(`Error: ${serialized.error.message}`, false);
      if (serialized.error.hint) {
        writeErr(`Hint: ${serialized.error.hint}`, false);
      }
    }
    return exitCode;
  }
}
