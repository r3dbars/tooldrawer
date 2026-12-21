import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { promisify } from "node:util";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFRawStream } from "pdf-lib";
import sharp from "sharp";
import tesseract from "tesseract.js";
import { ensureTesseractLangDir } from "../core/assets.mjs";
import { inputError, unsupportedError } from "../core/errors.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from "../core/io.mjs";
import { mask, maskedLines, privateSpans } from "../shared/formats.js";

const execFileAsync = promisify(execFile);

const TEXT_EXTENSIONS = new Set([".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".log"]);
const IMAGE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".tif",
  ".tiff",
  ".bmp",
  ".gif",
  ".avif",
  ".heic",
  ".heif",
  ".svg",
]);
const HEX_COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const REDACTED_TOKEN = "[redacted]";

const activeWorkers = new Set();

function makeAbortError(signal) {
  if (signal?.reason !== undefined) return signal.reason;
  const err = new Error("Operation aborted.");
  err.name = "AbortError";
  err.code = "ABORT_ERR";
  return err;
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function validateColor(color) {
  if (typeof color !== "string" || !HEX_COLOR_RE.test(color.trim())) {
    throw inputError(
      `Invalid redaction color "${color}".`,
      "Provide a CSS hex color like #000000 or #111.",
      { color },
    );
  }
  return color.trim();
}

function validatePad(pad) {
  const num = Number(pad);
  if (!Number.isFinite(num) || num < 0 || num > 200) {
    throw inputError(
      `Invalid redaction padding "${pad}".`,
      "Provide a non-negative number of pixels between 0 and 200.",
      { pad },
    );
  }
  return num;
}

function normalizeTerms(terms) {
  if (terms == null) return [];
  let raw;
  if (typeof terms === "string") {
    raw = terms.split(",");
  } else if (Array.isArray(terms)) {
    raw = terms;
  } else {
    throw inputError(
      "terms must be an array of strings or a comma-separated string.",
      'Pass terms such as ["Acme Corp", "Jane Doe"] or "Acme Corp,Jane Doe".',
    );
  }

  const seen = new Set();
  const out = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      throw inputError("Each custom redaction term must be a string.");
    }
    const trimmed = item.trim();
    if (!trimmed) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(trimmed);
  }
  return out;
}

function normalizeBbox(bbox) {
  if (!bbox || typeof bbox !== "object") return null;
  const x0 = Number(bbox.x0);
  const y0 = Number(bbox.y0);
  const x1 = Number(bbox.x1);
  const y1 = Number(bbox.y1);
  if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
  if (x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function unionBboxes(bboxes) {
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const box of bboxes) {
    if (!box) continue;
    if (box.x0 < x0) x0 = box.x0;
    if (box.y0 < y0) y0 = box.y0;
    if (box.x1 > x1) x1 = box.x1;
    if (box.y1 > y1) y1 = box.y1;
  }
  if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) return null;
  return { x0, y0, x1, y1 };
}

function extractOcrLines(data) {
  const rawLines = [];
  if (Array.isArray(data?.blocks)) {
    for (const block of data.blocks) {
      for (const paragraph of block?.paragraphs ?? []) {
        for (const line of paragraph?.lines ?? []) {
          rawLines.push(line);
        }
      }
    }
  } else if (Array.isArray(data?.lines)) {
    rawLines.push(...data.lines);
  }

  const lines = [];
  for (const rawLine of rawLines) {
    const words = [];
    for (const rawWord of rawLine?.words ?? []) {
      const text = typeof rawWord?.text === "string" ? rawWord.text.trim() : "";
      const bbox = normalizeBbox(rawWord?.bbox);
      if (!text || !bbox) continue;
      words.push({
        text,
        bbox,
        confidence:
          typeof rawWord.confidence === "number" && Number.isFinite(rawWord.confidence)
            ? rawWord.confidence
            : null,
      });
    }
    const text =
      typeof rawLine?.text === "string"
        ? rawLine.text.trim()
        : words.map((word) => word.text).join(" ");
    const bbox = normalizeBbox(rawLine?.bbox) ?? unionBboxes(words.map((word) => word.bbox));
    if (!text && words.length === 0) continue;
    lines.push({ text, bbox, words });
  }
  return lines;
}

async function terminateTesseractWorker(worker) {
  if (!worker) return;
  activeWorkers.delete(worker);
  const rawWorker = worker.worker;
  try {
    await worker.terminate();
  } catch {
    // Ignore cleanup errors during worker shutdown.
  }
  try {
    if (rawWorker && typeof rawWorker.terminate === "function") {
      await rawWorker.terminate();
    }
  } catch {
    // Underlying worker thread already terminated.
  }
}

export async function closeOcrWorker() {
  const workers = [...activeWorkers];
  await Promise.all(workers.map((worker) => terminateTesseractWorker(worker)));
}

