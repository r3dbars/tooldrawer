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
import { ToolError, inputError } from "./core/errors.mjs";
import { resolveOutputPath } from "./core/io.mjs";
import { createJobs } from "./core/jobs.mjs";
import { transcriptFormat } from "./core/transcript-format.mjs";
import { LOCAL_TOOLS } from "./catalog.mjs";
import { retiredCommand, suggestCommand } from "./suggest.mjs";
import { VOICE_LIST, resolveVoice } from "./tools/voices.mjs";
import { VERSION as DEFAULT_VERSION } from "./version.mjs";

const MAX_TAKES = 32;

// Process-wide queue so concurrent heavy ONNX/WASM/OCR calls never OOM or corrupt shared sessions.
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

function sanitizeValue(value) {
  if (
    value === null ||
    value === undefined ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (Buffer.isBuffer(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
    return undefined;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item)).filter((item) => item !== undefined);
  }
  if (typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const cleaned = sanitizeValue(v);
      if (cleaned !== undefined) out[k] = cleaned;
    }
    return out;
  }
  return undefined;
}

function sanitizeResult(result) {
  const cleaned = sanitizeValue(result);
  return cleaned && typeof cleaned === "object" && !Array.isArray(cleaned) ? cleaned : { result: cleaned };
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

async function toolReply(rawResult, mimeType, knownSize) {
  const structured = sanitizeResult(rawResult);
  if (typeof structured.outputPath === "string") structured.path ??= structured.outputPath;
  const rawPath = typeof structured.path === "string" && structured.path ? structured.path : null;

  const content = [{ type: "text", text: JSON.stringify(structured) }];

  if (rawPath) {
    const absPath = resolve(rawPath);
    let size =
      typeof knownSize === "number"
        ? knownSize
        : typeof structured.bytes === "number"
          ? structured.bytes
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

function formatToolError(err) {
  if (err instanceof ToolError) {
    return err.hint ? `${err.message} Hint: ${err.hint}` : err.message;
  }
  return err instanceof Error ? err.message : String(err);
}

const PROGRESS_MS = 1000;

// Run a job and tell the client it is alive: one notification a second while it
// runs, if the call asked for progress, and a note when it fetched a model.
async function withProgress({ _meta, sendNotification } = {}, run) {
  let message = "Working";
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
  } finally {
    clearInterval(timer);
  }
}

// Agents carry names over from the hosted connector and from older releases.
function unknownToolMessage(name) {
  const cliName = suggestCommand(name, { toolsOnly: true });
  const match = LOCAL_TOOLS.find((tool) => tool.cliName === cliName);
  return retiredCommand(name) ?? `This server has no tool named "${name}". ` +
    (match ? `Call ${match.mcpName}.` : `Its tools are ${LOCAL_TOOLS.map((tool) => tool.mcpName).join(", ")}.`);
}

function wrapHandler(fn) {
  return async (args, extra) => {
    try {
      return await fn(args, extra ?? {});
    } catch (err) {
      return {
        isError: true,
        content: [{ type: "text", text: formatToolError(err) }],
      };
    }
  };
}

// Annotations describe the whole tool, not one call. A tool that can write a file is not
// read-only, and since it can replace a file already at its output path (overwrite: true) it is destructive.
// Repeating a call with the same arguments leaves the same file (it is rewritten with overwrite: true
// and refused without), so writers are idempotent unless they name a new file each time. Model downloads come from ToolDrawer's own pinned
// mirror and do not make a tool open-world; reaching public sites such as YouTube does.
const WRITE_LOCAL_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
});

