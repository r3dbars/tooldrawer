import { skillList, skillByUri } from "./skills.mjs";
import { McpError, ErrorCode, ReadResourceRequestSchema, ListResourcesRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { measure } from "./core/diagnostics.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolError, inputError } from "./core/errors.mjs";
import { MANIFEST_NAME } from "./core/batch.mjs";
import { localPath, resolveOutputPath } from "./core/io.mjs";
import { createJobs } from "./core/jobs.mjs";
import { compositionFor } from "./core/composition.mjs";
import { receiptFor } from "./core/receipt.mjs";
import { transcriptFormat } from "./core/transcript-format.mjs";
import { LOCAL_TOOLS } from "./catalog.mjs";
import { retiredCommand, suggestCommand } from "./suggest.mjs";
import { VOICE_LIST, resolveVoice } from "./tools/voices.mjs";
import { VERSION as DEFAULT_VERSION } from "./version.mjs";

const MAX_TAKES = 32;
const BATCH_STEPS = LOCAL_TOOLS.map((tool) => tool.cliName);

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

function mimeForSpeakerFormat(format, outputPath) {
  const ext = typeof outputPath === "string" ? extname(outputPath).toLowerCase() : "";
  const resolved = format ?? (ext === ".srt" ? "srt" : ext === ".vtt" ? "vtt" : ext === ".txt" ? "txt" : "json");
  return mimeForTranscriptFormat(resolved);
}

function mimeForRemoveMusic(result) {
  const ext = typeof result?.path === "string" ? extname(result.path).toLowerCase() : "";
  if (ext === ".mp4" || ext === ".m4v") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".mkv") return "video/x-matroska";
  if (ext === ".webm") return "video/webm";
  return "audio/wav";
}