async function createLocalTesseractWorker({ langPath, onProgress, signal }) {
  signal?.throwIfAborted();
  return await new Promise((resolveWorker, rejectWorker) => {
    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener("abort", onAbort);
      rejectWorker(err instanceof Error ? err : new Error(String(err)));
    };
    const onAbort = () => fail(makeAbortError(signal));
    if (signal?.aborted) return onAbort();
    signal?.addEventListener("abort", onAbort, { once: true });

    tesseract
      .createWorker("eng", 1, {
        langPath,
        cachePath: langPath,
        cacheMethod: "readOnly",
        gzip: true,
        errorHandler: (err) => fail(err),
        logger: (msg) => {
          if (typeof onProgress !== "function" || !msg || typeof msg.status !== "string") return;
          onProgress({
            stage: "ocr",
            message: msg.status,
            status: msg.status,
            progress: typeof msg.progress === "number" ? msg.progress : undefined,
          });
        },
      })
      .then((worker) => {
        signal?.removeEventListener("abort", onAbort);
        if (settled || signal?.aborted) {
          terminateTesseractWorker(worker).catch(() => {});
          if (!settled) fail(makeAbortError(signal));
          return;
        }
        settled = true;
        activeWorkers.add(worker);
        resolveWorker(worker);
      })
      .catch((err) => fail(err));
  });
}

