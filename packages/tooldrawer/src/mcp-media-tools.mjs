// MCP schemas, descriptions, MIME helpers and handlers for the media tools
// (find_moments, identify_speakers, remove_music). The `server.registerTool`
// calls stay in ./mcp-server.mjs so scripts/parity/inventory.mjs sees every
// registered local tool name directly.
import { z } from "zod";
import { basename, extname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compositionFor, formatList, recordingFormats, FIND_MOMENTS_VIDEO, MAX_SPEAKERS } from "./core/composition.mjs";

function mimeForSpeakerFormat(format, outputPath, mimeForTranscriptFormat) {
  const ext = typeof outputPath === "string" ? extname(outputPath).toLowerCase() : "";
  const resolved = format ?? (ext === ".srt" ? "srt" : ext === ".vtt" ? "vtt" : ext === ".txt" ? "txt" : "json");
  return mimeForTranscriptFormat(resolved);
}

function pushLocalFileLink(content, filePath, mimeType, size) {
  if (typeof filePath !== "string" || !filePath) return;
  const abs = resolve(filePath);
  const link = {
    type: "resource_link",
    uri: pathToFileURL(abs).href,
    name: basename(abs),
    mimeType,
  };
  if (typeof size === "number") link.size = size;
  content.push(link);
}

function mimeForRemoveMusic(result) {
  const ext = typeof result?.path === "string" ? extname(result.path).toLowerCase() : "";
  if (ext === ".mp4" || ext === ".m4v") return "video/mp4";
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".mkv") return "video/x-matroska";
  if (ext === ".webm") return "video/webm";
  return "audio/wav";
}