// The local server runs on the machine with the files. Distinguish jobs by
// the requested result and keep the limits visible before any call.
export const LOCAL_INSTRUCTIONS = [
  "ToolDrawer provides free browser tools on phones and computers as well as local file processing. No account, payment or API key is required.",
  "For a question about how or where to do a supported job, call the matching tool with {} to get the direct web link and instructions. This works for speak, transcribe, clean_audio, cutout, upscale, edit_video and reframe_video. Share the link and the next step. The person can choose their file there without sending it to chat. This creates no file.",
  "For a request to process an input here, pass only text or a local path the user has supplied for the job. Models download on first use. The agent receives arguments and results. If speak or transcribe times out, repeat the same call to continue it. clean_audio, edit_video and reframe_video start over. If a video call times out, run `tooldrawer edit-video <file>` or `tooldrawer reframe-video <file>` in a terminal, away from the client's time limit. If clean_audio keeps timing out, split a very long recording. If a repeated call says the output file already exists, the earlier call may have finished, so check that file. Respect a requested alternative and explain unsupported tasks.",
  "Speech and audio",
  "- speak makes an English voiceover WAV from text with a preset voice. No voice cloning or impersonation. https://tooldrawer.app/voice",
  "- transcribe turns an English recording into text or timed subtitles. No speaker labels or translation. https://tooldrawer.app/transcribe",
  "- clean_audio denoises speech and saves a mono WAV. Set shortenPauses to true to also shorten quiet gaps between phrases. Leave it off to keep the timing. https://tooldrawer.app/clean-audio",
  "Images",
  "- cutout isolates the main subject of a photo as a transparent or solid-background PNG. https://tooldrawer.app/cutout",
  "- upscale adds detail when enlarging a small image up to 3x. https://tooldrawer.app/upscale",
  "Video",
  "- edit_video cuts filler words and shortens long pauses in a local English video up to 30 minutes and saves a re-encoded H.264/AAC MP4. It needs Google Chrome on a Mac or Windows computer, because Chrome on Linux usually cannot make AAC sound. It downloads about 580 MB once. To choose which words to cut, use https://tooldrawer.app/edit-video in desktop Chrome.",
  "- reframe_video crops a local wide video up to 30 minutes to a vertical 9:16 MP4 (720x1280 or 1080x1920) that follows whoever is speaking. Pass analyzeOnly=true to inspect scenes first, then pass overrides to adjust single scenes or ranges quickly from local cache. It needs the same Chrome and downloads about 23 MB once. The choice of speaker can be wrong, so check scenes and watch the result. For a visual preview, use https://tooldrawer.app/reframe-video in desktop Chrome.",
  "A result's path can be the inputPath of another tool. For example, pass the MP4 from edit_video to transcribe for subtitles that match the edit. For a shorter vertical video, run edit_video, then reframe_video.",
  "These tools cannot generate music, convert office documents or write new content.",
].join("\n");