async function recognizeWithWorker(worker, imageBuffer, signal) {
  signal?.throwIfAborted();
  let onAbort;
  try {
    const { data } = await new Promise((resolveRec, rejectRec) => {
      onAbort = () => {
        terminateTesseractWorker(worker).catch(() => {});
        rejectRec(makeAbortError(signal));
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener("abort", onAbort, { once: true });

      worker
        .recognize(imageBuffer, {}, { text: true, blocks: true })
        .then(resolveRec, (err) =>
          rejectRec(err instanceof Error ? err : new Error(String(err))),
        );
    });
    signal?.throwIfAborted();
    const lines = extractOcrLines(data);
    const text = typeof data?.text === "string" ? data.text.trim() : "";
    return { text, lines };
  } finally {
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

async function withOcrWorker({ offline = false, signal, onProgress } = {}, fn) {
  signal?.throwIfAborted();
  const asset = await ensureTesseractLangDir({ offline, onProgress, signal });
  signal?.throwIfAborted();

  const worker = await createLocalTesseractWorker({
    langPath: asset.langPath,
    onProgress,
    signal,
  });

  try {
    await worker.setParameters({ preserve_interword_spaces: "1" });
    signal?.throwIfAborted();
    return await fn({
      worker,
      cachedModel: Boolean(asset.cached),
      recognize: (imageBuffer) => recognizeWithWorker(worker, imageBuffer, signal),
    });
  } finally {
    await terminateTesseractWorker(worker);
  }
}

function decodeBmpToRgba(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 54) return null;
  if (buf[0] !== 0x42 || buf[1] !== 0x4d) return null; // "BM"

  const pixelOffset = buf.readUInt32LE(10);
  const dibHeaderSize = buf.readUInt32LE(14);
  if (dibHeaderSize < 40 || pixelOffset >= buf.length) return null;

  const width = buf.readInt32LE(18);
  const signedHeight = buf.readInt32LE(22);
  const planes = buf.readUInt16LE(26);
  const bitsPerPixel = buf.readUInt16LE(28);
  const compression = buf.readUInt32LE(30);

  if (planes !== 1 || width <= 0 || signedHeight === 0) return null;
  if (compression !== 0 || (bitsPerPixel !== 24 && bitsPerPixel !== 32)) return null;

  const height = Math.abs(signedHeight);
  const topDown = signedHeight < 0;
  const bytesPerPixel = bitsPerPixel / 8;
  const rowStride = Math.floor((width * bitsPerPixel + 31) / 32) * 4;
  if (pixelOffset + rowStride * height > buf.length) return null;

  const rgba = Buffer.allocUnsafe(width * height * 4);
  for (let y = 0; y < height; y++) {
    const srcY = topDown ? y : height - 1 - y;
    const srcRow = pixelOffset + srcY * rowStride;
    const dstRow = y * width * 4;
    for (let x = 0; x < width; x++) {
      const s = srcRow + x * bytesPerPixel;
      const d = dstRow + x * 4;
      rgba[d] = buf[s + 2]; // R
      rgba[d + 1] = buf[s + 1]; // G
      rgba[d + 2] = buf[s]; // B
      rgba[d + 3] = bitsPerPixel === 32 ? buf[s + 3] : 255;
    }
  }
  return { data: rgba, width, height };
}

async function loadImageAsPng(absInput, { allowRawBmpForOcr = false } = {}) {
  const ext = extname(absInput).toLowerCase();
  try {
    const { data, info } = await sharp(absInput)
      .rotate()
      .flatten({ background: "#ffffff" })
      .png()
      .toBuffer({ resolveWithObject: true });
    if (!(info.width > 0 && info.height > 0)) {
      throw inputError("Image has no usable pixel dimensions.", undefined, { path: absInput });
    }
    return { buffer: data, width: info.width, height: info.height };
  } catch (err) {
    if (err?.name === "ToolError") throw err;

    const rawBytes = await readFile(absInput);
    const isBmp = ext === ".bmp" || (rawBytes.length >= 2 && rawBytes[0] === 0x42 && rawBytes[1] === 0x4d);
    if (isBmp) {
      const decoded = decodeBmpToRgba(rawBytes);
      if (decoded) {
        const { data, info } = await sharp(decoded.data, {
          raw: { width: decoded.width, height: decoded.height, channels: 4 },
        })
          .flatten({ background: "#ffffff" })
          .png()
          .toBuffer({ resolveWithObject: true });
        return { buffer: data, width: info.width, height: info.height };
      }
      if (allowRawBmpForOcr) {
        return { buffer: rawBytes, width: null, height: null };
      }
      throw unsupportedError(
        "This BMP variant cannot be decoded for image redaction.",
        "Convert the BMP to PNG or JPEG and retry.",
        { path: absInput },
      );
    }

    if (ext && !IMAGE_EXTENSIONS.has(ext)) {
      throw unsupportedError(
        `Unsupported file type "${ext}".`,
        "Provide a PNG, JPEG, WebP, TIFF, BMP, GIF, PDF, or plain text file.",
        { path: absInput, ext },
      );
    }
    throw inputError(
      `Could not decode image "${absInput}": ${err?.message || err}`,
      "Verify the file is a valid PNG, JPEG, WebP, TIFF, BMP, or GIF image.",
      { path: absInput },
    );
  }
}

async function rasterizePdfWithPdftoppm(absInput, { dpi = 200, signal } = {}) {
  signal?.throwIfAborted();
  const dir = await mkdtemp(join(tmpdir(), "tooldrawer-pdf-"));
  const prefix = join(dir, "page");
  try {
    await execFileAsync("pdftoppm", ["-png", "-r", String(dpi), absInput, prefix], {
      signal,
      maxBuffer: 16 * 1024 * 1024,
    });
    const entries = await readdir(dir);
    const numbered = [];
    for (const name of entries) {
      const match = /^page-(\d+)\.png$/i.exec(name);
      if (!match) continue;
      numbered.push({ index: Number(match[1]), path: join(dir, name) });
    }
    numbered.sort((a, b) => a.index - b.index);
    if (numbered.length === 0) {
      await rm(dir, { recursive: true, force: true });
      throw inputError("PDF contains no renderable pages.", undefined, { path: absInput });
    }
    return { available: true, dir, pagePaths: numbered.map((item) => item.path) };
  } catch (err) {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
    if (signal?.aborted) throw makeAbortError(signal);
    if (err?.code === "ENOENT") {
      return { available: false, dir: null, pagePaths: [] };
    }
    if (err?.name === "ToolError") throw err;
    throw inputError(
      `Failed to rasterize PDF with pdftoppm: ${err?.stderr?.trim() || err?.message || err}`,
      "Verify the PDF is valid and not password-protected.",
      { path: absInput },
    );
  }
}

function decodePdfLiteralString(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i += 1;
    if (i >= raw.length) break;
    const esc = raw[i];
    if (esc === "n") out += "\n";
    else if (esc === "r") out += "\r";
    else if (esc === "t") out += "\t";
    else if (esc === "b") out += "\b";
    else if (esc === "f") out += "\f";
    else if (esc === "\r") {
      if (raw[i + 1] === "\n") i += 1;
    } else if (esc === "\n") {
      // Line continuation escape.
    } else if (esc >= "0" && esc <= "7") {
      let oct = esc;
      for (let k = 0; k < 2 && i + 1 < raw.length && raw[i + 1] >= "0" && raw[i + 1] <= "7"; k++) {
        i += 1;
        oct += raw[i];
      }
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else {
      out += esc;
    }
  }
  return out;
}

function decodePdfHexString(hex) {
  const cleaned = hex.replace(/\s+/g, "");
  if (!cleaned || /[^0-9a-fA-F]/.test(cleaned)) return "";
  const padded = cleaned.length % 2 === 1 ? `${cleaned}0` : cleaned;
  const bytes = Buffer.from(padded, "hex");
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    let out = "";
    for (let i = 2; i + 1 < bytes.length; i += 2) {
      out += String.fromCharCode((bytes[i] << 8) | bytes[i + 1]);
    }
    return out;
  }
  return bytes.toString("latin1");
}

function extractTextFromPdfContentStream(streamText) {
  const chunks = [];
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g;
  let blockMatch;
  while ((blockMatch = btRe.exec(streamText)) !== null) {
    const body = blockMatch[1];
    const parts = [];
    let i = 0;

    const readLiteral = () => {
      let depth = 0;
      let start = i + 1;
      i += 1;
      while (i < body.length) {
        const ch = body[i];
        if (ch === "\\") {
          i += 2;
          continue;
        }
        if (ch === "(") depth += 1;
        else if (ch === ")") {
          if (depth === 0) {
            const inner = body.slice(start, i);
            i += 1;
            return decodePdfLiteralString(inner);
          }
          depth -= 1;
        }
        i += 1;
      }
      return "";
    };

    const readHex = () => {
      const start = i + 1;
      const close = body.indexOf(">", start);
      if (close < 0) {
        i = body.length;
        return "";
      }
      const inner = body.slice(start, close);
      i = close + 1;
      return decodePdfHexString(inner);
    };

    while (i < body.length) {
      const ch = body[i];
      if (ch === "(") {
        const text = readLiteral();
        const after = body.slice(i, i + 12);
        if (/^\s*(?:Tj|'|")/.test(after)) {
          parts.push(text);
        }
      } else if (ch === "<" && body[i + 1] !== "<") {
        const text = readHex();
        const after = body.slice(i, i + 12);
        if (/^\s*(?:Tj|'|")/.test(after)) {
          parts.push(text);
        }
      } else if (ch === "[") {
        i += 1;
        let arrText = "";
        while (i < body.length && body[i] !== "]") {
          if (body[i] === "(") {
            arrText += readLiteral();
          } else if (body[i] === "<" && body[i + 1] !== "<") {
            arrText += readHex();
          } else if (body[i] === "-" || (body[i] >= "0" && body[i] <= "9")) {
            const numMatch = /^-?\d+(?:\.\d+)?/.exec(body.slice(i));
            if (numMatch) {
              if (Number(numMatch[0]) <= -180 && arrText && !arrText.endsWith(" ")) {
                arrText += " ";
              }
              i += numMatch[0].length;
            } else {
              i += 1;
            }
          } else {
            i += 1;
          }
        }
        if (body[i] === "]") i += 1;
        const after = body.slice(i, i + 12);
        if (/^\s*TJ\b/.test(after) && arrText) {
          parts.push(arrText);
        }
      } else if (
        (ch === "T" && (body[i + 1] === "*" || body[i + 1] === "d" || body[i + 1] === "D")) &&
        (i === 0 || /\s/.test(body[i - 1]))
      ) {
        if (parts.length > 0 && !parts[parts.length - 1].endsWith("\n")) {
          parts.push("\n");
        }
        i += 2;
      } else {
        i += 1;
      }
    }

    const joined = parts.join("").replace(/[ \t]+\n/g, "\n").trim();
    if (joined) chunks.push(joined);
  }
  return chunks.join("\n").trim();
}

async function extractPdfTextFallback(absInput) {
  const bytes = await readFile(absInput);
  let doc;
  try {
    doc = await PDFDocument.load(bytes, { ignoreEncryption: false });
  } catch (err) {
    const msg = String(err?.message || err);
    if (/encrypt/i.test(msg)) {
      throw unsupportedError(
        "Encrypted PDFs cannot be extracted.",
        "Decrypt the PDF first or convert pages to PNG images.",
        { path: absInput },
      );
    }
    throw inputError(`Could not parse PDF "${absInput}": ${msg}`, "Verify the PDF is valid.", {
      path: absInput,
    });
  }

  const pages = doc.getPages();
  const pageTexts = [];
  for (const page of pages) {
    const contents = page.node.Contents();
    if (!contents) continue;
    const refs = contents instanceof PDFArray ? contents.asArray() : [contents];
    const parts = [];
    for (const ref of refs) {
      const obj = doc.context.lookup(ref);
      if (!(obj instanceof PDFRawStream)) continue;
      let raw;
      try {
        raw = decodePDFRawStream(obj).decode();
      } catch {
        raw = obj.contents;
      }
      const streamText = Buffer.from(raw).toString("latin1");
      const extracted = extractTextFromPdfContentStream(streamText);
      if (extracted) parts.push(extracted);
    }
    const pageText = parts.join("\n").trim();
    if (pageText) pageTexts.push(pageText);
  }

  const fullText = pageTexts.join("\n\n").trim();
  if (!fullText) return null;

  const lines = buildPlainTextLines(fullText);
  return {
    pageCount: pages.length,
    text: fullText,
    lines,
  };
}

function buildPlainTextLines(rawText) {
  const normalized = rawText.replace(/\r\n/g, "\n");
  const lines = [];
  for (const rawLine of normalized.split("\n")) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const words = trimmed
      .split(/\s+/)
      .filter(Boolean)
      .map((text) => ({ text, bbox: null, confidence: null }));
    lines.push({ text: trimmed, bbox: null, words });
  }
  return lines;
}

function countOccurrences(haystack, needle) {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) >= 0) {
    count += 1;
    pos += needle.length;
  }
  return count;
}