export function createMediaTools({
  FULL_RESULT,
  WRITE_LOCAL_ANNOTATIONS,
  jobs,
  measured,
  enqueueInference,
  toolReply,
  mimeForTranscriptFormat,
}) {
  return {
    find_moments: {
      config: {
        title: "Find Video Moments",
        _meta: { "tooldrawer.app/composition": compositionFor("find-moments") },
        description:
          "Find matching moments in a local video using plain-English queries, a reference photo or automatic highlights with TinyCLIP. " +
          "Pass {} for a free browser tool. " +
          "Use it to locate scenes or highlights and export MP4 clips or JPEG thumbnails via exportClipsDir or thumbnailsDir. " +
          "Pass query, queries or imagePath to search, or omit them for highlights. Automatic highlights ignore minScore. " +
          "Not for speech transcripts (use transcribe), speaker diarization (use identify_speakers), cutting fillers or pauses (use edit_video), vertical 9:16 cropping (use reframe_video), or trimming to a set duration. " +
          "Requires FFmpeg and an ~89 MB model download. Video is never uploaded. " +
          "Returns ranked moments, scores and any clip paths. Pass outputPath to save JSON with chapters (only replaces if overwrite is true) and full=true for per-query lists.",
        inputSchema: z.strictObject({
          inputPath: z.string().trim().min(1).optional()
            .describe(`Absolute path to a local video file, e.g. demo.mp4 (${formatList(FIND_MOMENTS_VIDEO)}; requires ffmpeg).`),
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
      handler: measured("find-moments", async ({ full, ...args }, { signal, onProgress }) => {
        return await enqueueInference(async () => {
          const result = await jobs.run("find-moments", { ...args, full: Boolean(full) }, { signal, onProgress });
          const reply = await toolReply("find-moments", result, "application/json", { full });
          if (Array.isArray(result?.exportedClips)) {
            for (const clip of result.exportedClips) {
              pushLocalFileLink(reply.content, clip?.path, "video/mp4", clip?.bytes);
            }
          }
          if (Array.isArray(result?.thumbnails)) {
            for (const thumb of result.thumbnails) {
              pushLocalFileLink(reply.content, thumb?.path, "image/jpeg", thumb?.bytes);
            }
          }
          return reply;
        }, signal);
      }),
    },

    identify_speakers: {
      config: {
        title: "Identify Speakers",
        _meta: { "tooldrawer.app/composition": compositionFor("identify-speakers") },
        description:
          `Identify who speaks and when (up to ${MAX_SPEAKERS} speakers) in a local audio or video file with Nemotron-3-Diarization. ` +
          "Pass {} for a free browser tool. " +
          "Use it on interviews or podcasts to separate speaker turns and align a transcript via transcriptPath. " +
          "Pass speakerNames to label voices. Without outputPath the tool saves <name>-speakers.<format> beside the input as JSON (default), SRT, VTT or TXT. " +
          "Not for transcribing speech (use transcribe), finding video moments (use find_moments), or separating music (use remove_music). " +
          "Use FFmpeg for non-WAV formats. The first run downloads ~83 MB. Audio is never uploaded. " +
          "Replaces a file only when overwrite is true and returns path, speakers, speakerCount and turnCount (set full=true for all turns).",
        inputSchema: z.strictObject({
          inputPath: z.string().trim().min(1).optional()
            .describe(`Absolute path to a local audio or video file, e.g. interview.wav (${recordingFormats()}).`),
          outputPath: z.string().trim().min(1).optional()
            .describe("Optional absolute destination path. Default: <name>-speakers.<format> beside the input. Refuses an existing file unless overwrite is true."),
          format: z.enum(["json", "srt", "vtt", "txt", "text"]).optional()
            .describe("Output format: one of json, srt, vtt or txt (text is accepted as an alias for txt). Default: inferred from outputPath extension, otherwise json."),
          transcriptPath: z.string().trim().min(1).optional()
            .describe("Optional absolute path to a ToolDrawer JSON, SRT or VTT transcript to align with detected speakers."),
          speakerNames: z.array(z.string().trim().min(1)).max(MAX_SPEAKERS).optional()
            .describe(`Optional custom names for speakers in order of appearance, up to ${MAX_SPEAKERS} names, e.g. ["Host", "Guest"].`),
          maxSpeakers: z.number().int().min(1).max(MAX_SPEAKERS).optional()
            .describe(`Maximum number of speakers to keep, integer from 1 to ${MAX_SPEAKERS} (default ${MAX_SPEAKERS}).`),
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
      handler: measured("identify-speakers", async ({ full, ...args }, { signal, onProgress }) => {
        return await enqueueInference(async () => {
          const result = await jobs.run("identify-speakers", { ...args, full: Boolean(full) }, { signal, onProgress });
          const fmt = args.format === "text" ? "txt" : args.format;
          return await toolReply(
            "identify-speakers",
            result,
            mimeForSpeakerFormat(fmt, result?.path ?? args.outputPath, mimeForTranscriptFormat),
            { full },
          );
        }, signal);
      }),
    },

    remove_music: {
      config: {
        title: "Remove Background Music",
        _meta: { "tooldrawer.app/composition": compositionFor("remove-music") },
        description:
          "Remove background music from a local audio or video file with SCNet and save a clean stereo voice WAV or stream-copied video. " +
          "Pass {} for a free browser tool. " +
          "Use it when speech sits over songs or music beds. " +
          "Pass stem to save voice (default), music or both. Video outputs support MP4, M4V, MOV, MKV and WebM. For audio only use a .wav path or keepVideo=false. " +
          "Not for composing or generating music, room noise or pauses (use clean_audio), cutting video fillers (use edit_video), or speaker labels (use identify_speakers). " +
          "Use FFmpeg for non-WAV formats. The model downloads ~43 MB once. Files are never uploaded. " +
          "Replaces a file only when overwrite is true. Returns path, durationSec, musicRemovedDb and voiceRatio. Returns musicPath only for a separate music WAV.",
        inputSchema: z.strictObject({
          inputPath: z.string().trim().min(1).optional()
            .describe(`Absolute path to a local audio or video file, e.g. vlog.mp4 (${recordingFormats()}).`),
          outputPath: z.string().trim().min(1).optional()
            .describe("Optional absolute destination path (.wav, .mp4, .m4v, .mov, .mkv or .webm). Default saves beside the input."),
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
      handler: measured("remove-music", async ({ full, ...args }, { signal, onProgress }) => {
        return await enqueueInference(async () => {
          const result = await jobs.run("remove-music", { ...args, full: Boolean(full) }, { signal, onProgress });
          const reply = await toolReply("remove-music", result, mimeForRemoveMusic(result), { full });
          if (typeof result?.musicPath === "string" && result.musicPath && result.musicPath !== result.path) {
            pushLocalFileLink(reply.content, result.musicPath, "audio/wav", result.musicBytes);
          }
          return reply;
        }, signal);
      }),
    },
  };
}
