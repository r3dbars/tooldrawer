import { deliveryFields, measure, noteFailure, trackDelivery } from "./core/diagnostics.mjs";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { clearCache, getCacheDir, listCache } from "./core/assets.mjs";
import { EXIT_CODES, inputError, networkError, serializeError } from "./core/errors.mjs";
import { formatBytes, stderrLog } from "./core/io.mjs";
import { LOCAL_TOOLS, findTool } from "./catalog.mjs";
import { VERSION } from "./version.mjs";
import { suggestCommand } from "./suggest.mjs";

const COMMAND_ALIASES = new Map([
  ["clean_audio", "clean-audio"],
  ["youtube_transcript", "youtube"],
  ["convert_image", "convert-image"],
  ["image_info", "image-info"],
]);

function unknownCommandError(name) {
  const suggestion = suggestCommand(name);
  return inputError(
    `Unknown command "${name}".`,
    suggestion
      ? `Did you mean \`tooldrawer ${suggestion}\`? Run \`tooldrawer --help\` to see all commands.`
      : "Run `tooldrawer --help` to see all commands.",
    suggestion ? { suggestion } : undefined,
  );
}

function unknownToolError(name) {
  const suggestion = suggestCommand(name, { toolsOnly: true });
  const valid = LOCAL_TOOLS.map((t) => t.cliName).join(", ");
  return inputError(
    `Unknown tool "${name}".`,
    `${suggestion ? `Did you mean \`${suggestion}\`? ` : ""}Valid tools: ${valid}.`,
    suggestion ? { suggestion } : undefined,
  );
}

const VALID_FORMATS = new Set(["json", "text", "srt", "vtt"]);

function hasFlagBeforeDoubleDash(argv, flag) {
  for (const arg of argv) {
    if (arg === "--") break;
    if (arg === flag) return true;
  }
  return false;
}

function sanitizeJson(value) {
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
    return value.map((item) => sanitizeJson(item)).filter((item) => item !== undefined);
  }
  if (typeof value === "object") {
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      const cleaned = sanitizeJson(val);
      if (cleaned !== undefined) out[key] = cleaned;
    }
    return out;
  }
  return undefined;
}

function parseFiniteNumber(raw, flagName, { min = -Infinity, max = Infinity, integer = false } = {}) {
  if (raw === undefined) return undefined;
  const trimmed = String(raw).trim();
  if (!trimmed) {
    throw inputError(`${flagName} requires a numeric value.`);
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    throw inputError(`${flagName} must be a valid number (received "${raw}").`);
  }
  if (integer && !Number.isInteger(num)) {
    throw inputError(`${flagName} must be an integer (received "${raw}").`);
  }
  if (num < min || num > max) {
    const range =
      Number.isFinite(min) && Number.isFinite(max)
        ? `between ${min} and ${max}`
        : Number.isFinite(min)
          ? `>= ${min}`
          : `<= ${max}`;
    throw inputError(`${flagName} must be ${range} (received ${num}).`);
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

function inferFormatFromPath(filePath) {
  if (typeof filePath !== "string") return undefined;
  const lower = filePath.trim().toLowerCase();
  if (lower.endsWith(".srt")) return "srt";
  if (lower.endsWith(".vtt")) return "vtt";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".txt")) return "text";
  return undefined;
}

function parseTerms(rawList) {
  if (!rawList || rawList.length === 0) return undefined;
  const terms = [];
  for (const entry of rawList) {
    for (const part of String(entry).split(",")) {
      const cleaned = part.trim();
      if (cleaned) terms.push(cleaned);
    }
  }
  return terms.length > 0 ? terms : undefined;
}

async function readStreamText(stream) {
  const chunks = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function createProgressLogger(logErr, quiet) {
  if (quiet) return undefined;
  let lastStage = null;
  let lastStepBucket = -1;
  const downloadBuckets = new Map();

  return (event) => {
    if (!event) return;
    if (typeof event === "string") {
      logErr(event);
      return;
    }

    if (typeof event.modelKey === "string" && typeof event.fileName === "string") {
      const loaded = Number(event.loaded ?? 0);
      const total = Number(event.total ?? 0);
      const key = `${event.modelKey}/${event.fileName}`;
      const pct = total > 0 ? Math.min(100, Math.floor((loaded / total) * 100)) : 0;
      const bucket = pct === 100 ? 4 : Math.floor(pct / 25);
      if (downloadBuckets.get(key) === bucket && pct < 100) return;
      downloadBuckets.set(key, bucket);
      const sizeText =
        total > 0 ? `${formatBytes(loaded)} / ${formatBytes(total)} (${pct}%)` : formatBytes(loaded);
      logErr(`[download] ${key}: ${sizeText}`);
      return;
    }

    const stage = event.stage ?? "progress";
    const message = event.message ?? stage;
    const progress = typeof event.progress === "number" && Number.isFinite(event.progress)
      ? Math.max(0, Math.min(1, event.progress))
      : null;

    if (progress === null) {
      if (stage !== lastStage) {
        lastStage = stage;
        logErr(`[${stage}] ${message}`);
      }
      return;
    }

    const pct = Math.round(progress * 100);
    const bucket = pct === 100 ? 5 : Math.floor(pct / 20);
    if (stage === lastStage && bucket === lastStepBucket) return;
    lastStage = stage;
    lastStepBucket = bucket;
    logErr(`[${stage}] ${message} (${pct}%)`);
  };
}

function mainHelpText() {
  const rows = LOCAL_TOOLS.map(
    (t) => `  ${t.cliName.padEnd(13)} ${t.summary}`,
  ).join("\n");

  return [
    `tooldrawer v${VERSION} — local AI CLI and stdio MCP server (zero uploads, zero API keys)`,
    "",
    "Usage:",
    "  tooldrawer <command> [arguments] [options]",
    "",
    "AI Tools:",
    rows,
    "",
    "Utility & Agent Commands:",
    `  mcp           Start the local stdio MCP server (${LOCAL_TOOLS.length} tools)`,
    "  list          List all local tools, models, sizes, and example commands",
    "  schema [tool] Print JSON Schema input/output contracts for coding agents",
    "  cache         Prepare verified models for offline use, inspect or clear the cache",
    "  doctor        Check Node, the cache, model files and the model host",
    "  help [cmd]    Show general help or help for a specific command",
    "",
    "Global Options:",
    "  --json        Emit strict JSON only to stdout ({ ok: true, ... } or { ok: false, error })",
    "  -q, --quiet   Suppress progress notes on stderr",
    "  -h, --help    Show help",
    "  -V, --version Print version",
    "",
    "Examples:",
    '  tooldrawer speak "Build passed." -v "warm female" -o done.wav --json',
    "  tooldrawer transcribe meeting.wav --format srt -o meeting.srt --json",
    "  tooldrawer upscale photo.jpg -o enlarged.png --json",
    "  tooldrawer cutout photo.jpg --bg transparent --trim -o subject.png --json",
    "  tooldrawer clean-audio memo.wav --shorten-pauses -o clean.wav --json",
    "  tooldrawer ocr scan.png --json",
    '  tooldrawer redact invoice.png --terms "Acme Corp" -o safe.png --json',
    "  tooldrawer youtube https://youtu.be/dQw4w9WgXcQ --format text --json",
    "  tooldrawer convert-image photo.jpg --format webp --width 1600 -o photo.webp --json",
    "  tooldrawer image-info photo.jpg --json",
    "  tooldrawer mcp",
  ].join("\n");
}

const COMMAND_HELP = {
  speak: [
    "Usage: tooldrawer speak [text] [options]",
    "",
    "Synthesize English speech locally with Kokoro-82M into a 24 kHz mono WAV.",
    "Reads stdin automatically when no text argument or --text-file is provided.",
    "",
    "Options:",
    "  --text-file <path>   Read English script from a UTF-8 text file",
    "  -v, --voice <name>   Voice ID, name, or description (default: af_heart / Heart)",
    "                       Voices: Heart, Bella, Nova, Sky, Michael, Adam, Emma, George",
    "  --speed <num>        Speaking rate baked into WAV (0.5–2.0, default: 1.0)",
    "  -o, --out <path>     Output WAV path",
    "  --overwrite          Replace the output file if it already exists",
    "  --no-compact         Use full quantized ~92 MB weights instead of ~35 MB compact",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  transcribe: [
    "Usage: tooldrawer transcribe <file> [options]",
    "",
    "Transcribe English audio locally with Moonshine-Tiny ONNX.",
    "",
    "Options:",
    "  -o, --out <path>     Write transcript to a file instead of printing raw text",
    "  --overwrite          Replace the output file if it already exists",
    "  --format <fmt>       Output format: text | json | srt | vtt (default: text)",
    "  --chunk-sec <num>    Chunk window in seconds (5–30, default: 25)",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  upscale: [
    "Usage: tooldrawer upscale <file> [options]",
    "",
    "Enlarge a still image up to 3×. Choose up to 12 MB, 1,024 pixels per side and 600,000 pixels total.",
    "  -o, --out <file>     Save PNG (default <name>-upscaled.png)",
    "  --overwrite          Replace the output file if it already exists",
    "  --width <px>         Export width up to 3× the original (default), preserving aspect ratio",
    "  --detail <0-100>     How much of the model's detail to keep over a plain resize (default 100)",
    "  --offline            Use only cached model files",
    "  --json               Print result metadata as JSON",
    "  -q, --quiet          Suppress progress and print only the output path",
    "  -h, --help           Show this help",
  ].join("\n"),

  cutout: [
    "Usage: tooldrawer cutout <file> [options]",
    "",
    "Remove photo backgrounds locally with OR-MBG ONNX and export a PNG.",
    "",
    "Options:",
    "  -o, --out <path>     Output PNG path",
    "  --overwrite          Replace the output file if it already exists",
    "  --bg <value>         Background fill: transparent | white | dark | #hex (default: transparent)",
    "  --trim               Trim transparent padding around the subject",
    "  --square <px>        Center cutout on a square canvas of <px> x <px>",
    "  --offline            Fail instead of downloading missing model files",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  "clean-audio": [
    "Usage: tooldrawer clean-audio <file> [options]",
    "",
    "Denoise voice recordings locally with bundled RNNoise WASM and export a 48 kHz WAV.",
    "--shorten-pauses runs after noise reduction, which lowers the room tone so quiet gaps",
    "can be found. It cuts only gaps between words, keeps the sound around each word and",
    "crossfades the room tone, where a fixed-level silence filter can clip quiet word endings.",
    "",
    "Options:",
    "  -o, --out <path>     Output WAV path",
    "  --overwrite          Replace the output file if it already exists",
    "  --shorten-pauses     Shorten long silent intervals between words",
    "  --keep-ms <num>      Pause length to retain in ms (default: 450)",
    "  --min-ms <num>       Minimum quiet interval to shorten in ms (default: 900)",
    "  --offline            Accepted; Clean Audio never downloads (bundled runtime)",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  ocr: [
    "Usage: tooldrawer ocr <file> [options]",
    "",
    "Extract printed English text and bounding boxes from a local image or PDF.",
    "",
    "Options:",
    "  -o, --out <path>     Write extracted text/JSON to a file",
    "  --overwrite          Replace the output file if it already exists",
    "  --offline            Fail instead of downloading missing Tesseract data",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  redact: [
    "Usage: tooldrawer redact [file] [options]",
    "",
    "Detect and mask PII (emails, phones, SSNs, card numbers, labeled fields) and custom terms.",
    "For images/PDFs, exports a flattened copy with solid mask boxes (no hidden text layer).",
    "Reads stdin as plain text when no file or --text is provided.",
    "",
    "Options:",
    "  --text <str>         Raw text string to redact locally",
    "  -o, --out <path>     Output path (flattened PNG/PDF or redacted text file)",
    "  --overwrite          Replace the output file if it already exists",
    "  --terms <a,b>        Comma-separated custom terms to mask (repeatable)",
    "  --color <#hex>       Solid mask box hex color (default: #000000)",
    "  --pad <px>           Padding pixels around redacted boxes (default: 4)",
    "  --offline            Fail instead of downloading missing Tesseract data",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  youtube: [
    "Usage: tooldrawer youtube [url-or-id] [options]",
    "",
    "Fetch public captions for a YouTube URL/video ID, or parse pasted transcripts offline.",
    "",
    "Options:",
    "  --paste <str>        Pasted YouTube transcript text (offline)",
    "  --paste-file <path>  Local file containing pasted transcript text (offline)",
    "  -o, --out <path>     Write transcript to a file",
    "  --overwrite          Replace the output file if it already exists",
    "  --format <fmt>       Output format: text | json | srt | vtt (default: text)",
    "  --no-timestamps      Omit timestamps in text format",
    "  --offline            Refuse URL lookups; pasted transcripts still work",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  "convert-image": [
    "Usage: tooldrawer convert-image <file> [options]",
    "",
    "Convert, resize and remove private metadata from an image. Writes a new file;",
    "the original is never changed. EXIF rotation is applied to the pixels.",
    "Metadata (EXIF incl. GPS location, XMP, IPTC, color profile) is removed by default.",
    "",
    "Options:",
    "  -o, --out <path>     Output path; its extension sets the format (default: <name>-converted.<ext>)",
    "  --overwrite          Replace the output file if it already exists",
    "  --format <fmt>       jpeg | png | webp | avif | tiff | gif (default: from --out, else input format)",
    "  --width <px>         Target width (1–16384)",
    "  --height <px>        Target height (1–16384)",
    "  --fit <mode>         inside | cover | contain | fill (default: inside)",
    "  --enlarge            Allow upscaling past the original size",
    "  --quality <1-100>    jpeg (default 85), webp (82), avif (55) or tiff",
    "  --bg <color>         Fill for transparency in JPEG and contain borders (default: white)",
    "  --keep-metadata      Keep EXIF, XMP, IPTC and the color profile",
    "  --offline            Accepted; image conversion never downloads",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  "image-info": [
    "Usage: tooldrawer image-info <file> [options]",
    "",
    "Show an image's format, size as displayed, orientation and frames, and which",
    "private metadata it carries (GPS, camera, dates, author). Values are not printed.",
    "",
    "Options:",
    "  --offline            Accepted; image inspection never downloads",
    "  --json               Emit JSON result only to stdout",
    "  -q, --quiet          Suppress stderr progress logs",
    "  -h, --help           Show this help",
  ].join("\n"),

  mcp: [
    "Usage: tooldrawer mcp",
    "",
    `Start ToolDrawer's stdio MCP server exposing ${LOCAL_TOOLS.length} local tools:`,
    "  " + LOCAL_TOOLS.map(t => t.mcpName).join(", "),
  ].join("\n"),

  list: [
    "Usage: tooldrawer list [--json]",
    "",
    "List all local commands/MCP tools with model, size, and example invocation.",
  ].join("\n"),

  schema: [
    "Usage: tooldrawer schema [tool]",
    "",
    "Print JSON Schema contracts for one tool or all tools to stdout.",
    "Accepts CLI names or MCP names (e.g. clean-audio or clean_audio).",
  ].join("\n"),

  cache: [
    "Usage: tooldrawer cache [status|clear] [--json]",
    "       tooldrawer cache prepare <tool> [--voice name] [--no-compact] [--offline] [--json]",
    "Prepare one of speak, transcribe, cutout, upscale, clean-audio, ocr or redact.",
    "convert-image and image-info need no download.",
    "",
    "Inspect or clear the local verified model cache (~/.cache/tooldrawer).",
    "Override cache location with TOOLDRAWER_CACHE_DIR or XDG_CACHE_HOME.",
  ].join("\n"),

  doctor: [
    "Usage: tooldrawer doctor [--json] [--offline] [--site <url>]",
    "",
    "Check that this machine can run the local tools: Node version, OS and CPU,",
    "a writable model cache, free disk, verified model files per tool, the model",
    "host, and whether the site's /api/status pins the same models as this CLI.",
    "Read-only: it never downloads models or reads your files.",
    "",
    "Options:",
    "  --offline     Skip the model host and site checks",
    "  --site <url>  Site to compare with (default: TOOLDRAWER_SITE or https://tooldrawer.app)",
    "  --json        Emit the report as JSON only to stdout",
    "",
    "Exit codes: 0 ready (warnings allowed), 1 cache not writable, 3 model host",
    "unreachable with models missing, 4 Node too old.",
  ].join("\n"),
};