function redactPlainText(rawText, normalizedTerms) {
  const preExistingTokens = countOccurrences(rawText, REDACTED_TOKEN);
  const autoMasked = mask(rawText);
  const autoMaskCount = Math.max(
    0,
    countOccurrences(autoMasked, REDACTED_TOKEN) - preExistingTokens,
  );

  if (normalizedTerms.length === 0) {
    return { redactedText: autoMasked, maskCount: autoMaskCount };
  }

  const sortedTerms = [...normalizedTerms].sort((a, b) => b.length - a.length);
  const customRe = new RegExp(sortedTerms.map(escapeRegExp).join("|"), "gi");

  // Split on [redacted] tokens so custom terms never corrupt already-masked placeholders.
  const segments = autoMasked.split(/(\[redacted\])/g);
  let customMaskCount = 0;
  for (let i = 0; i < segments.length; i += 2) {
    if (!segments[i]) continue;
    segments[i] = segments[i].replace(customRe, () => {
      customMaskCount += 1;
      return REDACTED_TOKEN;
    });
  }

  return {
    redactedText: segments.join(""),
    maskCount: autoMaskCount + customMaskCount,
  };
}

function buildWordSpanMap(items) {
  let text = "";
  const spans = [];
  for (const item of items) {
    const wordText = typeof item?.text === "string" ? item.text.trim() : "";
    if (!wordText) continue;
    if (text.length > 0) text += " ";
    const start = text.length;
    text += wordText;
    const end = text.length;
    spans.push({ start, end, word: item });
  }
  return { text, spans };
}

