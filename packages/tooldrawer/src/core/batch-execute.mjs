// Runs one step of a batch: one tool, one input file, one new output file.
// It calls the same functions as the commands, with their default settings, and
// answers with a few facts about the saved file, never with its contents.
import { readFile, stat } from "node:fs/promises";
import { extname } from "node:path";
import { trackDelivery } from "./diagnostics.mjs";
import { ToolError, inputError } from "./errors.mjs";
import { assertOutputPathAllowed, ensureReadableFile, localPath, resolveOutputPath, sha256 } from "./io.mjs";
import { step as stage } from "./stage.mjs";
import { transcriptFormat } from "./transcript-format.mjs";

// No tool, model or browser code loads until a step needs it.
const LOAD = {
  speak: async () => (await import("../tools/speak.mjs")).speak,
  transcribe: async () => (await import("../tools/transcribe.mjs")).transcribe,
  cutout: async () => (await import("../tools/cutout.mjs")).cutout,
  "clean-audio": async () => (await import("../tools/clean-audio.mjs")).cleanAudio,
  upscale: async () => (await import("../tools/upscale.mjs")).upscale,
  "edit-video": async () => (await import("../tools/edit-video.mjs")).editVideo,
  "add-captions": async () => (await import("../tools/edit-video.mjs")).addCaptions,
  "reframe-video": async () => (await import("../tools/reframe-video.mjs")).reframeVideo,
  "find-moments": async () => (await import("../tools/find-moments.mjs")).findMoments,
  "identify-speakers": async () => (await import("../tools/identify-speakers.mjs")).identifySpeakers,
  "remove-music": async () => (await import("../tools/remove-music.mjs")).removeMusic,
};
// The one file type each tool saves. transcribe saves the format asked for.
const SAVES = {
  speak: "wav", cutout: "png", "clean-audio": "wav", upscale: "png",
  "edit-video": "mp4", "add-captions": "mp4", "reframe-video": "mp4",
  "find-moments": "json", "identify-speakers": "json", "remove-music": "wav",
};
const FACTS = [
  "bytes", "sha256", "wordCount", "durationSec", "originalDurationSec", "removedSec", "fillerCuts", "pauseCuts",
  "width", "height", "characters", "warning", "voice", "transparentRatio",
  "matchCount", "topScore", "speakerCount", "turnCount", "overlapCount", "musicRemovedDb", "voiceRatio", "lowVoiceWarning",
];
// speak accepts 30,000 characters, at most 4 bytes each. Leave room for a byte order mark.
const MAX_TEXT_BYTES = 120_003;

const SPEAKER_FORMATS = new Set(["json", "srt", "vtt", "txt"]);
const REMOVE_MUSIC_EXTS = new Set(["wav", "mp4", "mov", "mkv", "webm", "m4v"]);

function checkOutput(tool, outputPath, format) {
  if (typeof outputPath !== "string" || !outputPath.trim()) {
    throw inputError("This step has no output path.", "Give every step a path for its new file.");
  }
  if (tool === "transcribe") return { path: localPath(outputPath.trim()), format: transcriptFormat(format, outputPath) };
  if (tool === "identify-speakers") {
    const path = localPath(outputPath.trim());
    if (format !== undefined) {
      const raw = typeof format === "string" ? format.trim().toLowerCase() : "";
      const normalized = raw === "text" ? "txt" : raw;
      if (!SPEAKER_FORMATS.has(normalized)) {
        throw inputError(`Unsupported output format: ${String(format)}`, "Use one of: json, srt, vtt, txt.", { format });
      }
      const saved = resolveOutputPath(null, outputPath, normalized);
      if (saved !== path) throw inputError(`The output path needs its file type: ${path}`, `Use ${saved} as the output path.`, { path });
      return { path, format: normalized };
    }
    const ext = extname(path).toLowerCase().slice(1);
    const expected = SPEAKER_FORMATS.has(ext) ? ext : "json";
    const saved = resolveOutputPath(null, outputPath, expected);
    if (saved !== path) throw inputError(`The output path needs its file type: ${path}`, `Use ${saved} as the output path.`, { path });
    return { path };
  }
  if (format !== undefined) throw inputError(`${tool} has no format option.`, "Only transcribe and identify-speakers steps take a format.");
  const path = localPath(outputPath.trim());
  if (tool === "remove-music") {
    const ext = extname(path).toLowerCase().slice(1);
    const expected = REMOVE_MUSIC_EXTS.has(ext) ? ext : "wav";
    const saved = resolveOutputPath(null, outputPath, expected);
    if (saved !== path) throw inputError(`The output path needs its file type: ${path}`, `Use ${saved} as the output path.`, { path });
    return { path };
  }
  // The tools add a missing file type. The next step looks for the exact name.
  const saved = resolveOutputPath(null, outputPath, SAVES[tool]);
  if (saved !== path) throw inputError(`The output path needs its file type: ${path}`, `Use ${saved} as the output path.`, { path });
  return { path };
}

