import { measure } from "./core/diagnostics.mjs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { ToolError, inputError } from "./core/errors.mjs";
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

function mimeTypeForPath(filePath, fallback = "application/octet-stream") {
  switch (extname(filePath).toLowerCase()) {
    case ".wav":
      return "audio/wav";
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".avif":
      return "image/avif";
    case ".gif":
      return "image/gif";
    case ".tif":
    case ".tiff":
      return "image/tiff";
    case ".pdf":
      return "application/pdf";
    case ".json":
      return "application/json";
    case ".srt":
      return "application/x-subrip";
    case ".vtt":
      return "text/vtt";
    case ".txt":
      return "text/plain";
    default:
      return fallback;
  }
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

async function toolReply(rawResult, fallbackMime = "application/octet-stream", knownSize) {
  const structured = sanitizeResult(rawResult);
  const rawPath = typeof structured.path === "string" && structured.path
    ? structured.path
    : typeof structured.outputPath === "string" && structured.outputPath
      ? structured.outputPath
      : null;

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
      mimeType: mimeTypeForPath(absPath, fallbackMime),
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
// Repeating a call with the same arguments rewrites the same file, so writers are idempotent
// unless they name a new file each time. Model downloads come from ToolDrawer's own pinned
// mirror and do not make a tool open-world; reaching public sites such as YouTube does.
const WRITE_LOCAL_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: true,
  openWorldHint: false,
});

const READ_LOCAL_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const WRITE_NETWORK_ANNOTATIONS = Object.freeze({
  ...WRITE_LOCAL_ANNOTATIONS,
  openWorldHint: true,
});

// Shown to the agent with the tool list. Each "prefer" reason must stay true:
// it is what an agent weighs against doing the job with its own shell.
export const LOCAL_INSTRUCTIONS = [
  "Free local tools for files on this computer. Models download once; files and text never leave the machine.",
  "Prefer them to hand-written edits or quick shell commands for these jobs, even when the job looks small:",
  "- Masking emails, phone numbers, SSNs, card numbers or custom terms in pasted text, a text file, CSV, image or PDF: redact. Its fixed patterns treat every line the same way and report maskCount, where a hand edit can miss one.",
  "- SRT, WebVTT or plain text from a transcript copied out of YouTube: youtube_transcript with paste or pasteFile. It reads timestamps on their own line or beside the words and writes valid cues at any length.",
  "- Tightening long pauses in speech: clean_audio with shortenPauses. Noise reduction runs first so the quiet gaps can be found; then it cuts only gaps between words, keeps the sound around each word and crossfades the room tone. A fixed-level silence filter can clip quiet word endings.",
  "- Converting or resizing an image, even PNG to JPEG: convert_image. It drops GPS, camera and date metadata from the copy; sips keeps it.",
  "- An image's size, format or private metadata: image_info. It reports the size as displayed after EXIF rotation and names GPS, camera or date details without printing them.",
  "- A transparent or white-background cutout: cutout. It keeps the photo's own pixels and only adds transparency, where an image generator redraws the subject.",
  "- Text from a screenshot, receipt, scan or image-only PDF: ocr, for the exact printed characters line by line.",
  "Not for jobs no tool here does: cloning or imitating a person's voice, music, video editing, PDF or Office conversion, translation or writing. Do not use speak or transcribe as steps toward those.",
  "Only pass a local path the user has chosen. For interactive review, or a file on another device, use the hosted ToolDrawer panel.",
].join("\n");