function trimMatchSpan(text, start, end) {
  let s = start;
  let e = end;
  while (s < e && /\s/.test(text[s])) s += 1;
  while (e > s && /\s/.test(text[e - 1])) e -= 1;
  return s < e ? [s, e] : null;
}

function overlappingWords(spans, matchStart, matchEnd) {
  const matched = [];
  for (const span of spans) {
    if (span.end <= matchStart) continue;
    if (span.start >= matchEnd) break;
    matched.push(span.word);
  }
  return matched;
}

function termToRegex(term) {
  const parts = term.trim().split(/\s+/).filter(Boolean).map(escapeRegExp);
  if (parts.length === 0) return null;
  return new RegExp(parts.join("\\s+"), "gi");
}

// OCR word boxes can end a few pixels inside the glyphs' left and right edges
// (5 px at 44 px Helvetica), so widen each box by a share of its height first.
const INK_MARGIN = 0.15;

function clampAndPadBox(bbox, pad, imageWidth, imageHeight) {
  if (!bbox) return null;
  const side = pad + INK_MARGIN * (bbox.y1 - bbox.y0);
  const x0 = Math.max(0, Math.floor(bbox.x0 - side));
  const y0 = Math.max(0, Math.floor(bbox.y0 - pad));
  const x1 = Math.min(imageWidth, Math.ceil(bbox.x1 + side));
  const y1 = Math.min(imageHeight, Math.ceil(bbox.y1 + pad));
  const width = x1 - x0;
  const height = y1 - y0;
  if (width <= 0 || height <= 0) return null;
  return { x: x0, y: y0, width, height };
}

function boxContains(outer, inner) {
  return (
    outer.x <= inner.x &&
    outer.y <= inner.y &&
    outer.x + outer.width >= inner.x + inner.width &&
    outer.y + outer.height >= inner.y + inner.height
  );
}

function deduplicateBoxes(boxes) {
  const byAreaDesc = [...boxes].sort(
    (a, b) => b.width * b.height - a.width * a.height || a.y - b.y || a.x - b.x,
  );
  const kept = [];
  for (const box of byAreaDesc) {
    if (kept.some((existing) => boxContains(existing, box))) continue;
    kept.push(box);
  }
  kept.sort((a, b) => a.y - b.y || a.x - b.x);
  return kept;
}

function groupWordsByLineAndUnion(words) {
  const byLine = new Map();
  for (const word of words) {
    const key = word.lineIndex ?? 0;
    let group = byLine.get(key);
    if (!group) {
      group = [];
      byLine.set(key, group);
    }
    group.push(word.bbox);
  }
  const boxes = [];
  for (const group of byLine.values()) {
    const union = unionBboxes(group);
    if (union) boxes.push(union);
  }
  return boxes;
}

// Words closer than this share one printed token: OCR split it, or dropped
// the dot inside it ("jordan" "lee@example.com"). Measured word spaces run
// from 0.27 of the line height (serif) to 0.95 (monospace); splits from
// -1.8 to 0.17.
const GLUE_GAP = 0.2;
const GLUE_TEXT = /^[\w.+-]+$/;

// Add the words glued to each end of the matched run on every line it touches.
function glueTightWords(hitWords, lineWords, lines) {
  const runs = new Map();
  for (const word of hitWords) {
    const run = runs.get(word.lineIndex);
    if (!run) runs.set(word.lineIndex, { lo: word.wordIndex, hi: word.wordIndex });
    else {
      run.lo = Math.min(run.lo, word.wordIndex);
      run.hi = Math.max(run.hi, word.wordIndex);
    }
  }
  const glued = [...hitWords];
  for (const [lineIndex, run] of runs) {
    const words = lineWords[lineIndex];
    const box = lines[lineIndex].bbox ?? unionBboxes(words.map((word) => word.bbox));
    const limit = GLUE_GAP * (box ? box.y1 - box.y0 : 0);
    // `added` is the neighbor being glued on; the matched word may hold an @.
    const tight = (left, right, added) => right.bbox.x0 - left.bbox.x1 < limit && GLUE_TEXT.test(added.text);
    for (let i = run.lo; i > 0 && tight(words[i - 1], words[i], words[i - 1]); i--) glued.push(words[i - 1]);
    for (let i = run.hi; i < words.length - 1 && tight(words[i], words[i + 1], words[i + 1]); i++) glued.push(words[i + 1]);
  }
  return glued;
}

