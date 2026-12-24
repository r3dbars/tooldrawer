import { skillList, skillByUri } from "./skills.mjs";
import { McpError, ErrorCode, ReadResourceRequestSchema, ListResourcesRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { measure } from "./core/diagnostics.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EXIT_CODES, batchError, inputError, serializeError } from "./core/errors.mjs";
import { MANIFEST_NAME } from "./core/batch.mjs";
import { localPath, resolveOutputPath } from "./core/io.mjs";
import { createJobs } from "./core/jobs.mjs";
import { compositionFor } from "./core/composition.mjs";
import { receiptFor, withoutBytes } from "./core/receipt.mjs";
import { transcriptFormat } from "./core/transcript-format.mjs";
import { BATCH, LOCAL_TOOLS, MAX_SPEECH_CHARS, findTool } from "./catalog.mjs";
import { createMediaTools } from "./mcp-media-tools.mjs";
import { retiredCommand, suggestCommand, websiteOnly } from "./suggest.mjs";
import { VOICE_LIST, resolveVoice } from "./tools/voices.mjs";
import { VERSION as DEFAULT_VERSION } from "./version.mjs";

const MAX_TAKES = 32;
const BATCH_STEPS = LOCAL_TOOLS.map((tool) => tool.cliName);

// Process-wide queue so concurrent heavy ONNX/WASM calls never OOM or corrupt shared sessions.
// A failed or cancelled job can never poison the queue.
let inferenceQueue = Promise.resolve();

function enqueueInference(fn, signal) {
  const task = inferenceQueue.then(async () => {
    signal?.throwIfAborted();
    return await fn();
  });
  inferenceQueue = task.then(
    () => {},
    () => {},
  );
  return task;
}

function sha256Hex(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function mimeForTranscriptFormat(format) {
  switch (format) {
    case "json":
      return "application/json";
    case "srt":
      return "application/x-subrip";
    case "vtt":
      return "text/vtt";
    default:
      return "text/plain";
  }
}

// A saved file is answered with a short receipt, so an agent never has to read a
// transcript to keep one. Nothing saved, or full: true, returns the whole result.
// `more` holds fields the short receipt leaves out but nobody should miss.
async function toolReply(cliName, rawResult, mimeType, { full = false, size: knownSize, more } = {}) {
  const whole = withoutBytes(rawResult);
  if (typeof whole.outputPath === "string") whole.path ??= whole.outputPath;
  const rawPath = typeof whole.path === "string" && whole.path ? whole.path : null;
  const structured = { ...(rawPath && !full ? receiptFor(cliName, whole) : whole), ...more };

  const content = [{ type: "text", text: JSON.stringify(structured) }];

  if (rawPath) {
    const absPath = resolve(rawPath);
    let size =
      typeof knownSize === "number"
        ? knownSize
        : typeof whole.bytes === "number"
          ? whole.bytes
          : undefined;
    if (size === undefined) {
      try {
        size = (await stat(absPath)).size;
      } catch {
        // File might not exist if tool only reported a virtual path; skip size.
      }
    }
    const resourceLink = {
      type: "resource_link",
      uri: pathToFileURL(absPath).href,
      name: basename(absPath),
      mimeType,
    };
    if (typeof size === "number") {
      resourceLink.size = size;
    }
    content.push(resourceLink);
  }

  return { structuredContent: structured, content };
}

// Counts, paths and the next step. The manifest on disk has one entry per file.
function batchReply({ ok, total, succeeded, failed, skipped, manifestPath, outputDir, omitted, warning, firstFailure, outputIndex }, indexes) {
  const { error } = ok ? {} : serializeError(batchError({ total, failed, manifestPath }));
  const structured = withoutBytes({ tool: "run_batch", ok, total, succeeded, failed, skipped, manifestPath, outputDir, omitted, warning, firstFailure, error });
  const content = [{ type: "text", text: JSON.stringify(structured) }];
  if (manifestPath) {
    const uri = pathToFileURL(resolve(manifestPath)).href;
    // Only this session can read its last four result lists.
    indexes.delete(uri);
    if (outputIndex) {
      if (indexes.size >= 4) indexes.delete(indexes.keys().next().value);
      indexes.set(uri, outputIndex);
    }
    const description = outputIndex
      ? "Read this resource for saved output paths, sizes and hashes. The full manifest is on disk."
      : "This result list is too large for MCP. Read the manifest on disk.";
    content.push({ type: "resource_link", uri, name: basename(manifestPath), mimeType: "application/json", description });
  }
  // Some files done is a result with ok: false. None done is a failed call.
  return { structuredContent: structured, content, ...(failed > 0 && !succeeded && !skipped && { isError: true }) };
}

// The CLI's error object, and the same in words for clients that show only text.
function failedCall(err) {
  const { ok, error } = serializeError(err);
  if (error.exitCode === EXIT_CODES.INPUT) error.hint ??= "Check this tool's inputSchema in tools/list.";
  return {
    isError: true,
    structuredContent: { ok, error },
    content: [{ type: "text", text: error.hint ? `${error.message} Hint: ${error.hint}` : error.message }],
  };
}

const PROGRESS_MS = 1000;

// Run a job and tell the client it is alive: one notification a second while it
// runs, if the call asked for progress, and a note when it fetched a model.
async function withProgress({ _meta, sendNotification, signal } = {}, run) {
  let message = "Waiting for the local worker";
  let downloaded = false;
  const onProgress = (event) => {
    if (Number.isFinite(event?.loaded)) {
      downloaded = true;
      const percent = event.total > 0 ? Math.floor(event.loaded / event.total * 100) : 0;
      message = percent < 100 ? `Downloading the model, first use only: ${percent}%` : "Working";
    } else if (event?.message) message = event.message;
  };
  let seconds = 0;
  const progressToken = _meta?.progressToken;
  const timer = progressToken === undefined ? null : setInterval(() => {
    sendNotification({ method: "notifications/progress", params: { progressToken, progress: ++seconds, message } })
      .catch(() => {}); // The client has gone. The call itself reports that.
  }, PROGRESS_MS);
  try {
    const reply = await run(onProgress);
    if (downloaded) {
      reply.structuredContent.note = "This run downloaded model files. Later runs reuse them.";
      reply.content[0].text = JSON.stringify(reply.structuredContent);
    }
    return reply;
  } catch (err) {
    // The SDK may pass an arbitrary client string to AbortController.abort().
    // A queued call throws that value directly when it gets its turn.
    if (signal?.aborted && err === signal.reason) throw new DOMException("Call cancelled.", "AbortError");
    throw err;
  } finally {
    clearInterval(timer);
  }
}

// Agents carry names over from the hosted connector and from older releases.
function unknownToolError(name) {
  const page = websiteOnly(name);
  if (page) return inputError(`"${name}" runs in the browser, not on this server.`, `Give the person this link: ${page}.`);
  const retired = retiredCommand(name);
  const match = !retired && findTool(suggestCommand(name, { toolsOnly: true }));
  return inputError(retired ?? `This server has no tool named "${name}".`, match ? `Call ${match.mcpName}.`
    : `This server's tools are ${[...LOCAL_TOOLS, BATCH].map((tool) => tool.mcpName).join(", ")}.`);
}

function wrapHandler(fn) {
  return async (args, extra) => {
    try {
      return await fn(args, extra ?? {});
    } catch (err) {
      return failedCall(err);
    }
  };
}

const FULL_RESULT = z
  .boolean()
  .optional()
  .describe("Return every result field instead of the short receipt for the saved file (default false).");

// Annotations describe the whole tool, not one call. A tool that can write a file is not
// read-only, and since it can replace a file already at its output path (overwrite: true) it is destructive.
// Repeating a call with the same arguments leaves the same file (it is rewritten with overwrite: true
// and refused without), so writers are idempotent unless they name a new file each time. A tool
// fetches nothing but its pinned model files, so no tool is open-world.
const WRITE_LOCAL_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
});