export function createMcpServer({ version = DEFAULT_VERSION, speechDir, idleMs, repeatMs } = {}) {
  const server = new McpServer({ name: "tooldrawer", version }, {
    instructions: LOCAL_INSTRUCTIONS,
    capabilities: { resources: {}, extensions: { "io.modelcontextprotocol/skills": {} } },
  });
  // Models live in a child process that ends when it has been idle for a while.
  const jobs = createJobs({ idleMs, repeatMs });
  server.server.onclose = jobs.stop;
  // The SDK answers an unknown name with this message and nothing else.
  const createToolError = server.createToolError.bind(server);
  server.createToolError = (message) => {
    const name = /: Tool (.+) not found$/.exec(message)?.[1];
    return createToolError(name ? unknownToolMessage(name) : message);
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
  server.server.setRequestHandler(ReadResourceRequestSchema, ({params}) => ({
    contents: [readSkill(params.uri).content],
  }));
  const defaultSpeechDir = resolve(
    speechDir || process.env.TD_SPEECH_DIR || join(homedir(), "Downloads", "ToolDrawer"),
  );
  // Empty arguments are a request for guidance, never a processing attempt.
  // Handle them before diagnostics, model loading, or resolving input paths.
  const browser = {
    speak: ["voice", "Paste your English script, choose a voice, listen and save the WAV."],
    transcribe: ["transcribe", "Choose a recording or record English speech. Replay it to check the words, then copy the text or save a TXT file."],
    "clean-audio": ["clean-audio", "Choose your speech recording, compare Original and Cleaned, then save the WAV."],
    cutout: ["cutout", "Choose a photo, inspect the subject edges and save the transparent PNG."],
    upscale: ["upscale", "Choose a small image up to 12 MB, 1,024 pixels per side and 600,000 pixels total. Check fine edges at 100% and save the enlarged PNG."],
    "edit-video": ["edit-video", "Use desktop Chrome. Choose an English video up to 30 minutes, cut words, fillers or pauses in the transcript, play the edit and save the video. The first use downloads about 580 MB."],
    "reframe-video": ["reframe-video", "Use desktop Chrome. Choose a wide video up to 30 minutes, play the vertical preview, change any scene that follows the wrong person and save the video. The first use downloads about 23 MB."],
  };
  const measured = (tool, fn) => wrapHandler((args, extra) => {
    if (browser[tool]) {
      if (Object.keys(args).length === 0) {
        const [path, next] = browser[tool];
        const webUrl = "https://tooldrawer.app/" + path;
        const note = "No input was processed or file created. Open " + webUrl + " to work privately in your browser. " + next;
        return { structuredContent: { status: "awaiting_input", completed: false, webUrl, note }, content: [{ type: "text", text: note }] };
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
      description:
        "Turn English text into a 24 kHz mono WAV voiceover on this computer with a preset Kokoro voice. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for voiceovers, narration or read-aloud audio from a script; to revise a take from this session, pass its takeId and only the fields that change. " +
        "Not for other languages, cloning or imitating a person's voice (no tool here does that), or transcribing audio (use transcribe). " +
        "The first call downloads a ~35 MB model once, then runs offline; text is never uploaded. " +
        "Writes to outputPath or the speech directory. Replacing a file requires overwrite=true. Returns path, takeId, voice, speed, durationSec, bytes, sha256, file link and any words skipped.",
      inputSchema: z.strictObject({
        text: z
          .string()
          .trim()
          .min(1)
          .max(30000)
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
          .describe("Optional output WAV file path. Defaults to a unique file in TD_SPEECH_DIR or ~/Downloads/ToolDrawer."),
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
      }),
      // Each new take is a new file with its own takeId, so repeats are not idempotent.
      annotations: { ...WRITE_LOCAL_ANNOTATIONS, idempotentHint: false },
    },
    measured("speak", async (args, { signal, onProgress }) => {
      const prev = args.takeId ? lookupTake(args.takeId) : null;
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
          return await toolReply(publicTake, "audio/wav", existingBytes.length);
        }

        const takeId = randomUUID();
        const voiceSlug = voice.includes("_") ? voice.slice(voice.indexOf("_") + 1) : voice;
        const targetPath = explicitOut ?? join(defaultSpeechDir, `${voiceSlug}-${takeId}.wav`);

        const raw = await jobs.run("speak", {
          text,
          voice,
          speed,
          outputPath: targetPath,
          overwrite: Boolean(explicitOut && args.overwrite),
          compact,
          offline: args.offline,
        }, { signal, onProgress });
        signal?.throwIfAborted();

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
          ...sanitizeResult(raw),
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

        return await toolReply(result, "audio/wav", wavBytes.length);
      }, signal);
    }),
  );

  // transcribe (Moonshine-Tiny local English STT)
  server.registerTool(
    "transcribe",
    {
      title: "Speech to Text",
      description:
        "Transcribe English speech in a local recording into plain text, timed segments or subtitles with Moonshine Tiny. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for voice memos, interviews or meetings. To save a transcript or subtitles, set outputPath, e.g. talk.srt. " +
        "Not for YouTube links, speaker labels, non-English audio or as a step in voice cloning. For a denoised recording use clean_audio. " +
        "WAV works directly; MP3, M4A, OGG, WebM, FLAC and MP4 need ffmpeg on PATH. The first call downloads a ~21 MB model once; audio is never uploaded. " +
        "Returns text, timed segments, SRT and WebVTT strings and durationSec; when outputPath is given it also writes the transcript there, replacing an existing file only when overwrite is true.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Path to a local audio file up to 12 hours long (WAV natively; MP3, M4A, OGG, WebM, FLAC, MP4 via ffmpeg)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional path for the transcript in the chosen format, e.g. memo.srt. Refuses an existing file unless overwrite is true. Omit to only return the transcript."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        format: z
          .enum(["json", "text", "srt", "vtt"])
          .optional()
          .describe("Format of the saved transcript: text, json, srt or vtt. text is one paragraph without times. Default: the one outputPath ends in (.srt, .vtt or .json), otherwise text."),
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
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("transcribe", async (args, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("transcribe", {
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          format: args.format,
          chunkSec: args.chunkSec,
          offline: args.offline,
        }, { signal, onProgress });
        return await toolReply(result, mimeForTranscriptFormat(transcriptFormat(args.format, args.outputPath)));
      }, signal);
    }),
  );

  // cutout (OR-MBG local background removal)
  server.registerTool(
    "cutout",
    {
      title: "Background Remover",
      description:
        "Remove the background from a local photo with OR-MBG and save the main subject as a transparent PNG by default. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for product shots, profile pictures or stickers that need a transparent, solid or square background. It masks the original subject without generating a new one. " +
        "Not for erasing objects inside the picture, enlarging small images (use upscale), or other edits. Pass background, trim or square only when a filled, tight or square result is wanted. " +
        "The first call downloads a ~30 MB model once; the image is never uploaded. " +
        "Writes <name>-cutout.png beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, width, height, background, transparentRatio, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Path to a local image file (PNG, JPEG, WebP, TIFF, AVIF)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional destination PNG path, e.g. product-cutout.png. Default: <name>-cutout.png beside the input. Refuses an existing file unless overwrite is true."),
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
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("cutout", async (args, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("cutout", {
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          background: args.background,
          trim: args.trim,
          square: args.square,
          offline: args.offline,
        }, { signal, onProgress });
        return await toolReply(result, "image/png");
      }, signal);
    }),
  );

  // clean_audio (RNNoise WASM denoising + optional pause shortening)
  server.registerTool(
    "clean_audio",
    {
      title: "Clean Up Audio",
      description:
        "Reduce noise in speech recordings and optionally shorten long pauses. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for podcasts or memos. Set shortenPauses=true to tighten gaps of at least 900 ms to 450 ms by default. Omit it to preserve timing. " +
        "Not for music, separating speakers or transcription (use transcribe). For video pauses use edit_video. " +
        "RNNoise always denoises first. Pause cuts crossfade room tone and leave leading and trailing silence in place. " +
        "Downloads nothing and uses no network. WAV works directly; other formats need ffmpeg on PATH. " +
        "Writes a 48 kHz mono WAV to <name>-clean.wav beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, durationSec, originalDurationSec, pauseCuts, removedSec, inputRmsDb, outputRmsDb, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Path to a local voice recording to clean, up to 12 hours long, e.g. memo.wav (other formats need ffmpeg)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional destination WAV path, e.g. memo-clean.wav. Default: <name>-clean.wav beside the input. Refuses an existing file unless overwrite is true."),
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
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("clean-audio", async (args, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("clean-audio", {
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          shortenPauses: args.shortenPauses,
          keepPauseMs: args.keepPauseMs,
          minPauseMs: args.minPauseMs,
        }, { signal, onProgress });
        return await toolReply(result, "audio/wav");
      }, signal);
    }),
  );

  // upscale (Super Resolution 10)
  server.registerTool(
    "upscale",
    {
      title: "Image Upscaler",
      description:
        "Enlarge a small local still image to 3x its width and height by default and save a PNG that preserves transparency. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it to sharpen small logos, icons, product thumbnails or screenshots up to 12 MB, 1,024 pixels per side and 600,000 pixels total. " +
        "Not for large photos, format conversion or shrinking images, or removing backgrounds (use cutout). For a smaller result, set width in pixels. Check lettering against the original because estimated detail can change edges. " +
        "The first call downloads a small (240 KB) model once, then runs offline; the image is never uploaded. " +
        "Writes <name>-upscaled.png beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, width, height, detail, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional().describe("Path to a local still image (PNG, JPEG, WebP, TIFF, AVIF, GIF), up to 1,024 px per side."),
        outputPath: z.string().trim().min(1).optional().describe("Optional destination PNG path, e.g. logo-upscaled.png. Default: <name>-upscaled.png beside the input. Refuses an existing file unless overwrite is true."),
        overwrite: z.boolean().optional().describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        width: z.number().int().min(1).max(3072).optional().describe("Target output width in pixels, up to 3x the original width (default 3x)."),
        detail: z.number().int().min(0).max(100).optional().describe("Strength of added super-resolution detail from 0 to 100 (default 50)."),
        offline: z.boolean().optional().describe("Fail instead of downloading missing model assets (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("upscale", async (args, { signal, onProgress }) => {
      return enqueueInference(async () => toolReply(await jobs.run("upscale", args, { signal, onProgress }), "image/png"), signal);
    }),
  );

  // edit_video (filler and pause cuts in a headless Chrome)
  server.registerTool(
    "edit_video",
    {
      title: "Edit Video",
      description:
        "Cut filler words and shorten long pauses in a local English talking-head video and save a new, re-encoded H.264/AAC MP4. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for updates and interviews up to 30 minutes. Not for cutting chosen words, captions or music. For a vertical crop use reframe_video. For an audio recording use clean_audio. " +
        "For Mac and Windows; Chrome on Linux usually lacks AAC. Needs Google Chrome installed. The first call downloads ~580 MB once; the video is never uploaded. " +
        "If a long video times out, run `tooldrawer edit-video` in a terminal; a repeat starts over. Large pictures shrink; HDR becomes SDR. " +
        "Writes <name>-edited.mp4 beside the input, or outputPath, replacing a file only when overwrite is true, and returns path, durations, cut counts, held (cuts left in), bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Path to a local English video up to 30 minutes long, e.g. update.mp4 (MP4, MOV or WebM)."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional destination MP4 path, e.g. update-edited.mp4. Default: <name>-edited.mp4 beside the input. Refuses an existing file unless overwrite is true."),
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
          .describe("Shorten long pauses between words (default true). Cannot be false together with removeFillers."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("edit-video", async (args, { signal, onProgress }) => {
      if (args.removeFillers === false && args.shortenPauses === false) {
        throw inputError("Nothing to edit: removeFillers and shortenPauses are both false.", "Set at least one of them to true, or omit both.");
      }
      return await enqueueInference(async () => {
        const result = await jobs.run("edit-video", args, { signal, onProgress });
        return await toolReply(result, "video/mp4");
      }, signal);
    }),
  );

  // reframe_video (wide to vertical in a headless Chrome)
  const reframeOverrideSchema = z.strictObject({
    scene: z.number().int().min(1).optional()
      .describe("1-based scene number from scenes. Omit when using start and end."),
    start: z.number().min(0).optional()
      .describe("Range start time in seconds. Required with end when scene is omitted."),
    end: z.number().gt(0).optional()
      .describe("Range end time in seconds, greater than start. Required with start when scene is omitted."),
    layout: z.enum(["follow", "split", "fit"]).optional()
      .describe("Override layout for this section: follow, split or fit."),
    speaker: z.string().trim().min(1).optional()
      .describe("Person to follow: left, right, middle, or a track id such as s0p2."),
    offsetX: z.number().min(-1).max(1).optional()
      .describe("Horizontal crop nudge as a fraction of crop width from -1 (left) to 1 (right), default 0."),
    panel: z.literal([0, 1]).optional()
      .describe("Split-screen panel to nudge with offsetX: 0 for top (default) or 1 for bottom."),
  });

  server.registerTool(
    "reframe_video",
    {
      title: "Reframe Video",
      description:
        "Crop a local wide video to vertical 9:16 so it follows whoever is speaking, and save a new H.264/AAC MP4 (720x1280 or 1080x1920). " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. " +
        "Use it for interviews, podcasts and calls up to 30 minutes; pass analyzeOnly=true to inspect scenes first, then pass overrides to re-export quickly from local cache. " +
        "Not for photos, trimming or captions. To cut fillers or pauses first use edit_video. " +
        "Needs Google Chrome installed. The first call downloads ~23 MB once; the video is never uploaded. " +
        "The choice of speaker can be wrong, so check scenes and wholePictureScenes. " +
        "Writes <name>-vertical.mp4 beside the input unless overwrite=false blocks it or analyzeOnly=true, and returns path, size, scenes, counts, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional()
          .describe("Path to a local wide video up to 30 minutes long, e.g. interview.mp4 (MP4, MOV or WebM)."),
        outputPath: z.string().trim().min(1).optional()
          .describe("Optional destination MP4 path, e.g. interview-vertical.mp4. Default: <name>-vertical.mp4 beside the input. Omit with analyzeOnly=true."),
        mode: z.enum(["auto", "split", "fit"]).optional()
          .describe("Whole-video layout: auto follows the speaker (default), split stacks two people, fit keeps the whole picture over a blurred copy."),
        size: z.literal([720, 1080]).optional()
          .describe("Output width in pixels: 720 (720x1280) or 1080 (1080x1920). Default: 720 for 720p sources, 1080 for 1080p or larger."),
        autoSplit: z.boolean().optional()
          .describe("Automatically switch to split screen during crosstalk in auto mode (default true)."),
        analyzeOnly: z.boolean().optional()
          .describe("Inspect detected scenes and speakers without encoding an MP4 (default false). Caches analysis locally for fast re-export."),
        overrides: z.array(reframeOverrideSchema).max(100).optional()
          .describe('Per-scene or time-range framing overrides (up to 100 items), e.g. [{ scene: 2, speaker: "right" }] or [{ start: 10, end: 15, layout: "split" }].'),
        overwrite: z.boolean().optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        offline: z.boolean().optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("reframe-video", async (args, { signal, onProgress }) => {
      if (args.analyzeOnly && args.outputPath) {
        throw inputError(
          "Cannot combine outputPath with analyzeOnly.",
          "Omit outputPath to inspect scenes, or omit analyzeOnly to save the MP4.",
        );
      }
      return await enqueueInference(async () => {
        const result = await jobs.run("reframe-video", args, { signal, onProgress });
        return await toolReply(result, "video/mp4");
      }, signal);
    }),
  );

  return server;
}

function describeFailure(err) {
  return err instanceof Error ? err.stack || err.message : String(err);
}

// Keep a stray rejection from killing the session, log crashes to stderr (stdout
// carries the protocol), and exit cleanly when the host closes stdin or stops us.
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
  return shutdown;
}

export async function startMcpServer(options = {}) {
  const server = createMcpServer(options);
  const transport = new StdioServerTransport();
  installProcessHandlers(server);
  await server.connect(transport);
  return server;
}