export function computeRedactionBoxes(lines, normalizedTerms, { width, height, pad }) {
  const rawBoxes = [];

  // 1. Automatic PII detection with the shared matcher in formats.js, run once
  // over the page so a match can cross a stray space or a line wrap. Each match
  // masks the union of its words on every line it touches, plus words glued to
  // them. Lines with a match but no word boxes are masked whole.
  const piiLines = maskedLines(lines);
  if (piiLines.length > 0) {
    let pageText = "";
    const pageWordSpans = [];
    const lineWords = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];
      if (lineIndex > 0) pageText += "\n";
      const words = (Array.isArray(line.words) ? line.words : [])
        .filter((w) => w?.bbox && typeof w.text === "string" && w.text.trim())
        .map((w, wordIndex) => ({ ...w, text: w.text.trim(), lineIndex, wordIndex }));
      lineWords.push(words);
      if (words.length > 0) {
        for (const word of words) {
          if (word.wordIndex > 0) pageText += " ";
          const start = pageText.length;
          pageText += word.text;
          pageWordSpans.push({ start, end: pageText.length, word });
        }
      } else if (line.text) {
        pageText += line.text.trim();
      }
    }

    const covered = new Set();
    for (const [matchStart, matchEnd] of privateSpans(pageText)) {
      const span = trimMatchSpan(pageText, matchStart, matchEnd);
      if (!span) continue;
      const hitWords = glueTightWords(overlappingWords(pageWordSpans, span[0], span[1]), lineWords, lines);
      for (const box of groupWordsByLineAndUnion(hitWords)) rawBoxes.push(box);
      for (const hit of hitWords) covered.add(lines[hit.lineIndex]);
    }

    for (const line of piiLines) {
      if (!covered.has(line) && line.bbox) rawBoxes.push(line.bbox);
    }
  }

  // 2. Custom terms (case-insensitive single-word or multi-word consecutive phrases).
  if (normalizedTerms.length > 0) {
    const allIndexedWords = [];
    const wordlessLines = [];
    for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
      const line = lines[lineIndex];
      const words = Array.isArray(line.words) ? line.words.filter((w) => w?.bbox) : [];
      if (words.length > 0) {
        for (const word of words) {
          allIndexedWords.push({ ...word, lineIndex });
        }
      } else if (line.text && line.bbox) {
        wordlessLines.push(line);
      }
    }

    const { text: pageWordsText, spans: pageSpans } = buildWordSpanMap(allIndexedWords);

    for (const term of normalizedTerms) {
      const re = termToRegex(term);
      if (!re) continue;

      if (pageSpans.length > 0) {
        let match;
        while ((match = re.exec(pageWordsText)) !== null) {
          if (match[0].length === 0) {
            re.lastIndex += 1;
            continue;
          }
          const span = trimMatchSpan(pageWordsText, match.index, match.index + match[0].length);
          if (!span) continue;
          const hitWords = overlappingWords(pageSpans, span[0], span[1]);
          for (const box of groupWordsByLineAndUnion(hitWords)) {
            rawBoxes.push(box);
          }
        }
      }

      for (const line of wordlessLines) {
        re.lastIndex = 0;
        if (re.test(line.text)) {
          rawBoxes.push(line.bbox);
        }
      }
    }
  }

  const padded = [];
  for (const rawBox of rawBoxes) {
    const box = clampAndPadBox(rawBox, pad, width, height);
    if (box) padded.push(box);
  }
  return deduplicateBoxes(padded);
}