// A saved file is answered with a short receipt, so an agent never has to read a
// transcript to keep one. Nothing saved, or full: true, returns the whole result.
// `more` holds fields the short receipt leaves out but nobody should miss.
async function toolReply(cliName, rawResult, mimeType, { full = false, size: knownSize, more } = {}) {
  const whole = sanitizeResult(rawResult);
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

// Counts and paths only. The manifest on disk has one entry per file.
function batchReply({ ok, total, succeeded, failed, skipped, manifestPath, outputDir, omitted, warning, firstFailure, outputIndex }, indexes) {
  const structured = sanitizeResult({ tool: "run_batch", ok, total, succeeded, failed, skipped, manifestPath, outputDir, omitted, warning, firstFailure });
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

function formatToolError(err) {
  if (err instanceof ToolError) {
    return err.hint ? `${err.message} Hint: ${err.hint}` : err.message;
  }
  return err instanceof Error ? err.message : String(err);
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
function unknownToolMessage(name) {
  const cliName = suggestCommand(name, { toolsOnly: true });
  const match = LOCAL_TOOLS.find((tool) => tool.cliName === cliName);
  return retiredCommand(name) ?? `This server has no tool named "${name}". ` +
    (match ? `Call ${match.mcpName}.` : `Its tools are ${[...new Set([...LOCAL_TOOLS.map((tool) => tool.mcpName), "run_batch"])].join(", ")}.`);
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

const FULL_RESULT = z
  .boolean()
  .optional()
  .describe("Return every result field instead of the short receipt for the saved file (default false).");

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
  "Use absolute paths for inputs and outputs. Relative paths start in the server's launch folder, which may be a different project from the one open in the client.",
  "For a question about how or where to do a supported job, call the matching tool with {} to get the direct web link and instructions. This works for speak, transcribe, clean_audio, cutout, upscale, edit_video, add_captions, reframe_video, find_moments, identify_speakers and remove_music. Share the link and the next step. The person can choose their file there without sending it to chat. This creates no file.",
  "For a request to process an input here, pass only text or a local path the user has supplied for the job. Models download on first use. The agent receives arguments and results. If speak, transcribe, find_moments, identify_speakers or remove_music times out, repeat the same call to continue it. clean_audio, edit_video, add_captions and reframe_video start over. If a video call times out, run `tooldrawer edit-video <file>`, `tooldrawer add-captions <file>` or `tooldrawer reframe-video <file>` in a terminal, away from the client's time limit. If clean_audio keeps timing out, split a very long recording. If a repeated call says the output file already exists, the earlier call may have finished, so check that file. Respect a requested alternative and explain unsupported tasks.",
  "Speech and audio",
  "- speak makes an English voiceover WAV from text with a preset voice. No voice cloning or impersonation. https://tooldrawer.app/voice",
  "- transcribe turns an English recording into text or timed subtitles. For speaker labels use identify_speakers. No translation. https://tooldrawer.app/transcribe",
  "- clean_audio denoises speech and saves a mono WAV. Set shortenPauses to true to also shorten quiet gaps between phrases. Leave it off to keep the timing. https://tooldrawer.app/clean-audio",
  "- identify_speakers detects who speaks and when (up to 8 speakers) in a local recording and can align an existing JSON, SRT or VTT transcript. https://tooldrawer.app/identify-speakers",
  "- remove_music separates speech from background music locally and saves a clean 44.1 kHz stereo WAV or stream-copied video. https://tooldrawer.app/remove-music",
  "Images",
  "- cutout isolates the main subject of a photo as a transparent or solid-background PNG. https://tooldrawer.app/cutout",
  "- upscale adds detail when enlarging a small image up to 3x. https://tooldrawer.app/upscale",
  "Video",
  "- find_moments searches a local video by plain-English query, reference photo or automatic highlights and returns ranked timestamps or exported clips. https://tooldrawer.app/find-moments",
  "- add_captions burns English captions into a new MP4. Pass the path from reframe_video to caption a vertical copy.",
  "- edit_video cuts filler words and shortens long pauses in a local English video up to 30 minutes and saves a re-encoded H.264/AAC MP4. It needs Google Chrome on a Mac or Windows computer, because Chrome on Linux usually cannot make AAC sound. It downloads about 580 MB once. To choose which words to cut, use https://tooldrawer.app/edit-video in desktop Chrome.",
  "- reframe_video crops a local wide video up to 30 minutes to a vertical 9:16 MP4 (720x1280 or 1080x1920) that follows whoever is speaking. Pass analyzeOnly=true to inspect scenes first, then pass overrides to adjust single scenes or ranges quickly from local cache. It needs Chrome with H.264 encoding and downloads about 23 MB once. Silent video and compatible AAC audio work without an AAC encoder. The choice of speaker can be wrong, so check scenes and watch the result. For a visual preview, use https://tooldrawer.app/reframe-video in desktop Chrome.",
  "Many files",
  "- run_batch runs one or more of these steps over many files or folders in one call and saves the results. Use it instead of repeating single calls. If it times out, retry once. If no new files finish, use tooldrawer batch with the same output folder in a terminal or raise the timeout.",
  "For a saved TXT script use run_batch with steps [\"speak\"] and the path in inputs. A result's path can be the inputPath of another tool. For example, pass the MP4 from edit_video to transcribe for subtitles that match the edit, or to reframe_video for a shorter vertical video.",
  "A saved file returns a short receipt with its path, not its contents. Open the file only if the request needs what is in it, or set full to true for every field.",
  "These tools cannot generate music, convert office documents or write new content.",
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
  const browser = {
    speak: ["voice", "Paste your English script, choose a voice, listen and save the WAV."],
    transcribe: ["transcribe", "Choose a recording or record English speech. Replay it to check the words, then copy the text or save a TXT file."],
    "clean-audio": ["clean-audio", "Choose your speech recording, compare Original and Cleaned, then save the WAV."],
    cutout: ["cutout", "Choose a photo, inspect the subject edges and save the transparent PNG."],
    upscale: ["upscale", "Choose a small image up to 12 MB, 1,024 pixels per side and 600,000 pixels total. Check fine edges at 100% and save the enlarged PNG."],
    "add-captions": ["add-captions", "Choose an English video in desktop Chrome, review the words and save the captioned video."],
    "edit-video": ["edit-video", "Use desktop Chrome. Choose an English video up to 30 minutes, cut words, fillers or pauses in the transcript, play the edit and save the video. The first use downloads about 580 MB."],
    "reframe-video": ["reframe-video", "Use desktop Chrome. Choose a wide video up to 30 minutes, play the vertical preview, change any scene that follows the wrong person and save the video. The first use downloads about 23 MB."],
    "find-moments": ["find-moments", "Choose a local video, search in plain English, by reference photo or for highlights, review ranked moments and save clips."],
    "identify-speakers": ["identify-speakers", "Choose an audio or video recording, review who spoke when, optionally align a transcript and save the speaker timeline."],
    "remove-music": ["remove-music", "Choose an audio or video file, compare Original, Voice and Music stems, then save the clean voice WAV or video."],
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
          return await toolReply("speak", publicTake, "audio/wav", { full: args.full, size: existingBytes.length });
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

        signal?.throwIfAborted();
        return await toolReply("speak", result, "audio/wav", { full: args.full, size: wavBytes.length });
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
        return await toolReply("transcribe", result, mimeForTranscriptFormat(transcriptFormat(args.format, args.outputPath)), { full: args.full });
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
        "Remove the background from a local photo with OR-MBG and save the main subject as a transparent PNG by default. " +
        "For how-to questions or missing input, call with {} for a free browser tool and instructions. No account or file upload needed. " +
        "Use it for product shots, profile pictures or stickers that need a transparent, solid or square background. It masks the original subject without generating a new one. " +
        "Not for erasing objects inside the picture, enlarging small images (use upscale), or other edits. Pass background, trim or square only when a filled, tight or square result is wanted. " +
        "The first call downloads a ~30 MB model once; the image is never uploaded. " +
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
    measured("cutout", async (args, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("cutout", {
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          background: args.background,
          trim: args.trim,
          solidBackground: args.solidBackground,
          square: args.square,
          offline: args.offline,
        }, { signal, onProgress });
        return await toolReply("cutout", result, "image/png", { full: args.full });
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
        return await toolReply("clean-audio", result, "audio/wav", { full: args.full });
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
        "Cut filler words and shorten long pauses in a local English talking-head video and save a re-encoded H.264/AAC MP4. " +
        "For how-to questions or missing input, call with {} for a free browser tool. No account or upload needed. " +
        "Use it for interviews up to 30 minutes. Not for cutting chosen words or captions. For finding moments use find_moments. For removing background music use remove_music. For vertical crop use reframe_video. For captions use add_captions. For audio use clean_audio. " +
        "Needs Google Chrome installed. The first call downloads ~580 MB once; the video is never uploaded. " +
        "Chrome on Linux usually lacks AAC; large frames may shrink and HDR becomes SDR. " +
        "Writes <name>-edited.mp4 or outputPath (only replaces if overwrite is true) and returns path and cut counts. Pass path to transcribe for subtitles.",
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
        "Use desktop Chrome with H.264/AAC for videos up to 30 minutes. The first call downloads about 547 MB unless wordsPath is supplied. " +
        "The video is processed locally and never uploaded. Not for separate subtitles (use transcribe). To shorten pauses use edit_video. For vertical framing use reframe_video. Pass {} for a browser link. Returns the saved path, duration and word count. Full results include the spoken words.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional().describe("Local MP4, MOV or WebM path."),
        outputPath: z.string().trim().min(1).optional().describe("Default path is <name>-captioned.mp4."),
        layoutPath: z.string().trim().min(1).optional().describe("Optional path to full Reframe Video JSON to center captions between stacked speakers."),
        wordsPath: z.string().trim().min(1).optional().describe("Optional path to timed words JSON from the same timeline."),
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

  // reframe_video (wide to vertical in a headless Chrome)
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
        "Use it for interviews and podcasts up to 30 minutes. Pass analyzeOnly=true to inspect scenes, then overrides to re-export from cache. " +
        "Not for trimming. For finding moments use find_moments. For captions use add_captions. To cut fillers or pauses first use edit_video. " +
        "Needs Google Chrome installed. The first call downloads ~23 MB. The video is never uploaded. " +
        "The choice of speaker can be wrong. Watch the result and use full=true to see each scene. " +
        "Writes <name>-vertical.mp4 beside the input unless overwrite=false blocks it or analyzeOnly=true, and returns path, size, counts, bytes and sha256.",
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

  // find_moments (TinyCLIP ViT-40M-32 local visual video search & highlight finder)
  server.registerTool(
    "find_moments",
    {
      title: "Find Video Moments",
      _meta: { "tooldrawer.app/composition": compositionFor("find-moments") },
      description:
        "Find matching moments in a local video using plain-English queries, a reference photo or automatic highlights with TinyCLIP. " +
        "For how-to questions or missing input, call with {} for a free browser tool. " +
        "Use it to locate scenes or highlights and export MP4 clips or JPEG thumbnails via exportClipsDir or thumbnailsDir. " +
        "Pass query, queries or imagePath to search, or omit them for highlights. " +
        "Not for speech transcripts (use transcribe), speaker diarization (use identify_speakers), cutting fillers or pauses (use edit_video), or vertical 9:16 cropping (use reframe_video). " +
        "Requires ffmpeg on PATH; the first call downloads ~61 MB once and runs offline after. The video is never uploaded. " +
        "Writes JSON when outputPath is set (only replaces if overwrite is true) and returns ranked moments, scores and clip paths.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional()
          .describe("Absolute path to a local video file, e.g. demo.mp4 (MP4, MOV, MKV or WebM; requires ffmpeg)."),
        query: z.string().trim().min(1).max(500).optional()
          .describe('Plain-English visual description to search for, e.g. "whiteboard diagram" (up to 500 chars). Omit for highlights.'),
        queries: z.array(z.string().trim().min(1).max(500)).min(1).max(25).optional()
          .describe("List of 1 to 25 plain-English visual queries (up to 500 chars each) to rank against the same indexed video."),
        imagePath: z.string().trim().min(1).optional()
          .describe("Optional absolute path to a local reference photo to match visually across the video."),
        highlights: z.boolean().optional()
          .describe("Discover standout visual and audio highlight moments automatically (default false unless no query or imagePath is passed)."),
        top: z.number().int().min(1).max(25).optional()
          .describe("Maximum number of ranked moments to return, from 1 to 25 (default 5)."),
        fps: z.number().min(0.1).max(2.0).optional()
          .describe("Frame sampling rate in frames per second, from 0.1 to 2.0 (default adapts to video length)."),
        padSec: z.number().min(0).max(60).optional()
          .describe("Padding in seconds added before and after each matched range, from 0 to 60 (default 2; use 10 to 15 for social highlight clips)."),
        minScore: z.number().min(-1).max(1).optional()
          .describe("Minimum similarity floor from -1 to 1 (default 0.16 for text queries, 0.35 for image matches)."),
        startSec: z.number().min(0).optional()
          .describe("Optional search window start time in seconds (default 0)."),
        endSec: z.number().gt(0).optional()
          .describe("Optional search window end time in seconds, greater than startSec."),
        exportClipsDir: z.string().trim().min(1).optional()
          .describe("Optional absolute folder path to export each matched moment as an MP4 clip."),
        thumbnailsDir: z.string().trim().min(1).optional()
          .describe("Optional absolute folder path to save a JPEG thumbnail at each moment's peak frame."),
        outputPath: z.string().trim().min(1).optional()
          .describe("Optional absolute destination JSON path to save moments and chapters. Omit to return JSON only."),
        overwrite: z.boolean().optional()
          .describe("Replace existing output, clip or thumbnail files (default false: refuse). Never replaces the input file."),
        offline: z.boolean().optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        noIndexCache: z.boolean().optional()
          .describe("Skip reading and writing the cached frame-embedding index (default false)."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("find-moments", async ({ full, ...args }, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("find-moments", { ...args, full: Boolean(full) }, { signal, onProgress });
        const reply = await toolReply("find-moments", result, "application/json", { full });
        if (Array.isArray(result?.exportedClips)) {
          for (const clip of result.exportedClips) {
            if (typeof clip?.path !== "string" || !clip.path) continue;
            const absClip = resolve(clip.path);
            const link = {
              type: "resource_link",
              uri: pathToFileURL(absClip).href,
              name: basename(absClip),
              mimeType: "video/mp4",
            };
            if (typeof clip.bytes === "number") link.size = clip.bytes;
            reply.content.push(link);
          }
        }
        return reply;
      }, signal);
    }),
  );

  // identify_speakers (Nemotron-3-Diarization ONNX Q4 local speaker diarization)
  server.registerTool(
    "identify_speakers",
    {
      title: "Identify Speakers",
      _meta: { "tooldrawer.app/composition": compositionFor("identify-speakers") },
      description:
        "Identify who speaks and when (up to 8 speakers) in a local audio or video file with Nemotron-3-Diarization. " +
        "For how-to questions or missing input, call with {} for a free browser tool. " +
        "Use it on interviews or podcasts to separate speaker turns and align a transcript via transcriptPath. " +
        "Pass speakerNames to label voices, or omit outputPath to save <name>-speakers.json beside the input. " +
        "Not for transcribing speech (use transcribe), finding video moments (use find_moments), or separating music (use remove_music). " +
        "WAV works directly; other formats need ffmpeg. The first call downloads ~75 MB once, then runs offline; audio is never uploaded. " +
        "Replaces a file only when overwrite is true and returns path, speakers, speakerCount and turnCount (set full=true for all turns).",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional()
          .describe("Absolute path to a local audio or video file, e.g. interview.wav (WAV natively; MP3, M4A, OGG, WebM, FLAC, MP4 via ffmpeg)."),
        outputPath: z.string().trim().min(1).optional()
          .describe("Optional absolute destination path. Default: <name>-speakers.<format> beside the input. Refuses an existing file unless overwrite is true."),
        format: z.enum(["json", "srt", "vtt", "txt", "text"]).optional()
          .describe("Output format: one of json, srt, vtt or txt (text is accepted as an alias for txt). Default: inferred from outputPath extension, otherwise json."),
        transcriptPath: z.string().trim().min(1).optional()
          .describe("Optional absolute path to a ToolDrawer JSON, SRT or VTT transcript to align with detected speakers."),
        speakerNames: z.array(z.string().trim().min(1)).max(8).optional()
          .describe('Optional custom names for speakers in order of appearance, up to 8 names, e.g. ["Host", "Guest"].'),
        maxSpeakers: z.number().int().min(1).max(8).optional()
          .describe("Maximum number of speakers to keep, integer from 1 to 8 (default 8)."),
        minTurnSec: z.number().min(0.05).max(30).optional()
          .describe("Minimum speaking turn duration in seconds, from 0.05 to 30 (default 0.25)."),
        overwrite: z.boolean().optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        offline: z.boolean().optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        full: z.boolean().optional()
          .describe("Return the full timed turns array in addition to the compact speaker breakdown (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("identify-speakers", async ({ full, ...args }, { signal, onProgress }) => {
      const format = args.format === "text" ? "txt" : args.format;
      const runArgs = format !== undefined ? { ...args, format } : args;
      return await enqueueInference(async () => {
        const result = await jobs.run("identify-speakers", { ...runArgs, full: Boolean(full) }, { signal, onProgress });
        return await toolReply("identify-speakers", result, mimeForSpeakerFormat(format, result?.path ?? args.outputPath), { full });
      }, signal);
    }),
  );

  // remove_music (SCNet ONNX local voice / background music separation)
  server.registerTool(
    "remove_music",
    {
      title: "Remove Background Music",
      _meta: { "tooldrawer.app/composition": compositionFor("remove-music") },
      description:
        "Remove background music from a local audio or video file with SCNet and save a clean stereo voice WAV or stream-copied video. " +
        "For how-to questions or missing input, call with {} for a free browser tool. " +
        "Use it when speech sits over songs or music beds. " +
        "Pass stem to save voice (default), music or both, or set keepVideo=false for audio only. " +
        "Not for room noise or pauses (use clean_audio), cutting video fillers (use edit_video), or speaker labels (use identify_speakers). " +
        "WAV works directly; other formats need ffmpeg. The first call downloads ~39 MB once, then runs offline; files are never uploaded. " +
        "Replaces a file only when overwrite is true and returns path, musicPath, durationSec, musicRemovedDb and voiceRatio.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).optional()
          .describe("Absolute path to a local audio or video file, e.g. vlog.mp4 (WAV natively; MP3, M4A, FLAC, OGG, MP4, MOV, MKV, WebM via ffmpeg)."),
        outputPath: z.string().trim().min(1).optional()
          .describe("Optional absolute destination path (.wav, .mp4, .mov, .mkv or .webm). Default saves beside the input."),
        stem: z.enum(["voice", "music", "both"]).optional()
          .describe('Which separated stem to export: "voice" (default), "music" or "both". Melodic lead instruments without vocals can partially appear in the voice stem.'),
        musicOutputPath: z.string().trim().min(1).optional()
          .describe("Optional absolute .wav path for the separated music stem when stem is both or you also want the music track."),
        keepVideo: z.boolean().optional()
          .describe("For video inputs, copy the video stream with the separated audio (default true unless outputPath ends with .wav)."),
        overwrite: z.boolean().optional()
          .describe("Replace existing output files (default false: refuse). Never replaces the input file."),
        offline: z.boolean().optional()
          .describe("Fail instead of downloading missing model assets (default false)."),
        full: FULL_RESULT,
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("remove-music", async ({ full, ...args }, { signal, onProgress }) => {
      return await enqueueInference(async () => {
        const result = await jobs.run("remove-music", { ...args, full: Boolean(full) }, { signal, onProgress });
        return await toolReply("remove-music", result, mimeForRemoveMusic(result), { full });
      }, signal);
    }),
  );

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
          .array(z.enum(BATCH_STEPS))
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