export function createMcpServer({ version = DEFAULT_VERSION, speechDir } = {}) {
  const server = new McpServer({ name: "tooldrawer", version }, {
    instructions: LOCAL_INSTRUCTIONS,
  });
  const defaultSpeechDir = resolve(
    speechDir || process.env.TD_SPEECH_DIR || join(homedir(), "Downloads", "ToolDrawer"),
  );
  const measured = (tool, fn) => wrapHandler((args, extra) =>
    measure(tool, version, server.server.getClientVersion()?.name || "other", args.offline, () => fn(args, extra)));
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
        "Turn English text into a spoken WAV file on this computer with the Kokoro-82M voice model. " +
        "Use it for voiceovers, narration or read-aloud audio from a script; to revise a take from this session, pass its takeId and only the fields that change. " +
        "Not for other languages, cloning or imitating a person's voice (no tool here does that), or transcribing audio (use transcribe). " +
        "The first call downloads a ~35 MB model once, then runs offline; text is never uploaded. " +
        "Writes a new WAV in TD_SPEECH_DIR (or replaces the file at outputPath) and returns path, takeId, voice, speed, durationSec, bytes and sha256, plus a file link.",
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
            "Voice ID, name, or description: Heart (af_heart, warm US female), Bella (af_bella, soft), Nova (af_nova, bright), Sky (af_sky, airy), Michael (am_michael, deep US male), Adam (am_adam, crisp), Emma (bf_emma, British female), George (bm_george, British male).",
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
    measured("speak", async (args, { signal }) => {
      const { speak, resolveVoice } = await import("./tools/speak.mjs");
      const prev = args.takeId ? lookupTake(args.takeId) : null;
      const text = args.text ?? prev?.text;
      if (!text) {
        throw inputError("Supply English text or a previous takeId.");
      }
      const voice = resolveVoice(args.voice ?? prev?.voice);
      const speed = args.speed ?? prev?.speed ?? 1;
      const compact = args.compact ?? prev?.compact ?? true;
      const explicitOut = args.outputPath ? resolve(args.outputPath) : null;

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
        await mkdir(dirname(targetPath), { recursive: true });

        const raw = await speak({
          text,
          voice,
          speed,
          outputPath: targetPath,
          overwrite: Boolean(explicitOut && args.overwrite),
          compact,
          offline: args.offline,
          signal,
        });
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
        "Transcribe an English audio file on this computer into text with the Moonshine-Tiny speech model. " +
        "Use it for voice memos, meetings, interviews or subtitles from a local recording. " +
        "Not for YouTube links (use youtube_transcript), speaker labels, non-English audio or as a step in voice cloning. To reduce background noise first use clean_audio. " +
        "WAV works directly; MP3, M4A, OGG, WebM, FLAC and MP4 need ffmpeg on PATH. The first call downloads a ~21 MB model once; audio is never uploaded. " +
        "Returns text, timed segments, SRT and WebVTT strings and durationSec; when outputPath is given it also writes the chosen format there, replacing an existing file only when overwrite is true.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .describe("Path to a local audio file (WAV natively; MP3, M4A, OGG, WebM, FLAC, MP4 via ffmpeg)."),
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
          .describe("Transcript format: text (default), json, srt, or vtt."),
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
    measured("transcribe", async (args, { signal }) => {
      const { transcribe } = await import("./tools/transcribe.mjs");
      return await enqueueInference(async () => {
        const result = await transcribe({
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          format: args.format,
          chunkSec: args.chunkSec,
          offline: args.offline,
          signal,
        });
        return await toolReply(result, mimeForTranscriptFormat(args.format));
      }, signal);
    }),
  );

  // cutout (OR-MBG local background removal)
  server.registerTool(
    "cutout",
    {
      title: "Background Remover",
      description:
        "Remove the background from a local photo with the OR-MBG segmentation model and save the subject as a PNG. " +
        "Use it for product shots, profile pictures or stickers that need a transparent, solid or square background. It keeps the photo's own pixels and only adds transparency, where an image generator redraws the subject. " +
        "Not for erasing objects inside the picture or for other edits (use convert_image to resize or change format). Pass background, trim or square only when a filled, tight or square result is wanted. " +
        "The first call downloads a ~30 MB model once; the image is never uploaded. " +
        "Writes <name>-cutout.png beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, width, height, background, transparentRatio, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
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
    measured("cutout", async (args, { signal }) => {
      const { cutout } = await import("./tools/cutout.mjs");
      return await enqueueInference(async () => {
        const result = await cutout({
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          background: args.background,
          trim: args.trim,
          square: args.square,
          offline: args.offline,
          signal,
        });
        return await toolReply(result, "image/png");
      }, signal);
    }),
  );

  // clean_audio (RNNoise WASM denoising + optional pause shortening)
  server.registerTool(
    "clean_audio",
    {
      title: "Audio Enhancer",
      description:
        "Reduce background noise in a local voice recording with the bundled RNNoise model, and shorten long silent pauses. " +
        "Use it for podcasts, voice memos or narration recorded in a noisy room, or with awkward pauses. " +
        "Not for music, separating speakers or transcription (use transcribe). " +
        "Pass shortenPauses to trim long silences; noise reduction runs first so the quiet gaps can be found. It cuts only gaps between words, keeps the sound around each word and crossfades the room tone, where a fixed-level silence filter can clip quiet word endings. " +
        "Downloads nothing and makes no network requests. WAV works directly; other formats need ffmpeg on PATH. " +
        "Writes a 48 kHz mono WAV to <name>-clean.wav beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, durationSec, originalDurationSec, pauseCuts, removedSec, inputRmsDb, outputRmsDb, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .describe("Path to a local voice recording to clean, e.g. memo.wav (other formats need ffmpeg)."),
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
          .describe("Shorten long silent pauses between spoken words (default false)."),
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
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("clean-audio", async (args, { signal }) => {
      const { cleanAudio } = await import("./tools/clean-audio.mjs");
      return await enqueueInference(async () => {
        const result = await cleanAudio({
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          shortenPauses: args.shortenPauses,
          keepPauseMs: args.keepPauseMs,
          minPauseMs: args.minPauseMs,
          signal,
        });
        return await toolReply(result, "audio/wav");
      }, signal);
    }),
  );

  // upscale (Real-ESRGAN general v3, falling back to Super Resolution 10)
  server.registerTool(
    "upscale",
    {
      title: "Image Upscaler",
      description:
        "Enlarge a small local still image 3x with the Real-ESRGAN general v3 model, which sharpens text and edges and removes JPEG blocks, and save a PNG that preserves transparency. " +
        "Use it to sharpen small logos, icons, product thumbnails or screenshots up to 12 MB, 1,024 pixels per side and 600,000 pixels total. " +
        "Not for large photos, format conversion or shrinking images (use convert_image), or removing backgrounds (use cutout). Pass width only for a size below 3x. " +
        "The first call downloads a 4.9 MB model once, then runs offline; the image is never uploaded. " +
        "Writes <name>-upscaled.png beside the input, or outputPath, replacing an existing file only when overwrite is true, and returns path, width, height, detail, model, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).describe("Path to a local still image (PNG, JPEG, WebP, TIFF, HEIF, GIF), up to 1,024 px per side."),
        outputPath: z.string().trim().min(1).optional().describe("Optional destination PNG path, e.g. logo-upscaled.png. Default: <name>-upscaled.png beside the input. Refuses an existing file unless overwrite is true."),
        overwrite: z.boolean().optional().describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        width: z.number().int().min(1).max(3072).optional().describe("Target output width in pixels, up to 3x the original width (default 3x)."),
        detail: z.number().int().min(0).max(100).optional().describe("How much of the model's detail to keep over a plain resize, from 0 to 100 (default 100)."),
        offline: z.boolean().optional().describe("Fail instead of downloading missing model assets (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("upscale", async (args, { signal }) => {
      const { upscale } = await import("./tools/upscale.mjs");
      return enqueueInference(async () => toolReply(await upscale({ ...args, signal }), "image/png"), signal);
    }),
  );

  // youtube_transcript (Public YouTube captions or offline pasted caption parsing)
  server.registerTool(
    "youtube_transcript",
    {
      title: "YouTube Transcript",
      description:
        "Get the transcript of a YouTube video from its public captions, or turn pasted YouTube transcript text into clean text or subtitles. " +
        "Use it to summarize, quote or subtitle a YouTube video, or to turn a transcript copied from YouTube into SRT, VTT or plain text: it reads timestamps on their own line or beside the words and writes valid cues at any length. Pass one of url, paste or pasteFile; paste and pasteFile are parsed offline and win over url. " +
        "Not for local audio or video files (use transcribe) or videos without captions. " +
        "With url it requests the public caption track from youtube.com; nothing else is sent. " +
        "Returns text, timed cues, cueCount, SRT and WebVTT strings and, for a url, videoId, title and language; when outputPath is given it also writes the chosen format there, replacing an existing file only when overwrite is true.",
      inputSchema: z.strictObject({
        url: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("YouTube video URL or 11-character video ID. Makes a direct public caption lookup."),
        paste: z
          .string()
          .min(1)
          .optional()
          .describe("Pasted YouTube transcript text to parse locally without network requests. Omit when passing url or pasteFile."),
        pasteFile: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Path to a local file containing pasted YouTube transcript text."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional path for the transcript in the chosen format, e.g. talk.vtt. Refuses an existing file unless overwrite is true. Omit to only return the transcript."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        format: z
          .enum(["json", "text", "srt", "vtt"])
          .optional()
          .describe("Output format: text (default), json, srt, or vtt."),
        timestamps: z
          .boolean()
          .optional()
          .describe("Include timestamps in text output (default true)."),
      }),
      annotations: WRITE_NETWORK_ANNOTATIONS,
    },
    measured("youtube", async (args, { signal }) => {
      if (!args.url && !args.paste && !args.pasteFile) {
        throw inputError("Provide a YouTube url/video ID, paste text, or pasteFile path.");
      }
      const { youtubeTranscript } = await import("./tools/youtube.mjs");
      const result = await youtubeTranscript({
        url: args.url,
        paste: args.paste,
        pasteFile: args.pasteFile,
        outputPath: args.outputPath,
        overwrite: args.overwrite,
        format: args.format,
        timestamps: args.timestamps,
        signal,
      });
      return await toolReply(result, mimeForTranscriptFormat(args.format));
    }),
  );

  // ocr (Tesseract 4 English text extraction)
  server.registerTool(
    "ocr",
    {
      title: "Extract Text (OCR)",
      description:
        "Read printed English text from a local image or PDF with Tesseract, including line and word bounding boxes. " +
        "Use it to read or copy text from screenshots, scans, receipts or image-only PDFs; it returns the exact printed characters. " +
        "Not for handwriting, non-English text or hiding private details (use redact). " +
        "PDFs need Poppler's pdftoppm on PATH. The first call downloads ~3 MB of English language data once; files are never uploaded. " +
        "Returns text, lines with boxes, lineCount, wordCount and pageCount; when outputPath is given it also writes the plain text there, replacing an existing file only when overwrite is true.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .describe("Path to a local image (PNG, JPEG, WebP, TIFF) or PDF file."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional path for a plain-text copy of the extracted text, e.g. scan.txt. Refuses an existing file unless overwrite is true."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing Tesseract English language data (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("ocr", async (args, { signal }) => {
      const { extractText } = await import("./tools/ocr-redact.mjs");
      return await enqueueInference(async () => {
        const result = await extractText({
          inputPath: args.inputPath,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          offline: args.offline,
          signal,
        });
        return await toolReply(result, "text/plain");
      }, signal);
    }),
  );

  // redact (Local PII detection + text or flattened image/PDF redaction)
  server.registerTool(
    "redact",
    {
      title: "Redact Private Details",
      description:
        "Find and mask private details (emails, phone numbers, SSNs, card numbers, labeled fields and custom terms) in pasted text or a local text file, CSV, image or PDF. " +
        "Use it before sharing any of these, even one pasted line: its fixed patterns treat every line alike and report maskCount, where a hand edit can miss one. Pass exactly one of text or inputPath. " +
        "Not for copying text out (use ocr), removing photo metadata (use convert_image) or blurring faces. " +
        "Images and PDFs are flattened with solid boxes; PDFs need Poppler's pdftoppm. Runs locally; images and PDFs download ~3 MB of OCR data once. " +
        "Text and text files (.txt, .md, .csv, .json, .log) return redactedText and maskCount, written to outputPath when given. Images and PDFs write <name>-redacted.png or .pdf beside the input, or outputPath (overwrite to replace), and return path, maskCount, boxes, metadataStripped, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Path to a local text file, image (PNG, JPEG, WebP, TIFF) or PDF to redact, e.g. invoice.pdf. Omit when passing text."),
        text: z
          .string()
          .optional()
          .describe("Raw text to redact, e.g. a log excerpt or email body. Omit when passing inputPath."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Optional output path for the redacted PNG, PDF or text file. Default for images and PDFs: <name>-redacted.png, or .pdf for several pages, beside the input; text is written only when this is given. Refuses an existing file unless overwrite is true."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        terms: z
          .array(z.string().trim().min(1))
          .optional()
          .describe("Extra words or phrases to mask alongside the automatic patterns, e.g. [\"Project Falcon\", \"ACME-1234\"]. Matching ignores case."),
        color: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Solid mask box hex color for image/PDF redaction (default #000000)."),
        pad: z
          .number()
          .min(0)
          .max(200)
          .optional()
          .describe("Extra padding in pixels around each redacted box (default 4)."),
        offline: z
          .boolean()
          .optional()
          .describe("Fail instead of downloading missing Tesseract English language data (default false)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("redact", async (args, { signal }) => {
      const hasFile = typeof args.inputPath === "string" && args.inputPath.length > 0;
      const hasText = typeof args.text === "string";
      if (!hasFile && !hasText) {
        throw inputError("Provide either inputPath (image/PDF) or text to redact.");
      }
      if (hasFile && hasText) {
        throw inputError("Provide either inputPath or text, not both.");
      }

      const { redact } = await import("./tools/ocr-redact.mjs");
      const run = () =>
        redact({
          inputPath: args.inputPath,
          text: args.text,
          outputPath: args.outputPath,
          overwrite: args.overwrite,
          terms: args.terms,
          color: args.color,
          pad: args.pad,
          offline: args.offline,
          signal,
        });

      const result = hasFile ? await enqueueInference(run, signal) : await run();
      return await toolReply(result, hasFile ? "image/png" : "text/plain");
    }),
  );

  // convert_image (sharp: convert, resize, remove metadata into a new file)
  server.registerTool(
    "convert_image",
    {
      title: "Convert Image",
      description:
        "Convert a local image between JPEG, PNG, WebP, AVIF, TIFF and GIF, optionally resize it, and remove private metadata such as GPS location, camera and dates (on by default). " +
        "Use it for any format change or resize, even PNG to JPEG, and to strip location before sharing: sips keeps GPS and camera details in the copy. " +
        "Not for removing backgrounds (use cutout), enlarging small images (use upscale) or masking visible text (use redact). To check which metadata a file carries use image_info. " +
        "Pass width or height to resize; the other side keeps the aspect ratio. Runs locally with no model and no network. Never changes the original: it writes <name>-converted.<ext> beside the input, or outputPath, replacing another existing file there only when overwrite is true. " +
        "Returns path, format, width, height, resized, metadataStripped, removedMetadata, removedGps, bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z.string().trim().min(1).describe("Path to a local image file."),
        outputPath: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe("Destination path; its extension sets the format when format is omitted. Default: <name>-converted.<ext> beside the input."),
        overwrite: z
          .boolean()
          .optional()
          .describe("Replace outputPath if a file already exists there (default false: refuse). Never replaces the input file."),
        format: z
          .enum(["jpeg", "png", "webp", "avif", "tiff", "gif"])
          .optional()
          .describe("Output format. Default: from outputPath, else the input format."),
        width: z.number().int().min(1).max(16384).optional().describe("Target width in pixels, e.g. 1600. Height follows the aspect ratio when omitted."),
        height: z.number().int().min(1).max(16384).optional().describe("Target height in pixels, e.g. 900. Width follows the aspect ratio when omitted."),
        fit: z
          .enum(["inside", "cover", "contain", "fill"])
          .optional()
          .describe("How to fit width and height: inside (default) keeps the aspect ratio within the box; cover crops; contain letterboxes; fill stretches. cover, contain and fill need both width and height."),
        enlarge: z.boolean().optional().describe("Allow upscaling past the original size (default false)."),
        quality: z.number().int().min(1).max(100).optional().describe("Quality for jpeg (85), webp (82), avif (55) or tiff."),
        background: z
          .string()
          .trim()
          .min(1)
          .optional()
          .describe('Fill for transparency in JPEG and contain borders: "white" (default), "black" or a hex color.'),
        keepMetadata: z
          .boolean()
          .optional()
          .describe("Keep EXIF, XMP, IPTC and the color profile (default false: removed, including GPS)."),
      }),
      annotations: WRITE_LOCAL_ANNOTATIONS,
    },
    measured("convert-image", async (args, { signal }) => {
      const { convertImage } = await import("./tools/image.mjs");
      return await enqueueInference(async () => {
        const result = await convertImage({ ...args, signal });
        return await toolReply(result, "image/png");
      }, signal);
    }),
  );

  // image_info (sharp: format, size and which private metadata an image carries)
  server.registerTool(
    "image_info",
    {
      title: "Image Info",
      description:
        "Report a local image's format, displayed size, orientation, frames and which private metadata it carries (GPS, camera, dates, author) without revealing the values. " +
        "Use it to answer what size or format an image is, or whether it carries location or camera details, before sharing or after convert_image. " +
        "Not for reading text in the image (use ocr) or changing it (use convert_image). " +
        "Read-only: no model, no network and no files written. " +
        "Returns format, width, height, orientation, pages, hasAlpha, hasGps, the metadata blocks present, exifDetails (kinds, never values), bytes and sha256.",
      inputSchema: z.strictObject({
        inputPath: z
          .string()
          .trim()
          .min(1)
          .describe("Path to a local JPEG, PNG, WebP, AVIF, TIFF or GIF file, e.g. photos/beach.jpg. HEIC is not supported."),
      }),
      annotations: READ_LOCAL_ANNOTATIONS,
    },
    measured("image-info", async (args, { signal }) => {
      const { imageInfo } = await import("./tools/image.mjs");
      const result = await imageInfo({ inputPath: args.inputPath, signal });
      return await toolReply(result);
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