function buildRedactionSvg(width, height, boxes, color) {
  const rects = boxes
    .map(
      (box) =>
        `<rect x="${box.x}" y="${box.y}" width="${box.width}" height="${box.height}" fill="${color}"/>`,
    )
    .join("");
  return Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${rects}</svg>`,
    "utf8",
  );
}

async function renderRedactedPng(basePngBuffer, width, height, boxes, color) {
  let pipeline = sharp(basePngBuffer).flatten({ background: "#ffffff" });
  if (boxes.length > 0) {
    const overlay = buildRedactionSvg(width, height, boxes, color);
    pipeline = pipeline.composite([{ input: overlay, top: 0, left: 0 }]);
  }
  return await pipeline.png({ compressionLevel: 6 }).toBuffer();
}

async function encodeFlattenedPdf(pagePngBuffers) {
  const pdfDoc = await PDFDocument.create({ updateMetadata: false });
  for (const pngBuffer of pagePngBuffers) {
    const embedded = await pdfDoc.embedPng(pngBuffer);
    const page = pdfDoc.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: embedded.width,
      height: embedded.height,
    });
  }
  delete pdfDoc.context.trailerInfo.Info;
  const pdfBytes = await pdfDoc.save({ updateFieldAppearances: false });
  return Buffer.from(pdfBytes.buffer, pdfBytes.byteOffset, pdfBytes.byteLength);
}

export async function extractText({
  inputPath,
  outputPath,
  offline = false,
  overwrite = false,
  signal,
  onProgress,
} = {}) {
  signal?.throwIfAborted();
  const absInput = await ensureReadableFile(inputPath);
  if (typeof outputPath === "string" && outputPath.trim()) {
    await assertOutputPathAllowed(outputPath, { overwrite, inputPaths: [absInput] });
  }
  const ext = extname(absInput).toLowerCase();

  let text = "";
  let pageCount = 1;
  let lines = [];
  let cachedModel = false;

  if (TEXT_EXTENSIONS.has(ext)) {
    const raw = await readFile(absInput, "utf8");
    text = raw.replace(/\r\n/g, "\n").trimEnd();
    lines = buildPlainTextLines(text);
    pageCount = 1;
    cachedModel = false;
  } else if (ext === ".pdf") {
    const rasterized = await rasterizePdfWithPdftoppm(absInput, { signal });
    if (rasterized.available) {
      try {
        const result = await withOcrWorker({ offline, signal, onProgress }, async ({ cachedModel: cached, recognize }) => {
          const pageTexts = [];
          const allLines = [];
          for (const pagePath of rasterized.pagePaths) {
            signal?.throwIfAborted();
            const { buffer } = await loadImageAsPng(pagePath);
            const pageOcr = await recognize(buffer);
            pageTexts.push(pageOcr.text);
            allLines.push(...pageOcr.lines);
          }
          return {
            text: pageTexts.join("\n\n").trim(),
            pageCount: rasterized.pagePaths.length,
            lines: allLines,
            cachedModel: cached,
          };
        });
        ({ text, pageCount, lines, cachedModel } = result);
      } finally {
        await rm(rasterized.dir, { recursive: true, force: true }).catch(() => {});
      }
    } else {
      const fallback = await extractPdfTextFallback(absInput);
      if (!fallback) {
        throw unsupportedError(
          "PDF OCR requires `pdftoppm` (Poppler) on PATH to rasterize PDF pages, and no readable text layer was found in this PDF.",
          "Install Poppler (`brew install poppler` or `apt install poppler-utils`) or convert PDF pages to PNG/JPEG images first.",
          { path: absInput },
        );
      }
      text = fallback.text;
      pageCount = fallback.pageCount;
      lines = fallback.lines;
      cachedModel = false;
    }
  } else {
    const { buffer } = await loadImageAsPng(absInput, { allowRawBmpForOcr: true });
    const result = await withOcrWorker({ offline, signal, onProgress }, async ({ cachedModel: cached, recognize }) => {
      const ocr = await recognize(buffer);
      return {
        text: ocr.text,
        pageCount: 1,
        lines: ocr.lines,
        cachedModel: cached,
      };
    });
    ({ text, pageCount, lines, cachedModel } = result);
  }

  let resolvedOut = null;
  if (typeof outputPath === "string" && outputPath.trim()) {
    const outContent = text.endsWith("\n") ? text : `${text}\n`;
    resolvedOut = await writeOutputFile(outputPath, Buffer.from(outContent, "utf8"), {
      overwrite,
      inputPaths: [absInput],
    });
  }

  const lineCount = lines.length;
  const wordCount = lines.reduce((sum, line) => sum + (line.words?.length ?? 0), 0);

  return {
    tool: "ocr",
    inputPath: absInput,
    outputPath: resolvedOut || null,
    text,
    pageCount,
    lineCount,
    wordCount,
    lines,
    cachedModel,
  };
}

export async function redact({
  inputPath,
  text,
  outputPath,
  terms = [],
  color = "#000000",
  pad = 4,
  offline = false,
  overwrite = false,
  signal,
  onProgress,
} = {}) {
  signal?.throwIfAborted();

  const normalizedColor = validateColor(color);
  const padding = validatePad(pad);
  const normalizedTerms = normalizeTerms(terms);

  const hasText = typeof text === "string";
  const hasFile = typeof inputPath === "string" && inputPath.trim().length > 0;

  if (!hasText && !hasFile) {
    throw inputError(
      "Provide either inputPath or text to redact.",
      "Pass a local image/text file path via inputPath or a raw string via text.",
    );
  }
  if (hasText && hasFile) {
    throw inputError(
      "Provide either inputPath or text, not both.",
      "Use text for raw string redaction or inputPath for file redaction.",
    );
  }

  // Mode A: Plain text (direct string or text file)
  if (hasText) {
    const { redactedText, maskCount } = redactPlainText(text, normalizedTerms);
    const outBuf = Buffer.from(redactedText, "utf8");
    let resolvedOut = null;
    if (typeof outputPath === "string" && outputPath.trim()) {
      resolvedOut = await writeOutputFile(outputPath, outBuf, { overwrite });
    }
    return {
      tool: "redact",
      mode: "text",
      inputPath: null,
      path: resolvedOut || null,
      redactedText,
      maskCount,
      customTerms: normalizedTerms,
      bytes: outBuf.length,
      sha256: sha256(outBuf),
    };
  }

  const absInput = await ensureReadableFile(inputPath);
  if (typeof outputPath === "string" && outputPath.trim()) {
    await assertOutputPathAllowed(outputPath, { overwrite, inputPaths: [absInput] });
  }
  const ext = extname(absInput).toLowerCase();

  if (TEXT_EXTENSIONS.has(ext)) {
    const rawText = await readFile(absInput, "utf8");
    const { redactedText, maskCount } = redactPlainText(rawText, normalizedTerms);
    const outBuf = Buffer.from(redactedText, "utf8");
    let resolvedOut = null;
    if (typeof outputPath === "string" && outputPath.trim()) {
      resolvedOut = await writeOutputFile(outputPath, outBuf, { overwrite, inputPaths: [absInput] });
    }
    return {
      tool: "redact",
      mode: "text",
      inputPath: absInput,
      path: resolvedOut || null,
      redactedText,
      maskCount,
      customTerms: normalizedTerms,
      bytes: outBuf.length,
      sha256: sha256(outBuf),
    };
  }

  // Mode B (PDF): Rasterize every page via pdftoppm so output is strictly flattened.
  if (ext === ".pdf") {
    const rasterized = await rasterizePdfWithPdftoppm(absInput, { signal });
    if (!rasterized.available) {
      throw unsupportedError(
        "PDF redaction requires `pdftoppm` (Poppler) on PATH to rasterize pages before applying flattened masks.",
        "Install Poppler (`brew install poppler` or `apt install poppler-utils`) or convert pages to PNG/JPEG images first.",
        { path: absInput },
      );
    }

    try {
      const pageCount = rasterized.pagePaths.length;
      const defaultExt = pageCount > 1 ? "pdf" : "png";
      const outPath = resolveOutputPath(absInput, outputPath, defaultExt, "-redacted");
      const isPdfOut = outPath.toLowerCase().endsWith(".pdf");
      if (pageCount > 1 && !isPdfOut) {
        throw inputError(
          `Multi-page PDF (${pageCount} pages) requires a .pdf outputPath.`,
          "Use an outputPath ending in .pdf so all flattened redacted pages are saved.",
          { path: absInput, outputPath: outPath, pageCount },
        );
      }

      const { pagePngs, allBoxes, firstWidth, firstHeight, cachedModel } = await withOcrWorker(
        { offline, signal, onProgress },
        async ({ cachedModel: cached, recognize }) => {
          const renderedPages = [];
          const collectedBoxes = [];
          let w0 = 0;
          let h0 = 0;

          for (let pageIdx = 0; pageIdx < rasterized.pagePaths.length; pageIdx++) {
            signal?.throwIfAborted();
            const { buffer, width, height } = await loadImageAsPng(rasterized.pagePaths[pageIdx]);
            if (pageIdx === 0) {
              w0 = width;
              h0 = height;
            }
            const ocr = await recognize(buffer);
            const pageBoxes = computeRedactionBoxes(ocr.lines, normalizedTerms, {
              width,
              height,
              pad: padding,
            });
            const redactedPng = await renderRedactedPng(
              buffer,
              width,
              height,
              pageBoxes,
              normalizedColor,
            );
            renderedPages.push(redactedPng);
            for (const box of pageBoxes) {
              collectedBoxes.push(pageCount > 1 ? { ...box, page: pageIdx + 1 } : box);
            }
          }

          return {
            pagePngs: renderedPages,
            allBoxes: collectedBoxes,
            firstWidth: w0,
            firstHeight: h0,
            cachedModel: cached,
          };
        },
      );

      const outBuf = isPdfOut ? await encodeFlattenedPdf(pagePngs) : pagePngs[0];
      const savedPath = await writeOutputFile(outPath, outBuf, { overwrite, inputPaths: [absInput] });

      return {
        tool: "redact",
        mode: isPdfOut ? "pdf" : "image",
        inputPath: absInput,
        path: savedPath,
        width: firstWidth,
        height: firstHeight,
        pageCount,
        maskCount: allBoxes.length,
        boxes: allBoxes,
        metadataStripped: true,
        bytes: outBuf.length,
        sha256: sha256(outBuf),
        cachedModel,
      };
    } finally {
      await rm(rasterized.dir, { recursive: true, force: true }).catch(() => {});
    }
  }

  // Mode B (Image): Auto-orient, OCR, compute PII + custom term boxes, composite solid SVG masks, strip metadata.
  const { buffer: basePng, width, height } = await loadImageAsPng(absInput);

  const { lines, cachedModel } = await withOcrWorker(
    { offline, signal, onProgress },
    async ({ cachedModel: cached, recognize }) => {
      const ocr = await recognize(basePng);
      return { lines: ocr.lines, cachedModel: cached };
    },
  );

  const boxes = computeRedactionBoxes(lines, normalizedTerms, {
    width,
    height,
    pad: padding,
  });

  const redactedPng = await renderRedactedPng(basePng, width, height, boxes, normalizedColor);
  const outPath = resolveOutputPath(absInput, outputPath, "png", "-redacted");
  const isPdfOut = outPath.toLowerCase().endsWith(".pdf");
  const outBuf = isPdfOut ? await encodeFlattenedPdf([redactedPng]) : redactedPng;
  const savedPath = await writeOutputFile(outPath, outBuf, { overwrite, inputPaths: [absInput] });

  return {
    tool: "redact",
    mode: isPdfOut ? "pdf" : "image",
    inputPath: absInput,
    path: savedPath,
    width,
    height,
    pageCount: 1,
    maskCount: boxes.length,
    boxes,
    metadataStripped: true,
    bytes: outBuf.length,
    sha256: sha256(outBuf),
    cachedModel,
  };
}