// The local server runs on the machine with the files. Distinguish jobs by
// the requested result and keep the limits visible before any call.
export const LOCAL_INSTRUCTIONS = [
  "ToolDrawer runs locally. Use only supplied inputs and absolute paths. Relative paths start in the server launch folder. Models download once. For guidance call a single tool with {} for its free browser link.",
  "Remove spoken ums, uhs and long silent pauses from video with edit_video. It cuts picture and sound together. For vertical clips use reframe_video then add_captions with the returned path. Use find_moments to search video scenes or highlights.",
  "Use speak for English voiceovers (no voice cloning), transcribe for recordings, identify_speakers for diarization, clean_audio for speech noise, remove_music to strip background music, cutout for backgrounds and upscale for enlargement. Use run_batch for multiple files or saved scripts.",
  "Saves return a short receipt with path. Check for output after timeouts. Repeat speak, transcribe, find_moments, identify_speakers or remove_music to resume. Video restarts, so use the CLI for long jobs.",
].join("\n");

export function createMcpServer({
  version = DEFAULT_VERSION, speechDir, idleMs, repeatMs, jobs = createJobs({ idleMs, repeatMs }),
} = {}) {
  const server = new McpServer({ name: "tooldrawer", version }, {
    instructions: LOCAL_INSTRUCTIONS,
    capabilities: { resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } },
  });
  // Models live in a child process that ends when it has been idle for a while.
  server.server.onclose = jobs.stop;
  // The SDK answers an unknown name or refused arguments with this message and nothing else.
  server.createToolError = (message) => {
    const name = /: Tool (.+) not found$/.exec(message)?.[1];
    return failedCall(name ? unknownToolError(name) : inputError(message));
  };
  const readSkill = uri => {
    const entry = skillByUri.get(uri);
    if (!entry) throw new McpError(ErrorCode.InvalidParams, "Unknown skill.");
    return entry;
  };
  server.server.setRequestHandler(z.object({ method: z.literal("skills/list") }), () => skillList);
  server.server.setRequestHandler(z.object({
    method: z.literal("skills/get"), params: z.object({ uri: z.string() }),
  }), ({params}) => ({ resultType: "complete", skill: readSkill(params.uri).skill }));
  server.server.setRequestHandler(ListResourcesRequestSchema, () => ({
    resources: skillList.skills.map(({uri, frontmatter}) => ({uri, ...frontmatter, mimeType: "text/markdown"})),
  }));
  const batchIndexes = new Map();
  server.server.setRequestHandler(ReadResourceRequestSchema, ({ params: { uri } }) => {
    // Never open a user-supplied path, including a previously returned one.
    if (batchIndexes.has(uri)) return { contents: [{ uri, mimeType: "application/json", text: batchIndexes.get(uri) }] };
    if (uri.startsWith("file:")) throw new McpError(ErrorCode.InvalidParams,
      "Use a local file reader for this path. Only recent batch output lists are available in this session.");
    return { contents: [readSkill(uri).content] };
  });
  const defaultSpeechDir = resolve(
    speechDir || process.env.TD_SPEECH_DIR || join(homedir(), "Downloads", "ToolDrawer"),
  );
  // Empty arguments are a request for guidance, never a processing attempt.
  // Handle them before diagnostics, model loading, or resolving input paths.
  // The catalog has the address of each page. This says what to do there.
  const browser = {
    speak: "Paste your English script, choose a voice, listen and save the WAV.",
    transcribe: "Choose a recording or record English speech. Replay it to check the words, then copy the text or save a TXT file.",
    "clean-audio": "Choose your speech recording, compare Original and Cleaned, then save the WAV.",
    cutout: "Choose a photo, inspect the subject edges and save the transparent PNG.",
    upscale: "Choose a small image up to 12 MB, 1,024 pixels per side and 600,000 pixels total. Check fine edges at 100% and save the enlarged PNG.",
    "add-captions": "Choose an English video in desktop Chrome, review the words and save the captioned video.",
    "edit-video": "Use desktop Chrome. Choose an English video up to 30 minutes, cut words, fillers or pauses in the transcript, play the edit and save the video. The first use downloads about 580 MB.",
    "reframe-video": "Use desktop Chrome. Choose a wide video up to 30 minutes, play the vertical preview, change any scene that follows the wrong person and save the video. The first use downloads about 23 MB.",
    "find-moments": "Choose a local video, search in plain English, by reference photo or for highlights, review ranked moments and save clips.",
    "identify-speakers": "Choose an audio or video recording, review who spoke when, optionally align a transcript and save the speaker timeline.",
    "remove-music": "Choose an audio or video file, compare Original, Voice and Music stems, then save the clean voice WAV or video.",
  };
  const measured = (tool, fn) => wrapHandler((args, extra) => {
    if (browser[tool]) {
      if (Object.keys(args).length === 0) {
        const { mcpEmptyInput } = findTool(tool);
        const note = `No input was processed or file created. Open ${mcpEmptyInput.webUrl} to work privately in your browser. ${browser[tool]}`;
        return { structuredContent: { ...mcpEmptyInput, note }, content: [{ type: "text", text: note }] };
      }
      if (tool === "speak" && !args.text && !args.takeId) throw inputError("Supply English text or a previous takeId, or pass {} for the browser link.");
      if (tool !== "speak" && !args.inputPath) throw inputError("Provide inputPath to process a local file, or pass {} for the browser link.");
    }
    return measure(tool, version, server.server.getClientVersion()?.name || "other", args.offline,
      () => withProgress(extra, (onProgress) => fn(args, { signal: extra.signal, onProgress })));
  });
  const takes = new Map();

  function lookupTake(takeId) {
    const take = takes.get(takeId);
    if (!take) {
      throw inputError(
        "Take unavailable in this session. Provide the script again.",
        "Pass text directly or use a takeId returned earlier in this session.",
      );
    }
    return take;
  }

  async function verifyTakeOnDisk(take) {
    try {
      const bytes = await readFile(take.path);
      if (sha256Hex(bytes) !== take.sha256) return null;
      return bytes;
    } catch {
      return null;
    }
  }

  // speak (Kokoro-82M local English TTS with takeId revision reuse)
  server.registerTool(
    "speak",
    {
      title: "Text to Speech",
      _meta: { "tooldrawer.app/composition": compositionFor("speak") },
      description:
        "Turn English text into a 24 kHz mono WAV voiceover on this computer with a preset Kokoro voice. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for narration or read-aloud audio. To revise a take in this session, pass its takeId and only the fields that change. " +
        "Not for other languages, voice cloning or imitation, or transcribing audio (use transcribe). " +
        "Downloads a ~35 MB model once, then runs offline. Text is never uploaded. " +
        "Writes to outputPath or the speech directory. Replacing a file requires overwrite=true. Returns path, takeId, durationSec and a warning if words were skipped or spelled out. For subtitles pass path to transcribe. For TXT files use run_batch with a speak step.",
      inputSchema: z.strictObject({
        text: z
          .string()
          .trim()
          .min(1)
          .max(MAX_SPEECH_CHARS)
          .optional()
          .describe("English script to synthesize. Omit when revising an existing takeId."),
        takeId: z
          .string()
          .uuid()
          .optional()
          .describe("Previous takeId from this session. Specify only what should change."),
        voice: z
          .string()
          .trim()
          .min(1)
          .max(100)
          .optional()
          .describe(
            `Voice ID, name, or description: ${VOICE_LIST}.`,
          ),
        speed: z
          .number()
          .min(0.5)
          .max(2.0)
          .optional()
          .describe("Speech rate baked into the WAV. Default 1.0 (recommended 0.75–1.5)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional absolute output WAV path. Defaults to a unique file in TD_SPEECH_DIR or ~/Downloads/ToolDrawer."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        compact: z
          .boolean()
          .optional()
          .describe("Use the smaller compact Kokoro quantized model (default true)."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        full: FULL_RESULT,
      }),
      // Each new take is a new file with its own takeId, so repeats are not idempotent.
      annotations: { ...WRITE_LOCAL_ANNOTATIONS, idempotentHint: false },
    },
    measured("speak", async ({ full, takeId: prevId, ...args }, { signal, onProgress }) => {
      const prev = prevId ? lookupTake(prevId) : null;
      const text = args.text ?? prev?.text;
      if (!text) {
        throw inputError("Supply English text or a previous takeId.");
      }
      const voice = resolveVoice(args.voice ?? prev?.voice);
      const speed = args.speed ?? prev?.speed ?? 1;
      const compact = args.compact ?? prev?.compact ?? true;
      const explicitOut = args.outputPath ? resolveOutputPath(null, args.outputPath, "wav") : null;

      return await enqueueInference(async () => {
        signal?.throwIfAborted();

        // Reuse an intact take from this session when the request matches exactly.
        for (const take of takes.values()) {
          if (
            take.text !== text ||
            take.voice !== voice ||
            take.speed !== speed ||
            take.compact !== compact
          ) {
            continue;
          }
          if (explicitOut && resolve(take.path) !== explicitOut) {
            continue;
          }
          const existingBytes = await verifyTakeOnDisk(take);
          if (!existingBytes) continue;
          signal?.throwIfAborted();
          const { text: _script, compact: _compact, ...publicTake } = take;
          return await toolReply("speak", publicTake, "audio/wav", { full, size: existingBytes.length });
        }

        const takeId = randomUUID();
        const voiceSlug = voice.includes("_") ? voice.slice(voice.indexOf("_") + 1) : voice;
        const targetPath = explicitOut ?? join(defaultSpeechDir, `${voiceSlug}-${takeId}.wav`);

        const raw = await jobs.run("speak", {
          ...args,
          text,
          voice,
          speed,
          outputPath: targetPath,
          overwrite: Boolean(explicitOut && args.overwrite),
          compact,
        }, { signal, onProgress });
        // The worker returns only after it publishes the WAV. If a cancellation
        // crossed that write, keep its receipt so an identical retry can find
        // the intact file even when the caller never received the generated name.
        const savedPath = resolve(raw?.path ?? raw?.outputPath ?? targetPath);
        const wavBytes = await readFile(savedPath);
        const hash = raw?.sha256 ?? sha256Hex(wavBytes);
        const durationSec =
          typeof raw?.durationSec === "number"
            ? raw.durationSec
            : wavBytes.length > 44
              ? Number(((wavBytes.length - 44) / 48000).toFixed(3))
              : 0;

        const result = {
          ...withoutBytes(raw),
          tool: "speak",
          takeId,
          path: savedPath,
          outputPath: savedPath,
          voice: raw?.voice ?? voice,
          speed: raw?.speed ?? speed,
          durationSec,
          bytes: wavBytes.length,
          sha256: hash,
        };

        takes.set(takeId, { ...result, text, compact });
        if (takes.size > MAX_TAKES) {
          takes.delete(takes.keys().next().value);
        }

        signal?.throwIfAborted();
        return await toolReply("speak", result, "audio/wav", { full, size: wavBytes.length });
      }, signal);
    }),
  );

  // transcribe (Moonshine-Tiny local English STT)
  server.registerTool(
    "transcribe",
    {
      title: "Speech to Text",
      _meta: { "tooldrawer.app/composition": compositionFor("transcribe") },
      description:
        "Transcribe English speech in a local recording into plain text, timed segments or subtitles with Moonshine Tiny. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for voice memos, interviews or meetings. To save a transcript or subtitles, set outputPath, e.g. talk.srt; the reply is then a short receipt with the path, without the words, unless full is true. " +
        "Not for YouTube links, non-English audio or voice cloning. For speaker labels use identify_speakers. For a denoised recording use clean_audio. For many files use run_batch. " +
        "WAV works directly; other formats need ffmpeg on PATH. The first call downloads a ~21 MB model once; audio is never uploaded. " +
        "Without outputPath it returns text, timed segments, SRT, WebVTT and durationSec. Replaces a file only when overwrite is true.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Absolute path to a local audio file up to 12 hours long (WAV natively; MP3, M4A, OGG, WebM, FLAC, MP4 via ffmpeg)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional absolute path for the transcript in the chosen format. Refuses an existing file unless overwrite is true. Omit to only return the transcript."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        format: z
          .enum(["json", "text", "srt", "vtt"])
          .optional()
          .describe("Format of the saved transcript: text, json, srt or vtt. text is one paragraph without times. Default: the one outputPath ends in (.srt, .vtt or .json), otherwise text."),
        wordTimestamps: z.boolean().optional().describe("Save word timings in JSON for add_captions. English, up to 30 minutes, ~547 MB first use."),
        cache: z.boolean().optional().describe("Reuse recognized words locally when wordTimestamps is enabled."),
        chunkSec: z
          .number()
          .min(5)
          .max(30)
          .optional()
          .describe("Chunk duration in seconds for long recordings (default 25)."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        full: z
          .boolean()
          .optional()
          .describe("Also return the whole transcript, segments, SRT and WebVTT when outputPath is set (default false). Without outputPath they are always returned."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("transcribe", async ({ full, ...args }, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("transcribe", args, { signal, onProgress });
        return await toolReply("transcribe", result, mimeForTranscriptFormat(transcriptFormat(args.format, args.outputPath)), { full });
      }, signal);
    }),
  );

  // cutout (OR-MBG local background removal)
  server.registerTool(
    "cutout",
    {
      title: "Background Remover",
      _meta: { "tooldrawer.app/composition": compositionFor("cutout") },
      description:
        "Remove the background from a local photo and save a transparent PNG by default. Pass inputPath to mask the original subject without redrawing faces or products. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for product shots, profile pictures or stickers that need a transparent, solid or square background. " +
        "Not for erasing objects inside the picture, enlarging small images (use upscale), or other edits. Pass background, trim or square only when a filled, tight or square result is wanted. " +
        "The first call downloads ~30 MB, plus ~39 MB once if a hole needs checking; the image is never uploaded. " +
        "Writes <name>-cutout.png beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, width and height. To enlarge a small cutout pass path to upscale.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Absolute path to a local image file (PNG, JPEG, WebP, TIFF, AVIF)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional absolute destination PNG path. Default: <name>-cutout.png beside the input. Refuses an existing file unless overwrite is true."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        background: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Background fill: "transparent" (default), "white", "dark", or "#hex".'),
        solidBackground: z.boolean().optional().describe("Remove only a uniform outer background around an outlined tile or graphic. Keeps enclosed details."),
        trim: z
          .boolean()
          .optional()
          .describe("Trim transparent border tightly around the subject (default false)."),
        square: z
          .number()
          .int()
          .min(1)
          .max(4096)
          .optional()
          .describe("Center the cutout on a square canvas of this pixel size (e.g. 1024 or 1200)."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("cutout", async ({ full, ...args }, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("cutout", args, { signal, onProgress });
        return await toolReply("cutout", result, "image/png", { full });
      }, signal);
    }),
  );

  // clean_audio (RNNoise WASM denoising + optional pause shortening)
  server.registerTool(
    "clean_audio",
    {
      title: "Clean Up Audio",
      _meta: { "tooldrawer.app/composition": compositionFor("clean-audio") },
      description:
        "Reduce noise in speech recordings and optionally shorten long pauses. " +
        "For how-to questions or missing input, call with {} for a free browser tool. No account or upload needed. " +
        "Use it for podcasts or memos. Set shortenPauses=true to tighten gaps of at least 900 ms to 450 ms by default. Omit it to keep timing. " +
        "Not for music, speaker labels (use identify_speakers) or transcription (use transcribe). For removing background music use remove_music. For video pauses use edit_video. " +
        "RNNoise always denoises first. Pause cuts crossfade room tone and leave leading and trailing silence in place. " +
        "Downloads nothing and uses no network. WAV works directly; other formats need ffmpeg. " +
        "Writes a 48 kHz mono WAV to <name>-clean.wav or outputPath (only replaces if overwrite is true) and returns path, durations and pause cuts.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Absolute path to a local voice recording to clean, up to 12 hours long, e.g. memo.wav (other formats need ffmpeg)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional absolute destination WAV path. Default: <name>-clean.wav beside the input. Refuses an existing file unless overwrite is true."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        shortenPauses: z
          .boolean()
          .optional()
          .describe("Shorten internal pauses after denoising (default false). Leave off for audio synced to video."),
        keepPauseMs: z
          .number()
          .min(0)
          .max(10000)
          .optional()
          .describe("Pause duration to retain in milliseconds when shortenPauses is true (default 450)."),
        minPauseMs: z
          .number()
          .min(50)
          .max(30000)
          .optional()
          .describe("Minimum quiet interval in milliseconds to shorten (default 900)."),
        offline: z
          .boolean()
          .optional()
          .describe("Accepted like the other tools. Changes nothing, because this tool never downloads."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("clean-audio", async ({ full, ...args }, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("clean-audio", args, { signal, onProgress });
        return await toolReply("clean-audio", result, "audio/wav", { full });
      }, signal);
    }),
  );

  // upscale (Super Resolution 10)
  server.registerTool(
    "upscale",
    {
      title: "Image Upscaler",
      _meta: { "tooldrawer.app/composition": compositionFor("upscale") },
      description:
        "Enlarge a small local still image to 3x its width and height by default and save a PNG that preserves transparency. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it to sharpen small logos, icons, product thumbnails or screenshots up to 12 MB, 1,024 pixels per side and 600,000 pixels total. " +
        "Not for large photos, format conversion or shrinking images, or removing backgrounds (use cutout). For a smaller result, set width in pixels. Check lettering against the original because estimated detail can change edges. " +
        "The first call downloads a small (240 KB) model once, then runs offline; the image is never uploaded. " +
        "Writes <name>-upscaled.png beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, width and height. The PNG can go to cutout next.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional().describe("Absolute path to a local still image (PNG, JPEG, WebP, TIFF, AVIF, GIF), up to 1,024 px per side."),
        outputPath: z.string().trim().min(1).optional().describe("Optional absolute destination PNG path. Default: <name>-upscaled.png beside the input. Refuses an existing file unless overwrite is true."),
        overwrite: z.boolean().optional().describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        width: z.number().int().min(1).max(3072).optional().describe("Target output width in pixels, up to 3x the original width (default 3x)."),
        detail: z.number().int().min(0).max(100).optional().describe("Strength of added super-resolution detail from 0 to 100 (default 50)."),
        offline: z.boolean().optional().describe("Fail instead of downloading missing model assets (default false)."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("upscale", async ({ full, ...args }, { signal, onProgress }) => {
      return enqueueInference(async () => toolReply("upscale", await jobs.run("upscale", args, { signal, onProgress }), "image/png", { full }), signal);
    }),
  );

  // edit_video (filler and pause cuts in a headless Chrome)
  server.registerTool(
    "edit_video",
    {
      title: "Remove Fillers & Pauses",
      _meta: { "tooldrawer.app/composition": compositionFor("edit-video") },
      description:
        "Remove filler words (um, uh) and shorten long pauses in English video. Cut both tracks together. Save H.264/AAC MP4. " +
        "For how-to questions or missing input, call with {} for a free browser tool. No account or upload needed. " +
        "Use it for interviews and lessons up to 30 minutes. Not for cutting chosen words, captions or music. For moments use find_moments, music use remove_music, vertical crop use reframe_video, captions use add_captions, audio use clean_audio. " +
        "Made for Mac and Windows; Chrome on Linux usually lacks AAC. Needs Google Chrome installed. The first call downloads ~580 MB once; never uploaded. " +
        "If long video times out, run `tooldrawer edit-video` in a terminal. Large frames may shrink; HDR becomes SDR. " +
        "Writes <name>-edited.mp4 or outputPath (only replaces if overwrite is true) and returns path and cut counts. Pass path to transcribe.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Absolute path to a local English video up to 30 minutes long, e.g. update.mp4 (MP4, MOV or WebM)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional absolute destination MP4 path. Default: <name>-edited.mp4 beside the input. Refuses an existing file unless overwrite is true."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        removeFillers: z
          .boolean()
          .optional()
          .describe("Cut filler words such as um and uh (default true). Cannot be false together with shortenPauses."),
        shortenPauses: z
          .boolean()
          .optional()
          .describe("Shorten long pauses between words (default true). Time before the first word and after the last stays in. Cannot be false together with removeFillers."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("edit-video", async ({ full, ...args }, { signal, onProgress }) => {
      if (args.removeFillers === false && args.shortenPauses === false) {
        throw inputError("Nothing to edit: removeFillers and shortenPauses are both false.", "Set at least one of them to true, or omit both.");
      }
      return await enqueueInference(async () => {
        const result = await jobs.run("edit-video", args, { signal, onProgress });
        return await toolReply("edit-video", result, "video/mp4", { full });
      }, signal);
    }),
  );

  server.registerTool(
    "add_captions",
    {
      title: "Add Captions",
      _meta: { "tooldrawer.app/composition": compositionFor("add-captions") },
      description: "Burn word-timed English captions into a new local MP4. Use it after reframe_video to highlight each spoken word. " +
        "Use FFmpeg and ffprobe or Chrome for videos up to 30 minutes. The first call downloads about 547 MB unless wordsPath is supplied. " +
        "The video is processed locally and never uploaded. Not for separate subtitles (use transcribe). To shorten pauses use edit_video. For vertical framing use reframe_video. Pass {} for a browser link. " +
        "Writes <name>-captioned.mp4 beside the input, or outputPath (only replaces if overwrite is true), and returns path, duration and word count. Full results include the spoken words.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional().describe("Local MP4, MOV or WebM path."),
        outputPath: z.string().trim().min(1).optional().describe("Default path is <name>-captioned.mp4."),
        layoutPath: z.string().trim().min(1).optional().describe("Optional path to full Reframe Video JSON to center captions between stacked speakers."),
        previewStart: z.number().min(0).max(1800).optional().describe("Preview start in seconds, with previewDuration."),
        previewDuration: z.number().min(0.01).max(1800).optional().describe("Render this many seconds with FFmpeg."),
        font: z.string().max(64).optional().describe("Installed font family, for example Arial. Defaults to the preset font."),
        fontSize: z.number().int().min(8).max(256).optional().describe("Font size in pixels, 8 to 256. Default scales with video size."),
        maxWords: z.number().int().min(1).max(12).optional().describe("Maximum words per phrase, 1 to 12 (default 5)."),
        maxLines: z.number().int().min(1).max(2).optional().describe("Maximum lines per phrase, 1 or 2 (default 2)."),
        safeMargin: z.number().min(0).max(0.4).optional().describe("Horizontal inset on each side as a fraction of width."),
        textColor: z.string().regex(/^#[a-fA-F0-9]{6}$/).optional().describe("Plain word color as hex, for example #FFFFFF."),
        highlightColor: z.string().regex(/^#[a-fA-F0-9]{6}$/).optional().describe("Accent hex color such as #FFD700. Overrides color."),
        position: z.enum(["auto", "top", "center", "bottom"]).optional().describe("Default auto uses supplied scenes or looks for stacked panels in portrait video with FFmpeg."),
        cache: z.boolean().optional().describe("Reuse locally cached words with FFmpeg. Set false to skip reading and saving them."),
        wordsPath: z.string().trim().min(1).optional().describe("Timed words JSON or SRT/VTT with estimated word times from the same timeline."),
        style: z.enum(["highlight", "karaoke", "classic", "stack", "editorial", "solo"]).optional().describe("Caption appearance (default highlight)."),
        color: z.enum(["gold", "mint", "pink", "sky", "white"]).optional().describe("Accent color (default gold)."),
        overwrite: z.boolean().optional().describe("Allow replacing an existing output file (default false)."),
        offline: z.boolean().optional().describe("Use cached models only."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("add-captions", async (args, { signal, onProgress }) => enqueueInference(async () => {
      const result = await jobs.run("add-captions", args, { signal, onProgress });
      return toolReply("add-captions", result, "video/mp4", { full: args.full });
    }, signal)),
  );

  // reframe_video (wide to vertical with local speaker tracking)
  const reframeOverrideSchema = z.strictObject({
    scene: z.number().int().min(1).optional()
      .describe("Scene number from scenes, counted before any override, with the same mode, size and autoSplit. Where a reply says null, use start and end instead."),
    start: z.number().min(0).optional()
      .describe("Range start time in seconds of the original video. Required with end when scene is omitted. An edge within 0.08 s of a scene edge moves onto it."),
    end: z.number().gt(0).optional()
      .describe("Range end time in seconds, greater than start. Required with start when scene is omitted."),
    layout: z.enum(["follow", "split", "fit"]).optional()
      .describe("Override layout for this section: follow, split or fit."),
    speaker: z.string().trim().min(1).optional()
      .describe("Person to follow: left, right, middle, or a track id such as s0p2."),
    offsetX: z.number().min(-1).max(1).optional()
      .describe("Move a follow or split crop horizontally by a fraction of its width from -1 (left) to 1 (right), default 0."),
    panel: z.literal([0, 1]).optional()
      .describe("Split-screen panel to nudge with offsetX: 0 for top (default) or 1 for bottom. 1 is refused where there is no split screen."),
  });

  server.registerTool(
    "reframe_video",
    {
      title: "Reframe Video",
      _meta: { "tooldrawer.app/composition": compositionFor("reframe-video") },
      description:
        "Crop a local wide video to vertical 9:16 so it follows whoever is speaking, and save a new H.264/AAC MP4 (720x1280 or 1080x1920). " +
        "For how-to questions or missing input, call with {} for a free browser tool. " +
        "Use it for interviews, podcasts and calls up to 30 minutes. Pass analyzeOnly=true to inspect scenes, then overrides to re-export from cache. " +
        "Not for trimming. For moments use find_moments. For captions use add_captions. To cut fillers or pauses first use edit_video. " +
        "Uses FFmpeg and ffprobe or Chrome. The first call downloads ~23 MB once; the video is never uploaded. " +
        "The choice of speaker can be wrong. Watch the result and use full=true to see each scene. " +
        "Writes <name>-vertical.mp4 or outputPath (only replaces if overwrite is true) and returns path, size, counts, bytes and sha256. analyzeOnly=true returns scenes without saving; full=true adds them.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional()
          .describe("Absolute path to a local wide video up to 30 minutes long, e.g. interview.mp4 (MP4, MOV or WebM)."),
        outputPath: z.string().trim().min(1).optional()
          .describe("Optional absolute destination MP4 path. Default: <name>-vertical.mp4 beside the input. Omit with analyzeOnly=true."),
        mode: z.enum(["auto", "split", "fit"]).optional()
          .describe("Whole-video layout: auto follows the speaker (default), split stacks two people, fit keeps the whole picture over a blurred copy."),
        size: z.literal([720, 1080]).optional()
          .describe("Output width in pixels: 720 (720x1280) or 1080 (1080x1920). Default: 720 for 720p sources, 1080 for 1080p or larger."),
        autoSplit: z.boolean().optional()
          .describe("Automatically switch to split screen during crosstalk in auto mode (default true)."),
        analyzeOnly: z.boolean().optional()
          .describe("Inspect detected scenes and speakers without encoding an MP4 (default false). Caches analysis locally for fast re-export."),
        overrides: z.array(reframeOverrideSchema).max(100).optional()
          .describe('Per-scene or time-range framing overrides (up to 100 items), e.g. [{ scene: 2, speaker: "right" }] or [{ start: 10, end: 15, layout: "split" }]. Every call starts from the automatic framing, so send all the overrides to keep, new ones last. Later ones win where they overlap.'),
        overwrite: z.boolean().optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        offline: z.boolean().optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("reframe-video", async ({ full, ...args }, { signal, onProgress }) => {
      if (args.analyzeOnly && args.outputPath) {
        throw inputError(
          "Cannot combine outputPath with analyzeOnly.",
          "Omit outputPath to inspect scenes, or omit analyzeOnly to save the MP4.",
        );
      }
      return await enqueueInference(async () => {
        const result = await jobs.run("reframe-video", args, { signal, onProgress });
        const { resultNotice } = await import("./tools/reframe-video.mjs");
        return await toolReply("reframe-video", result, "video/mp4", { full, more: resultNotice(result) });
      }, signal);
    }),
  );

  // Media tools (find_moments, identify_speakers, remove_music)
  const mediaTools = createMediaTools({
    FULL_RESULT,
    WRITE_LOCAL_ANNOTATIONS,
    jobs,
    measured,
    enqueueInference,
    toolReply,
    mimeForTranscriptFormat,
  });
  server.registerTool("find_moments", mediaTools.find_moments.config, mediaTools.find_moments.handler);
  server.registerTool("identify_speakers", mediaTools.identify_speakers.config, mediaTools.identify_speakers.handler);
  server.registerTool("remove_music", mediaTools.remove_music.config, mediaTools.remove_music.handler);

  // run_batch (one plan over many files, in the same worker and queue)
  server.registerTool(
    "run_batch",
    {
      title: "Run a Batch",
      description:
        "Run a sequence of local tools over files or folders and save each step in outputDir. " +
        "Use it for 100 recordings or to edit videos and then transcribe the edits for subtitles. " +
        "Not for different settings per file. SRT and VTT match the preceding media filename. For a single task use transcribe or edit_video. " +
        "Models download once and ToolDrawer runs on this computer. Files are never uploaded. Supply existing file or folder paths. Retry a timeout once with the same outputDir, then use tooldrawer batch in a terminal if stalled. " +
        "Returns counts and manifestPath. Read the linked resource for output paths. Skips count as successes. Check omitted for excluded entries and firstFailure before retrying.",
      inputSchema: z.strictObject({
        inputs: z
          .array(z.string().trim().min(1))
          .min(1)
          .describe('Absolute file or folder paths the user supplied, e.g. ["/recordings"]. A folder adds only the supported files directly inside it.'),
        steps: z
          .array(z.preprocess((name) => findTool(name)?.cliName ?? name, z.enum(BATCH_STEPS)))
          .min(1)
          .describe('Steps to run on each file in order, such as ["edit-video", "transcribe"]. Each must accept what the step before it saves. speak reads .txt files.'),
        outputDir: z
          .string()
          .trim()
          .min(1)
          .describe("Absolute folder path for the results and manifest, such as /recordings/transcripts. It cannot be an input folder. Use the same one to resume."),
        voice: z.string().trim().min(1).optional().describe("Preset for all speak steps, such as Emma (British). Default af_heart."),
        width: z.number().int().min(1).max(3072).optional().describe("Width for upscale in pixels, up to 3× input."),
        keepPauses: z.boolean().optional().describe("Set true to remove only fillers in edit-video. By default it also shortens long pauses."),
        solidBackground: z.boolean().optional().describe("Set true for graphics on a uniform background to keep enclosed details. Default false uses the cutout model."),
        format: z
          .enum(["text", "srt", "vtt", "json"])
          .optional()
          .describe("Output format: text, srt, vtt or json (default text for transcribe, json for identify-speakers). Only when transcribe or identify-speakers is the last step."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("batch", (args, { signal, onProgress }) =>
      enqueueInference(async () => {
        const uri = pathToFileURL(join(localPath(args.outputDir), MANIFEST_NAME)).href;
        const result = await jobs.run("batch", { ...args, includeOutputIndex: true }, {
          signal,
          onProgress(event) {
            // Each step announces itself before it can replace an unfinished
            // result. A stopped job may never send a new index. A refused
            // plan starts no steps and leaves the previous list valid.
            if (event.batch) batchIndexes.delete(uri);
            onProgress(event);
          },
        });
        return batchReply(result, batchIndexes);
      }, signal)),
  );

  return server;
}

function describeFailure(err) {
  return err instanceof Error ? err.stack || err.message : String(err);
}

// Keep a stray rejection from killing the session, log crashes to stderr (stdout
// carries the protocol), and exit cleanly when the host closes a pipe or stops us.
export function installProcessHandlers(server, { proc = process, stdin = process.stdin } = {}) {
  let stopping = false;
  const log = (text) => {
    try {
      proc.stderr.write(`tooldrawer mcp: ${text}\n`);
    } catch {
      // stderr already closed; nothing else to do.
    }
  };
  const shutdown = async (code) => {
    if (stopping) return;
    stopping = true;
    const forced = setTimeout(() => proc.exit(code), 2000);
    forced.unref?.();
    await server.close().catch(() => {});
    proc.exit(code);
  };
  const onRejection = (reason) => log(`unhandled rejection: ${describeFailure(reason)}`);
  const onException = (err) => {
    log(`uncaught exception: ${describeFailure(err)}`);
    void shutdown(1);
  };
  const onStop = () => void shutdown(0);
  proc.on("unhandledRejection", onRejection);
  proc.on("uncaughtException", onException);
  proc.on("SIGTERM", onStop);
  proc.on("SIGINT", onStop);
  stdin.on("end", onStop);
  stdin.on("close", onStop);
  proc.stdout.on("error", onStop);
  return shutdown;
}

export async function startMcpServer(options = {}) {
  const server = createMcpServer(options);
  const transport = new StdioServerTransport();
  installProcessHandlers(server);
  await server.connect(transport);
  return server;
}