function formatHumanList() {
  const lines = [`ToolDrawer local tools (v${VERSION})`, ""];
  for (const tool of LOCAL_TOOLS) {
    lines.push(`${tool.cliName}  (MCP: ${tool.mcpName}) — ${tool.title}`);
    lines.push(`  Model:   ${tool.model} (${tool.approxSize})`);
    lines.push(`  Summary: ${tool.summary}`);
    lines.push(`  Example: ${tool.exampleCli}`);
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

export async function runCli(argv = process.argv.slice(2), io = {}) {
  const first = String(argv?.[0] ?? "").toLowerCase();
  const tool = LOCAL_TOOLS.find(t => t.cliName === (COMMAND_ALIASES.get(first) ?? first));
  const skip = !tool || argv.some(x => ["--help","-h","--offline"].includes(x));
  const run = () => trackDelivery(() => executeCli(argv, io));
  return skip ? run() : measure(tool.cliName, VERSION, null, false, run);
}

async function executeCli(argv, io) {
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
    if (stderr === process.stderr) {
      stderrLog(text, { quiet });
    } else {
      const str = String(text ?? "");
      stderr.write(str.endsWith("\n") ? str : `${str}\n`);
    }
  };

  const args = Array.isArray(argv) ? argv.map(String) : [];
  const first = args[0];

  if (!first || first === "-h" || first === "--help") {
    writeOut(mainHelpText());
    return EXIT_CODES.OK;
  }

  if (first === "-V" || first === "--version" || first === "version") {
    if (hasFlagBeforeDoubleDash(args.slice(1), "--json")) {
      writeOut(JSON.stringify({ ok: true, name: "tooldrawer", version: VERSION }));
    } else {
      writeOut(VERSION);
    }
    return EXIT_CODES.OK;
  }

  const rawCommand = first.toLowerCase();
  const command = COMMAND_ALIASES.get(rawCommand) ?? rawCommand;
  const rest = args.slice(1);
  let jsonMode = command === "schema" || hasFlagBeforeDoubleDash(rest, "--json");

  try {
    if (command === "help") {
      const target = rest[0] ? (COMMAND_ALIASES.get(rest[0].toLowerCase()) ?? rest[0].toLowerCase()) : null;
      if (!target) {
        writeOut(mainHelpText());
        return EXIT_CODES.OK;
      }
      const helpText = COMMAND_HELP[target];
      if (!helpText) throw unknownCommandError(rest[0]);
      writeOut(helpText);
      return EXIT_CODES.OK;
    }

    switch (command) {
      case "list": {
        const { values } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: false,
          options: {
            json: { type: "boolean" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.list);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        if (jsonMode) {
          writeOut(
            JSON.stringify({
              ok: true,
              name: "tooldrawer",
              version: VERSION,
              count: LOCAL_TOOLS.length,
              tools: LOCAL_TOOLS,
            }),
          );
        } else {
          writeOut(formatHumanList());
        }
        return EXIT_CODES.OK;
      }

      case "schema": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            json: { type: "boolean" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.schema);
          return EXIT_CODES.OK;
        }
        if (positionals.length > 1) {
          throw inputError("Expected at most one tool name.", "Usage: tooldrawer schema [tool]");
        }
        if (positionals.length === 1) {
          const tool = findTool(positionals[0]);
          if (!tool) throw unknownToolError(positionals[0]);
          writeOut(
            JSON.stringify(
              {
                ok: true,
                id: tool.id,
                cliName: tool.cliName,
                mcpName: tool.mcpName,
                title: tool.title,
                model: tool.model,
                approxSize: tool.approxSize,
                summary: tool.summary,
                exampleCli: tool.exampleCli,
                input: tool.jsonSchema.input,
                output: tool.jsonSchema.output,
                jsonSchema: tool.jsonSchema,
              },
              null,
              2,
            ),
          );
          return EXIT_CODES.OK;
        }

        const toolsMap = {};
        for (const tool of LOCAL_TOOLS) {
          toolsMap[tool.id] = {
            id: tool.id,
            cliName: tool.cliName,
            mcpName: tool.mcpName,
            title: tool.title,
            model: tool.model,
            approxSize: tool.approxSize,
            summary: tool.summary,
            exampleCli: tool.exampleCli,
            input: tool.jsonSchema.input,
            output: tool.jsonSchema.output,
          };
        }
        writeOut(
          JSON.stringify(
            {
              ok: true,
              $schema: "https://json-schema.org/draft/2020-12/schema",
              name: "tooldrawer",
              version: VERSION,
              tools: toolsMap,
            },
            null,
            2,
          ),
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
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.cache);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const action = (positionals[0] ?? "status").toLowerCase();
        if (action === "prepare") {
          if (positionals.length !== 2) throw inputError(COMMAND_HELP.cache);
          const target = findTool(positionals[1]);
          if (!target) throw unknownToolError(positionals[1]);
          const { prepareCache } = await import("./core/prepare.mjs");
          const info = await prepareCache(target.cliName, {
            voice: values.voice, compact: !values["no-compact"], offline: values.offline, signal,
          });
          writeOut(jsonMode ? JSON.stringify({ ok: true, action, ...info, ...deliveryFields() }) :
            `Ready for offline use — ${info.tool}${info.voice ? " (" + info.voice + ")" : ""}. Verified ${info.hashes.length} model files.`);
          return EXIT_CODES.OK;
        }
        if (positionals.length > 1 || values.voice !== undefined || values["no-compact"] || values.offline) {
          throw inputError(COMMAND_HELP.cache);
        }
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
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.doctor);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const { runDoctor, formatDoctor, resolveSite } = await import("./core/doctor.mjs");
        const site = resolveSite(values.site ?? process.env.TOOLDRAWER_SITE);
        const report = await runDoctor({ ...io.doctor, offline: Boolean(values.offline), site, version: VERSION });
        if (jsonMode) {
          const failed = report.problems.find((p) => p.status === "fail");
          const error = failed
            ? { error: { code: failed.check === "node" ? "unsupported" : failed.check === "network" ? "network_error" : "error",
                message: failed.message, hint: failed.hint, exitCode: report.exitCode } }
            : {};
          writeOut(JSON.stringify({ ...report, ...error }));
        } else {
          writeOut(formatDoctor(report));
        }
        return report.exitCode;
      }

      case "mcp": {
        const { values } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: false,
          options: {
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.mcp);
          return EXIT_CODES.OK;
        }
        const { startMcpServer } = await import("./mcp-server.mjs");
        await startMcpServer({ version: VERSION });
        return EXIT_CODES.OK;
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
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.speak);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (values["text-file"] && positionals.length > 0) {
          throw inputError("Provide either inline text or --text-file, not both.");
        }

        let text;
        if (values["text-file"]) {
          try {
            text = await readFile(values["text-file"], "utf8");
          } catch (err) {
            throw inputError(
              `Could not read --text-file "${values["text-file"]}": ${err?.message || err}`,
              "Check that the text file exists and is readable.",
            );
          }
        } else if (positionals.length > 0) {
          text = positionals.join(" ");
          if (positionals.length === 1 && /\.(txt|md|markdown)$/i.test(text.trim()) && existsSync(text.trim())) {
            writeErr(`Note: speaking the words "${text.trim()}". To read that file aloud, use --text-file ${text.trim()}`, quiet);
          }
        } else if (!stdin.isTTY) {
          text = await readStreamText(stdin);
        } else {
          throw inputError(
            "Missing text to speak.",
            'Pass text as an argument, use --text-file <path>, or pipe via stdin (e.g. echo "Hello" | tooldrawer speak).',
          );
        }

        if (!text.trim()) {
          throw inputError("Input text is empty.", "Provide non-empty English text to synthesize.");
        }

        const speed = parseFiniteNumber(values.speed, "--speed", { min: 0.5, max: 2.0 });
        const compact = values["no-compact"] ? false : (values.compact ?? true);
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { speak } = await import("./tools/speak.mjs");
        const result = await speak({
          text,
          voice: values.voice,
          speed,
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          compact,
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });

        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else {
          const outPath = cleaned.path ?? cleaned.outputPath ?? "";
          if (quiet) {
            writeOut(outPath);
          } else {
            const voiceLabel = cleaned.voiceName
              ? `${cleaned.voiceName} (${cleaned.voice})`
              : (cleaned.voice ?? "");
            const dur = typeof cleaned.durationSec === "number" ? `${cleaned.durationSec.toFixed(2)}s` : "";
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
            "chunk-sec": { type: "string" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.transcribe);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing audio file path.", "Usage: tooldrawer transcribe <file>");
        }
        if (positionals.length > 1) {
          throw inputError(
            "Expected a single audio file path.",
            "Quote paths that contain spaces.",
          );
        }

        const format = normalizeFormat(values.format) ?? inferFormatFromPath(values.out);
        const chunkSec = parseFiniteNumber(values["chunk-sec"], "--chunk-sec", { min: 5, max: 30 });
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { transcribe } = await import("./tools/transcribe.mjs");
        const result = await transcribe({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          format,
          chunkSec,
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });

        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else if (values.out) {
          writeOut(cleaned.path ?? cleaned.outputPath ?? values.out);
        } else if (format === "json") {
          writeOut(JSON.stringify(cleaned, null, 2));
        } else if (format === "srt" || format === "vtt") {
          writeOut(cleaned.formatted ?? cleaned[format] ?? cleaned.text ?? "");
        } else {
          writeOut(cleaned.text ?? cleaned.formatted ?? "");
        }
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
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.upscale);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing image file path.", "Usage: tooldrawer upscale <file>");
        }
        if (positionals.length > 1) {
          throw inputError("Expected a single image file path.", "Quote paths that contain spaces.");
        }

        const detail = parseFiniteNumber(values.detail, "--detail", { min: 0, max: 100, integer: true });
        const width = parseFiniteNumber(values.width, "--width", { min: 1, max: 3072, integer: true });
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

        if (jsonMode) writeOut(JSON.stringify({ ok: true, ...result, ...deliveryFields() }));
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
            trim: { type: "boolean" },
            square: { type: "string" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.cutout);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing image file path.", "Usage: tooldrawer cutout <file>");
        }
        if (positionals.length > 1) {
          throw inputError("Expected a single image file path.", "Quote paths that contain spaces.");
        }

        const square = parseFiniteNumber(values.square, "--square", { min: 1, max: 4096, integer: true });
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { cutout } = await import("./tools/cutout.mjs");
        const result = await cutout({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          background: values.bg ?? values.background,
          trim: Boolean(values.trim),
          square,
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });

        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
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
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP["clean-audio"]);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing audio file path.", "Usage: tooldrawer clean-audio <file>");
        }
        if (positionals.length > 1) {
          throw inputError("Expected a single audio file path.", "Quote paths that contain spaces.");
        }

        const keepPauseMs = parseFiniteNumber(values["keep-ms"], "--keep-ms", { min: 0, max: 10000 });
        const minPauseMs = parseFiniteNumber(values["min-ms"], "--min-ms", { min: 50, max: 30000 });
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

        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else {
          const outPath = cleaned.path ?? cleaned.outputPath ?? "";
          if (quiet) {
            writeOut(outPath);
          } else {
            const dur = typeof cleaned.durationSec === "number" ? `${cleaned.durationSec.toFixed(2)}s` : "";
            const cuts =
              typeof cleaned.pauseCuts === "number" && cleaned.pauseCuts > 0
                ? `${cleaned.pauseCuts} pause${cleaned.pauseCuts === 1 ? "" : "s"} trimmed (-${cleaned.removedSec ?? 0}s)`
                : "";
            const size = typeof cleaned.bytes === "number" ? formatBytes(cleaned.bytes) : "";
            const meta = [dur, cuts, size].filter(Boolean).join(" · ");
            writeOut(meta ? `${outPath}\n${meta}` : outPath);
          }
        }
        return EXIT_CODES.OK;
      }

      case "ocr": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.ocr);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length === 0) {
          throw inputError("Missing image or PDF file path.", "Usage: tooldrawer ocr <file>");
        }
        if (positionals.length > 1) {
          throw inputError("Expected a single input file path.", "Quote paths that contain spaces.");
        }

        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);
        const { extractText } = await import("./tools/ocr-redact.mjs");
        const result = await extractText({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });

        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else if (values.out) {
          writeOut(cleaned.path ?? cleaned.outputPath ?? values.out);
        } else {
          writeOut(cleaned.text ?? "");
        }
        return EXIT_CODES.OK;
      }

      case "redact": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            text: { type: "string" },
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            terms: { type: "string", multiple: true },
            color: { type: "string" },
            pad: { type: "string" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.redact);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);

        if (positionals.length > 1) {
          throw inputError("Expected at most one input file path.", "Quote paths that contain spaces.");
        }
        if (positionals.length === 1 && values.text !== undefined) {
          throw inputError("Provide either an input file path or --text, not both.");
        }

        let inputPath;
        let text;
        if (positionals.length === 1) {
          inputPath = positionals[0];
        } else if (values.text !== undefined) {
          text = values.text;
        } else if (!stdin.isTTY) {
          text = await readStreamText(stdin);
        } else {
          throw inputError(
            "Missing input to redact.",
            "Pass an image/PDF file path, --text <string>, or pipe text via stdin.",
          );
        }

        const pad = parseFiniteNumber(values.pad, "--pad", { min: 0, max: 200 });
        const terms = parseTerms(values.terms);
        const onProgress = createProgressLogger((msg) => writeErr(msg, quiet), quiet);

        const { redact } = await import("./tools/ocr-redact.mjs");
        const result = await redact({
          inputPath,
          text,
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          terms,
          color: values.color,
          pad,
          offline: Boolean(values.offline),
          signal,
          onProgress,
        });

        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else if (cleaned.path || cleaned.outputPath) {
          writeOut(cleaned.path ?? cleaned.outputPath);
        } else {
          writeOut(cleaned.redactedText ?? cleaned.text ?? "");
        }
        return EXIT_CODES.OK;
      }

      case "youtube": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            paste: { type: "string" },
            "paste-file": { type: "string" },
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            format: { type: "string" },
            timestamps: { type: "boolean" },
            "no-timestamps": { type: "boolean" },
            offline: { type: "boolean" },
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP.youtube);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);

        if (positionals.length > 1) {
          throw inputError("Expected at most one YouTube URL or video ID.");
        }

        const url = positionals[0];
        let paste = values.paste;
        const pasteFile = values["paste-file"];

        if (!url && paste === undefined && !pasteFile) {
          if (!stdin.isTTY) {
            paste = await readStreamText(stdin);
          } else {
            throw inputError(
              "Missing YouTube URL/ID or pasted transcript.",
              "Pass <url-or-id>, --paste <text>, --paste-file <path>, or pipe pasted captions via stdin.",
            );
          }
        }

        if (values.offline && url && paste === undefined && !pasteFile) {
          throw networkError(
            "Fetching YouTube captions needs a connection, and --offline is set.",
            "Drop --offline, or paste the transcript with --paste-file <path>.",
          );
        }

        const format = normalizeFormat(values.format) ?? inferFormatFromPath(values.out);
        const timestamps = values["no-timestamps"] ? false : (values.timestamps ?? true);

        const { youtubeTranscript } = await import("./tools/youtube.mjs");
        const result = await youtubeTranscript({
          url,
          paste,
          pasteFile,
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          format,
          timestamps,
          signal,
        });

        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else if (values.out) {
          writeOut(cleaned.path ?? cleaned.outputPath ?? values.out);
        } else if (format === "json") {
          writeOut(JSON.stringify(cleaned, null, 2));
        } else if (format === "srt" || format === "vtt") {
          writeOut(cleaned.formatted ?? cleaned[format] ?? cleaned.text ?? "");
        } else {
          writeOut(cleaned.formatted ?? cleaned.text ?? "");
        }
        return EXIT_CODES.OK;
      }

      case "convert-image": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            out: { type: "string", short: "o" },
            overwrite: { type: "boolean" },
            format: { type: "string" },
            width: { type: "string" },
            height: { type: "string" },
            fit: { type: "string" },
            enlarge: { type: "boolean" },
            quality: { type: "string" },
            bg: { type: "string" },
            background: { type: "string" },
            "keep-metadata": { type: "boolean" },
            offline: { type: "boolean" }, // accepted for scripts; runs locally
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP["convert-image"]);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        const quiet = Boolean(values.quiet);
        if (positionals.length !== 1) {
          throw inputError(
            positionals.length ? "Expected a single image file path." : "Missing image file path.",
            positionals.length ? "Quote paths that contain spaces." : "Usage: tooldrawer convert-image <file>",
          );
        }
        const { convertImage, MAX_IMAGE_SIDE } = await import("./tools/image.mjs");
        const side = { min: 1, max: MAX_IMAGE_SIDE, integer: true };
        const result = await convertImage({
          inputPath: positionals[0],
          outputPath: values.out,
          overwrite: Boolean(values.overwrite),
          format: values.format,
          width: parseFiniteNumber(values.width, "--width", side),
          height: parseFiniteNumber(values.height, "--height", side),
          fit: values.fit === undefined ? undefined : values.fit.trim().toLowerCase(),
          enlarge: Boolean(values.enlarge),
          quality: parseFiniteNumber(values.quality, "--quality", { min: 1, max: 100, integer: true }),
          background: values.bg ?? values.background,
          keepMetadata: Boolean(values["keep-metadata"]),
          signal,
          onProgress: createProgressLogger((msg) => writeErr(msg, quiet), quiet),
        });
        const cleaned = sanitizeJson(result);
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else if (quiet) {
          writeOut(cleaned.path);
        } else {
          const removed = cleaned.metadataStripped
            ? cleaned.removedMetadata.length
              ? `removed ${cleaned.removedMetadata.join(", ")}${cleaned.removedGps ? " (incl. GPS)" : ""}`
              : "no metadata found"
            : "metadata kept";
          const meta = [
            `${cleaned.width}x${cleaned.height}`,
            cleaned.format,
            removed,
            `${formatBytes(cleaned.originalBytes)} → ${formatBytes(cleaned.bytes)}`,
          ];
          if (cleaned.framesDropped > 0) meta.push(`kept first of ${cleaned.framesDropped + 1} frames`);
          writeOut(`${cleaned.path}\n${meta.join(" · ")}`);
        }
        return EXIT_CODES.OK;
      }

      case "image-info": {
        const { values, positionals } = parseArgs({
          args: rest,
          strict: true,
          allowPositionals: true,
          options: {
            offline: { type: "boolean" }, // accepted for scripts; runs locally
            json: { type: "boolean" },
            quiet: { type: "boolean", short: "q" },
            help: { type: "boolean", short: "h" },
          },
        });
        if (values.help) {
          writeOut(COMMAND_HELP["image-info"]);
          return EXIT_CODES.OK;
        }
        jsonMode = Boolean(values.json);
        if (positionals.length !== 1) {
          throw inputError(
            positionals.length ? "Expected a single image file path." : "Missing image file path.",
            positionals.length ? "Quote paths that contain spaces." : "Usage: tooldrawer image-info <file>",
          );
        }
        const { imageInfo } = await import("./tools/image.mjs");
        const cleaned = sanitizeJson(await imageInfo({ inputPath: positionals[0], signal }));
        if (jsonMode) {
          writeOut(JSON.stringify({ ok: true, ...cleaned, ...deliveryFields() }));
        } else {
          const lines = [
            `${cleaned.format} · ${cleaned.width}x${cleaned.height}${cleaned.pages > 1 ? ` · ${cleaned.pages} frames` : ""} · ${formatBytes(cleaned.bytes)}`,
            `Metadata: ${cleaned.metadata.length ? cleaned.metadata.join(", ") : "none"}`,
          ];
          if (cleaned.exifDetails.length) lines.push(`EXIF holds: ${cleaned.exifDetails.join(", ")}`);
          if (cleaned.hasGps) lines.push("GPS location present. Remove it with: tooldrawer convert-image <file>");
          writeOut(lines.join("\n"));
        }
        return EXIT_CODES.OK;
      }

      default:
        throw unknownCommandError(first);
    }
  } catch (err) {
    const normalizedErr =
      typeof err?.code === "string" && err.code.startsWith("ERR_PARSE_ARGS_")
        ? inputError(
            err.message,
            COMMAND_HELP[command]
              ? `Run \`tooldrawer ${command} --help\` for valid options.`
              : "Run `tooldrawer --help` for usage.",
          )
        : err;

    const serialized = serializeError(normalizedErr);
    noteFailure(normalizedErr);
    const exitCode = Number.isInteger(normalizedErr?.exitCode)
      ? normalizedErr.exitCode
      : Number.isInteger(serialized?.error?.exitCode)
        ? serialized.error.exitCode
        : EXIT_CODES.ERROR;

    if (jsonMode) {
      writeOut(JSON.stringify({ ...serialized, ...deliveryFields({ failed: true }) }));
    } else {
      writeErr(`Error: ${serialized.error.message}`, false);
      if (serialized.error.hint) {
        writeErr(`Hint: ${serialized.error.hint}`, false);
      }
    }
    return exitCode;
  }
}