function readScript(inputPath, signal, expectedHash) {
  return stage("input_read", async () => {
    const path = await ensureReadableFile(inputPath);
    if ((await stat(path)).size > MAX_TEXT_BYTES) {
      throw inputError("The text file is too long to read aloud.", "Split it into files of 30,000 characters or fewer.", { path });
    }
    const bytes = await readFile(path, { signal });
    if (expectedHash && sha256(bytes) !== expectedHash) {
      throw inputError("The script changed after narration. Check the input and rerun in a new folder.");
    }
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      throw inputError("The input is not a UTF-8 text file.", "Save the script as a plain UTF-8 .txt file.", { path });
    }
  });
}

/**
 * Runs `step` ({ tool, outputPath, format? }) on `inputPath`. `tool` is a command
 * name. `format` is for transcribe: text, srt, vtt or json.
 *
 * Resolves only once the whole result is at `outputPath`, which must not exist
 * yet. Anything else throws, and `signal` stops the work. A stop that arrives
 * after the file is saved still resolves, so finished work is never redone. A
 * caller that handles SIGINT or SIGTERM must pass a `signal` and wait for this
 * promise, or edit-video leaves its browser open.
 *
 * The caller measures the whole batch once. `loaders` replaces the tools in tests.
 */
export async function executeStep(step, { inputPath, offline = false, signal, onProgress, script } = {}, loaders = LOAD) {
  signal?.throwIfAborted();
  const { tool, outputPath, format } = step ?? {};
  if (typeof tool !== "string" || !Object.hasOwn(LOAD, tool)) {
    throw inputError(`Unknown tool "${tool}".`, `Valid tools: ${Object.keys(LOAD).join(", ")}.`);
  }

  return trackDelivery(async () => {
    const out = checkOutput(tool, outputPath, format);
    // Refuse a taken path before loading anything. The tool checks again as it saves.
    await assertOutputPathAllowed(out.path, { inputPaths: [inputPath] });
    const options = { outputPath: out.path, offline, overwrite: false, signal, onProgress: onProgress ?? (() => {}) };
    if (tool === "speak") options.text = await readScript(inputPath, signal);
    else options.inputPath = await ensureReadableFile(inputPath);
    if (tool === "transcribe") {
      options.format = out.format;
      if (script) options.captionScript = await readScript(script.path, signal, script.sha256);
    }
    if (tool === "identify-speakers" && out.format) options.format = out.format;
    if (tool === "edit-video") Object.assign(options, { removeFillers: true, shortenPauses: !step.keepPauses });
    if (tool === "speak" && step.voice) options.voice = step.voice;
    if (tool === "upscale" && step.width) options.width = step.width;
    if (tool === "cutout" && step.solidBackground) options.solidBackground = true;

    const run = await loaders[tool]();
    signal?.throwIfAborted();
    const result = await run(options);

    const saved = await stage("output", () => stat(out.path).catch(() => null));
    if (!saved?.isFile() || !Number.isSafeInteger(result?.bytes) || saved.size !== result.bytes) {
      throw new ToolError("The saved file is missing or incomplete.", {
        hint: "Check the output folder, then run this step again with a new output path.",
        details: { path: out.path },
      });
    }
    return {
      tool,
      path: out.path,
      ...(out.format && (tool === "transcribe" ? { format: out.format, segments: result.segments?.length ?? 0 } : { format: out.format })),
      ...Object.fromEntries(FACTS.filter((key) => result[key] !== undefined).map((key) => [key, result[key]])),
    };
  });
}
