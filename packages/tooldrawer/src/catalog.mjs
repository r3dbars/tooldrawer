// Static catalog of ToolDrawer's local tools (9 CLI commands / MCP tools).
// Kept dependency-free so `tooldrawer list` and `tooldrawer schema` start instantly.

export const LOCAL_TOOLS = Object.freeze([
  Object.freeze({
    id: "speak",
    cliName: "speak",
    mcpName: "speak",
    title: "Text to Speech",
    model: "Kokoro-82M (quantized ONNX)",
    approxSize: "~35 MB compact (~92 MB quantized) + 0.5 MB/voice",
    summary: "Synthesize natural English speech locally into a 24 kHz mono WAV file using 8 Kokoro voices.",
    input: "English text (argument, --text-file, or stdin), optional voice name/description, speed (0.75–1.5).",
    output: "24 kHz mono PCM WAV file and metadata (path, voice, speed, durationSec, sha256, bytes).",
    exampleCli: 'tooldrawer speak "Hello from ToolDrawer" -v "warm female" -o hello.wav --json',
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          text: {
            type: "string",
            minLength: 1,
            maxLength: 30000,
            description: "English script to synthesize. Required unless revising a previous takeId (MCP) or using --text-file / stdin (CLI).",
          },
          takeId: {
            type: "string",
            format: "uuid",
            description: "MCP only: previous takeId from this session to revise without resending unchanged fields.",
          },
          voice: {
            type: "string",
            default: "af_heart",
            description:
              "Voice ID, name, or natural description. Supported voices: af_heart (Heart, warm US female), af_bella (Bella, soft US female), af_nova (Nova, bright US female), af_sky (Sky, airy US female), am_michael (Michael, deep US male), am_adam (Adam, crisp US male), bf_emma (Emma, British female), bm_george (George, British male).",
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
            description: "Destination WAV file path.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          compact: {
            type: "boolean",
            default: true,
            description: "Use the compact ~35 MB Kokoro quantized asset (set false for full ~92 MB quantized weights).",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing model files from cache mirrors.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "speak" },
          takeId: { type: "string", format: "uuid", description: "Session take ID (MCP)." },
          path: { type: "string", description: "Absolute path to the generated WAV file." },
          voice: { type: "string", description: "Resolved Kokoro voice ID." },
          speed: { type: "number", description: "Applied speaking rate." },
          durationSec: { type: "number", description: "Audio duration in seconds." },
          sampleRate: { type: "integer", default: 24000 },
          bytes: { type: "integer", description: "WAV size in bytes." },
          sha256: { type: "string", description: "SHA-256 hex digest of the WAV file." },
        },
        required: ["path", "voice", "speed", "durationSec", "sha256"],
      },
    }),
  }),
  Object.freeze({
    id: "transcribe",
    cliName: "transcribe",
    mcpName: "transcribe",
    title: "Speech to Text",
    model: "Moonshine-Tiny (quantized ONNX)",
    approxSize: "~21 MB gzip (~32 MB decoded)",
    summary: "Transcribe English audio locally into plain text, JSON segments, SRT, or WebVTT subtitles.",
    input: "Local audio file (WAV natively; MP3, M4A, OGG, WebM, FLAC, MP4 via ffmpeg).",
    output: "Transcript text, timed segments, formatted subtitles, and optional saved file.",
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
            description: "Path to a local audio file.",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Optional file path to write the transcript.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          format: {
            type: "string",
            enum: ["json", "text", "srt", "vtt"],
            default: "text",
            description: "Transcript output format.",
          },
          chunkSec: {
            type: "number",
            minimum: 5,
            maximum: 30,
            default: 25,
            description: "Chunk window in seconds for long audio files (clamped to 5–30s).",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing model files.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "transcribe" },
          inputPath: { type: "string" },
          outputPath: { type: ["string", "null"], description: "Saved transcript file path when outputPath is provided." },
          model: { type: "string" },
          text: { type: "string", description: "Full plain-text transcript." },
          srt: { type: "string", description: "SRT subtitle output." },
          vtt: { type: "string", description: "WebVTT subtitle output." },
          durationSec: { type: "number" },
          bytes: { type: ["integer", "null"] },
          sha256: { type: ["string", "null"] },
          segments: {
            type: "array",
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
        required: ["text"],
      },
    }),
  }),
  Object.freeze({
    id: "cutout",
    cliName: "cutout",
    mcpName: "cutout",
    title: "Background Remover",
    model: "OR-MBG (quantized ONNX)",
    approxSize: "~30 MB gzip (~44 MB decoded)",
    summary: "Remove photo backgrounds locally and export a transparent, solid-fill, trimmed, or square PNG.",
    input: "Local image file (PNG, JPEG, WebP, TIFF, AVIF) plus optional background fill, --trim, and --square.",
    output: "Cutout PNG file and image metadata (path, width, height, background, bytes, sha256).",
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
            description: "Path to a local image file.",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination PNG file path.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          background: {
            type: "string",
            default: "transparent",
            description: 'Background fill: "transparent", "white", "dark", or a hex color such as "#ffffff".',
          },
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
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "cutout" },
          inputPath: { type: "string" },
          path: { type: "string", description: "Absolute path to the exported PNG file." },
          width: { type: "integer" },
          height: { type: "integer" },
          background: { type: "string" },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
        required: ["path", "width", "height", "bytes", "sha256"],
      },
    }),
  }),
  Object.freeze({
    id: "clean-audio",
    cliName: "clean-audio",
    mcpName: "clean_audio",
    title: "Clean Audio",
    model: "RNNoise (WASM, bundled)",
    approxSize: "0 MB download (bundled)",
    summary: "Denoise voice recordings locally with RNNoise and optionally shorten long silent pauses.",
    input: "Local audio file (WAV natively; other formats via ffmpeg) plus optional pause shortening controls.",
    output: "Cleaned 48 kHz mono PCM WAV file and before/after level & pause-cut statistics.",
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
            description: "Path to a local audio file to denoise.",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination WAV file path.",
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
            description: "Pause length in milliseconds to retain when shortening pauses.",
          },
          minPauseMs: {
            type: "number",
            minimum: 50,
            maximum: 30000,
            default: 900,
            description: "Minimum quiet interval in milliseconds eligible for shortening.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "clean-audio" },
          inputPath: { type: "string" },
          path: { type: "string", description: "Absolute path to the cleaned WAV file." },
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
        required: ["path", "durationSec", "bytes", "sha256"],
      },
    }),
  }),
  Object.freeze({
    id: "ocr",
    cliName: "ocr",
    mcpName: "ocr",
    title: "Extract Text (OCR)",
    model: "Tesseract 4 English (eng.traineddata.gz)",
    approxSize: "~3 MB",
    summary: "Extract English printed text and line/word bounding boxes from local images or PDFs.",
    input: "Local image (PNG, JPEG, WebP, TIFF) or PDF file path.",
    output: "Extracted text, line/word bounding boxes, confidence, and optional saved file.",
    exampleCli: "tooldrawer ocr scan.png -o scan.txt --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: "Path to a local image or PDF file.",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Optional path to write the extracted text or JSON output.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing Tesseract English language data.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "ocr" },
          inputPath: { type: "string" },
          outputPath: { type: ["string", "null"], description: "Saved file path when outputPath is provided." },
          text: { type: "string" },
          pageCount: { type: "integer" },
          lineCount: { type: "integer" },
          wordCount: { type: "integer" },
          cachedModel: { type: "boolean" },
          lines: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: { type: "string" },
                bbox: {
                  type: "object",
                  properties: {
                    x0: { type: "number" },
                    y0: { type: "number" },
                    x1: { type: "number" },
                    y1: { type: "number" },
                  },
                },
              },
            },
          },
        },
        required: ["text"],
      },
    }),
  }),
  Object.freeze({
    id: "redact",
    cliName: "redact",
    mcpName: "redact",
    title: "Redact Private Details",
    model: "Tesseract 4 English + local PII matcher",
    approxSize: "~3 MB (images/PDFs), 0 MB (plain text)",
    summary: "Detect and mask emails, phone numbers, SSNs, card numbers, labeled fields, and custom terms in text, images, or PDFs.",
    input: "Local image/PDF file or raw text string, plus optional custom terms, mask color, and padding.",
    output: "Redacted text or flattened PNG/PDF with solid mask boxes (no original text layer retained).",
    exampleCli: 'tooldrawer redact invoice.png --terms "Acme Corp,Jane Doe" -o redacted.png --json',
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: "Path to a local image or PDF to redact into a flattened file. Omit when using text.",
          },
          text: {
            type: "string",
            description: "Raw text to redact locally. Omit when using inputPath.",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Optional destination path for the redacted PNG, PDF, or text file.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          terms: {
            type: "array",
            items: { type: "string", minLength: 1 },
            description: "Extra case-insensitive custom terms or phrases to redact alongside automatic PII patterns.",
          },
          color: {
            type: "string",
            default: "#000000",
            description: "Solid fill hex color for image/PDF redaction boxes.",
          },
          pad: {
            type: "number",
            minimum: 0,
            maximum: 200,
            default: 4,
            description: "Padding in pixels added around each redacted bounding box.",
          },
          offline: {
            type: "boolean",
            default: false,
            description: "Fail instead of downloading missing Tesseract English language data.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "redact" },
          mode: { type: "string", enum: ["text", "image", "pdf"] },
          inputPath: { type: ["string", "null"] },
          path: { type: ["string", "null"], description: "Absolute path to the redacted output file when written." },
          redactedText: { type: "string", description: "Redacted text output in text mode." },
          maskCount: { type: "integer" },
          boxes: { type: "array", items: { type: "object" } },
          width: { type: "integer" },
          height: { type: "integer" },
          pageCount: { type: "integer" },
          metadataStripped: { type: "boolean" },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
      },
    }),
  }),
  Object.freeze({
    id: "youtube",
    cliName: "youtube",
    mcpName: "youtube_transcript",
    title: "YouTube Transcript",
    model: "Public YouTube captions + local parser",
    approxSize: "0 MB",
    summary: "Fetch public YouTube captions by URL/video ID or parse pasted YouTube transcripts offline.",
    input: "YouTube URL or 11-character video ID, or pasted caption text / file (--paste, --paste-file).",
    output: "Transcript text, timed cues, video metadata, and optional TXT/JSON/SRT/VTT file.",
    exampleCli: "tooldrawer youtube https://youtu.be/dQw4w9WgXcQ --format srt -o captions.srt --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          url: {
            type: "string",
            minLength: 1,
            description: "YouTube video URL or 11-character video ID.",
          },
          paste: {
            type: "string",
            minLength: 1,
            description: "Pasted YouTube transcript text to parse locally without network calls.",
          },
          pasteFile: {
            type: "string",
            minLength: 1,
            description: "Path to a local file containing pasted YouTube transcript text.",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Optional file path to save the transcript.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          format: {
            type: "string",
            enum: ["json", "text", "srt", "vtt"],
            default: "text",
            description: "Output transcript format.",
          },
          timestamps: {
            type: "boolean",
            default: true,
            description: "Include timestamps in text output.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "youtube" },
          source: { type: "string", enum: ["youtube", "paste"] },
          videoId: { type: ["string", "null"] },
          url: { type: ["string", "null"] },
          title: { type: ["string", "null"] },
          language: { type: ["string", "null"] },
          automatic: { type: ["boolean", "null"] },
          cueCount: { type: "integer" },
          outputPath: { type: ["string", "null"], description: "Saved file path when outputPath is provided." },
          text: { type: "string" },
          plainText: { type: "string" },
          srt: { type: "string" },
          vtt: { type: "string" },
          bytes: { type: ["integer", "null"] },
          sha256: { type: ["string", "null"] },
          cues: {
            type: "array",
            items: {
              type: "object",
              properties: {
                start: { type: "number" },
                end: { type: "number" },
                text: { type: "string" },
              },
              required: ["start", "text"],
            },
          },
        },
        required: ["text"],
      },
    }),
  }),
  Object.freeze({
    id: "convert-image",
    cliName: "convert-image",
    mcpName: "convert_image",
    title: "Convert Image",
    model: "sharp (libvips, bundled)",
    approxSize: "0 MB download (bundled)",
    summary: "Convert, resize and remove private metadata (GPS, camera, dates) from images locally. Writes a new file.",
    input: "Local image (JPEG, PNG, WebP, AVIF, TIFF, GIF, SVG) plus optional format, width/height, fit, quality and background.",
    output: "New image file with EXIF rotation applied and metadata removed by default, plus what was removed, sizes and sha256.",
    exampleCli: "tooldrawer convert-image photo.jpg --format webp --width 1600 -o photo.webp --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: "Path to a local image file.",
          },
          outputPath: {
            type: "string",
            minLength: 1,
            description: "Destination path. Its extension sets the format when format is omitted. Must differ from inputPath. Default: <name>-converted.<ext> beside the input.",
          },
          overwrite: {
            type: "boolean",
            default: false,
            description: "Replace outputPath if a file already exists there (CLI: --overwrite). Never replaces the input file.",
          },
          format: {
            type: "string",
            enum: ["jpeg", "png", "webp", "avif", "tiff", "gif"],
            description: "Output format. Default: from outputPath, else the input format (PNG if the input format cannot be written).",
          },
          width: {
            type: "integer",
            minimum: 1,
            maximum: 16384,
            description: "Target width in pixels. With only one side, the other keeps the aspect ratio.",
          },
          height: {
            type: "integer",
            minimum: 1,
            maximum: 16384,
            description: "Target height in pixels.",
          },
          fit: {
            type: "string",
            enum: ["inside", "cover", "contain", "fill"],
            default: "inside",
            description: "inside: fit within the box, keep aspect. cover: fill and crop. contain: letterbox. fill: stretch. cover, contain and fill need width and height.",
          },
          enlarge: {
            type: "boolean",
            default: false,
            description: "Allow upscaling past the original size. Off by default so small images stay sharp.",
          },
          quality: {
            type: "integer",
            minimum: 1,
            maximum: 100,
            description: "Quality for jpeg (default 85), webp (82), avif (55) or tiff.",
          },
          background: {
            type: "string",
            default: "#ffffff",
            description: 'Fill for transparency when writing JPEG and for contain borders: "white", "black" or a hex color.',
          },
          keepMetadata: {
            type: "boolean",
            default: false,
            description: "Keep EXIF, XMP, IPTC and the color profile. Off by default: metadata, including GPS location, is removed.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "convert-image" },
          inputPath: { type: "string" },
          path: { type: "string", description: "Absolute path to the new image." },
          format: { type: "string" },
          width: { type: "integer" },
          height: { type: "integer" },
          originalFormat: { type: "string" },
          originalWidth: { type: "integer", description: "Width after EXIF rotation." },
          originalHeight: { type: "integer" },
          resized: { type: "boolean" },
          frames: { type: "integer" },
          framesDropped: { type: "integer", description: "Animation frames not kept because the format is still." },
          metadataStripped: { type: "boolean" },
          removedMetadata: { type: "array", items: { type: "string", enum: ["exif", "xmp", "iptc", "icc", "comments"] } },
          removedGps: { type: "boolean", description: "True when the input held a GPS location that is not in the output." },
          keptMetadata: { type: "array", items: { type: "string" }, description: "Metadata blocks found in the written file." },
          originalBytes: { type: "integer" },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
        required: ["path", "format", "width", "height", "metadataStripped", "bytes", "sha256"],
      },
    }),
  }),
  Object.freeze({
    id: "image-info",
    cliName: "image-info",
    mcpName: "image_info",
    title: "Image Info",
    model: "sharp (libvips, bundled)",
    approxSize: "0 MB download (bundled)",
    summary: "Check an image's format, size, orientation and which private metadata it carries (GPS, camera, dates) without printing the values.",
    input: "Local image file path.",
    output: "Format, display width/height, orientation, frames, alpha, metadata blocks, EXIF detail kinds, hasGps, bytes and sha256.",
    exampleCli: "tooldrawer image-info photo.jpg --json",
    jsonSchema: Object.freeze({
      input: {
        type: "object",
        additionalProperties: false,
        required: ["inputPath"],
        properties: {
          inputPath: {
            type: "string",
            minLength: 1,
            description: "Path to a local image file.",
          },
        },
      },
      output: {
        type: "object",
        properties: {
          tool: { type: "string", const: "image-info" },
          inputPath: { type: "string" },
          format: { type: "string" },
          width: { type: "integer", description: "Width as displayed, after EXIF rotation." },
          height: { type: "integer", description: "Height as displayed (one frame for animations)." },
          orientation: { type: "integer", minimum: 1, maximum: 8 },
          pages: { type: "integer", description: "Frames or pages." },
          hasAlpha: { type: "boolean" },
          space: { type: ["string", "null"] },
          density: { type: ["number", "null"] },
          metadata: { type: "array", items: { type: "string", enum: ["exif", "xmp", "iptc", "icc", "comments"] } },
          exifDetails: {
            type: "array",
            items: { type: "string", enum: ["gps", "camera", "capturedAt", "author", "software", "description", "other"] },
            description: "Kinds of detail present in EXIF. Values are never returned.",
          },
          hasGps: { type: "boolean" },
          bytes: { type: "integer" },
          sha256: { type: "string" },
        },
        required: ["format", "width", "height", "metadata", "hasGps"],
      },
    }),
  }),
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
