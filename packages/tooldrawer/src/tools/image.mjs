// Image conversion, resizing, metadata removal and inspection with sharp.
// No model, no network. Input bytes are read once and never leave the machine.
import { readFile } from "node:fs/promises";
import { extname, resolve } from "node:path";
import sharp from "sharp";
import { inputError, unsupportedError } from "../core/errors.mjs";
import { atomicWriteFile, ensureReadableFile, resolveOutputPath, sha256 } from "../core/io.mjs";

export const IMAGE_FORMATS = Object.freeze(["jpeg", "png", "webp", "avif", "tiff", "gif"]);
export const IMAGE_FITS = Object.freeze(["inside", "cover", "contain", "fill"]);
export const MAX_IMAGE_SIDE = 16384;

const FORMAT_ALIASES = new Map([
  ["jpg", "jpeg"], ["jpeg", "jpeg"], ["jpe", "jpeg"], ["png", "png"], ["webp", "webp"],
  ["avif", "avif"], ["tif", "tiff"], ["tiff", "tiff"], ["gif", "gif"],
]);
const EXTENSIONS = { jpeg: "jpg", png: "png", webp: "webp", avif: "avif", tiff: "tiff", gif: "gif" };
const ANIMATED_OUTPUTS = new Set(["gif", "webp"]);
const LOSSY = new Set(["jpeg", "webp", "avif", "tiff"]);
const DECODE_HINT = "Provide a JPEG, PNG, WebP, AVIF, TIFF, GIF or SVG image.";
const HEIC_HINT = "HEIC needs a codec this package does not bundle. Export the photo as JPEG first (on a Mac: Preview → File → Export) and use that file.";
const HEIC_BRANDS = /^ftyp(heic|heix|hevc|hevx|heim|heis|mif1|msf1)/;

function normalizeFormat(raw, label) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const key = String(raw).trim().toLowerCase().replace(/^\./, "");
  const format = FORMAT_ALIASES.get(key);
  if (!format) {
    throw inputError(`Unsupported ${label} "${raw}".`, `Choose one of: ${IMAGE_FORMATS.join(", ")}.`);
  }
  return format;
}

function formatFromPath(filePath) {
  if (typeof filePath !== "string" || !filePath.trim()) return undefined;
  const ext = extname(filePath).slice(1).toLowerCase();
  return ext ? FORMAT_ALIASES.get(ext) : undefined;
}

function checkSide(value, label) {
  if (value === undefined || value === null) return undefined;
  if (!Number.isInteger(value) || value < 1 || value > MAX_IMAGE_SIDE) {
    throw inputError(`${label} must be a whole number of pixels from 1 to ${MAX_IMAGE_SIDE}.`);
  }
  return value;
}

function parseColor(raw) {
  if (raw === undefined || raw === null || raw === "") return "#ffffff";
  const value = String(raw).trim().toLowerCase();
  if (value === "white") return "#ffffff";
  if (value === "black") return "#000000";
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/.test(value)) return value;
  throw inputError(`Invalid background "${raw}".`, 'Use "white", "black" or a hex color such as "#f4f4f4".');
}

// Reads which kinds of private detail an EXIF block holds without returning
// the values themselves, so a check never copies a location into a chat.
export function exifCategories(exif) {
  const found = new Set();
  if (!exif || exif.length < 14) return [];
  let base = 0;
  if (exif.toString("latin1", 0, 4) === "Exif") base = 6;
  const order = exif.toString("latin1", base, base + 2);
  const le = order === "II";
  if (!le && order !== "MM") return exif.length ? ["other"] : [];
  const u16 = (at) => (le ? exif.readUInt16LE(at) : exif.readUInt16BE(at));
  const u32 = (at) => (le ? exif.readUInt32LE(at) : exif.readUInt32BE(at));
  const tagKinds = new Map([
    [0x010f, "camera"], [0x0110, "camera"], [0xa431, "camera"], [0xa434, "camera"], [0xa433, "camera"],
    [0x0132, "capturedAt"], [0x9003, "capturedAt"], [0x9004, "capturedAt"],
    [0x013b, "author"], [0x8298, "author"], [0xa430, "author"], [0x9c9d, "author"],
    [0x0131, "software"], [0x010e, "description"], [0x9286, "description"], [0x9c9c, "description"],
  ]);
  const seen = new Set();
  const walk = (offset, depth) => {
    const at = base + offset;
    if (depth > 4 || seen.has(at) || at + 2 > exif.length) return;
    seen.add(at);
    const count = u16(at);
    for (let i = 0; i < count; i++) {
      const entry = at + 2 + i * 12;
      if (entry + 12 > exif.length) return;
      const tag = u16(entry);
      if (tag === 0x8825) {
        const gpsAt = base + u32(entry + 8);
        // A GPS block with only a version tag carries no location.
        if (gpsAt + 2 <= exif.length) {
          const gpsCount = u16(gpsAt);
          for (let j = 0; j < gpsCount; j++) {
            const gpsEntry = gpsAt + 2 + j * 12;
            if (gpsEntry + 2 <= exif.length && u16(gpsEntry) !== 0x0000) found.add("gps");
          }
        }
      } else if (tag === 0x8769) {
        walk(u32(entry + 8), depth + 1);
      } else if (tagKinds.has(tag)) {
        found.add(tagKinds.get(tag));
      }
    }
    if (depth === 0 && at + 2 + count * 12 + 4 <= exif.length) {
      const next = u32(at + 2 + count * 12);
      if (next) walk(next, depth + 1);
    }
  };
  try {
    walk(u32(base + 4), 0);
  } catch {
    found.add("other");
  }
  return [...found].sort();
}

function describeMetadata(meta) {
  const exifKinds = meta.exif ? exifCategories(meta.exif) : [];
  const blocks = [];
  if (meta.exif) blocks.push("exif");
  if (meta.xmp) blocks.push("xmp");
  if (meta.iptc) blocks.push("iptc");
  if (meta.icc) blocks.push("icc");
  if (Array.isArray(meta.comments) && meta.comments.length) blocks.push("comments");
  return {
    blocks,
    hasGps: exifKinds.includes("gps"),
    exifDetails: exifKinds,
  };
}

// A plain "unsupported" error for a HEIC photo sharp cannot decode, or null.
export function heicError(err, absInput, head) {
  const message = String(err?.message || err);
  if ((head && HEIC_BRANDS.test(head.toString("latin1", 4, 12))) || /heif|heic|not been built in/i.test(message))
    return unsupportedError("HEIC/HEIF photos cannot be decoded here.", HEIC_HINT, { path: absInput });
  return null;
}

async function decodeMetadata(buffer, absInput) {
  try {
    return await sharp(buffer, { failOn: "error" }).metadata();
  } catch (err) {
    const message = String(err?.message || err);
    const heic = heicError(err, absInput, buffer);
    if (heic) throw heic;
    throw inputError(`Could not read image: ${message}`, DECODE_HINT, { path: absInput });
  }
}

// Size as people see it: after EXIF rotation, and per frame for animations.
function displaySize(meta) {
  const frameHeight = meta.pages > 1 && meta.pageHeight ? meta.pageHeight : meta.height;
  const turned = (meta.orientation ?? 1) >= 5;
  return turned ? { width: frameHeight, height: meta.width } : { width: meta.width, height: frameHeight };
}

function emit(onProgress, stage, message, progress) {
  if (typeof onProgress === "function") onProgress({ stage, message, progress });
}

export async function imageInfo({ inputPath, signal, onProgress } = {}) {
  signal?.throwIfAborted();
  const absInput = await ensureReadableFile(inputPath);
  const buffer = await readFile(absInput);
  emit(onProgress, "read", "Reading image details", 0.5);
  const meta = await decodeMetadata(buffer, absInput);
  const size = displaySize(meta);
  const privacy = describeMetadata(meta);
  return {
    tool: "image-info",
    inputPath: absInput,
    format: meta.format,
    width: size.width,
    height: size.height,
    orientation: meta.orientation ?? 1,
    pages: meta.pages ?? 1,
    hasAlpha: Boolean(meta.hasAlpha),
    space: meta.space ?? null,
    density: meta.density ?? null,
    metadata: privacy.blocks,
    exifDetails: privacy.exifDetails,
    hasGps: privacy.hasGps,
    bytes: buffer.length,
    sha256: sha256(buffer),
  };
}

export async function convertImage({
  inputPath,
  outputPath,
  format,
  width,
  height,
  fit = "inside",
  enlarge = false,
  quality,
  background,
  keepMetadata = false,
  signal,
  onProgress,
} = {}) {
  signal?.throwIfAborted();
  const w = checkSide(width, "width");
  const h = checkSide(height, "height");
  if (!IMAGE_FITS.includes(fit)) {
    throw inputError(`Unsupported fit "${fit}".`, `Choose one of: ${IMAGE_FITS.join(", ")}.`);
  }
  if (fit !== "inside" && (!w || !h)) {
    throw inputError(`fit "${fit}" needs both width and height.`, 'Pass both sides, or use fit "inside" with one side.');
  }
  if (quality !== undefined && (!Number.isInteger(quality) || quality < 1 || quality > 100)) {
    throw inputError("quality must be a whole number from 1 to 100.");
  }

  const requested = normalizeFormat(format, "format");
  const fromPath = formatFromPath(outputPath);
  if (requested && fromPath && requested !== fromPath) {
    throw inputError(
      `Output path ends in .${extname(outputPath).slice(1)} but format is ${requested}.`,
      "Match the file extension to the format, or drop one of them.",
    );
  }
  if (outputPath && !requested && !fromPath && extname(outputPath)) {
    throw inputError(
      `Unsupported output extension "${extname(outputPath)}".`,
      `Use one of: ${Object.values(EXTENSIONS).join(", ")}, or pass format.`,
    );
  }
  const fill = parseColor(background);
  const absInput = await ensureReadableFile(inputPath);
  const buffer = await readFile(absInput);
  emit(onProgress, "decode", "Reading image", 0.1);
  const meta = await decodeMetadata(buffer, absInput);
  signal?.throwIfAborted();

  const target = requested ?? fromPath ?? (IMAGE_FORMATS.includes(meta.format) ? meta.format : "png");
  if (quality !== undefined && !LOSSY.has(target)) {
    throw inputError(`quality applies to jpeg, webp, avif and tiff, not ${target}.`);
  }

  const outPath = resolveOutputPath(absInput, outputPath, EXTENSIONS[target], "-converted");
  if (resolve(outPath) === absInput) {
    throw inputError(
      "The output path is the input file.",
      "Write to a new path so the original stays as it was until you have checked the copy.",
    );
  }

  const frames = meta.pages ?? 1;
  const animated = frames > 1 && ANIMATED_OUTPUTS.has(target);
  const original = displaySize(meta);
  const before = describeMetadata(meta);

  let pipeline = sharp(buffer, { failOn: "error", animated }).autoOrient();
  if (w || h) {
    pipeline = pipeline.resize({
      width: w,
      height: h,
      fit,
      withoutEnlargement: !enlarge,
      background: fit === "contain" && target !== "jpeg" ? { r: 0, g: 0, b: 0, alpha: 0 } : fill,
    });
  }
  if (target === "jpeg" && (meta.hasAlpha || fit === "contain")) {
    pipeline = pipeline.flatten({ background: fill });
  }
  if (keepMetadata) pipeline = pipeline.keepMetadata();

  const q = quality === undefined ? {} : { quality };
  switch (target) {
    case "jpeg": pipeline = pipeline.jpeg({ quality: 85, mozjpeg: true, ...q }); break;
    case "png": pipeline = pipeline.png({ compressionLevel: 9, adaptiveFiltering: true }); break;
    case "webp": pipeline = pipeline.webp({ quality: 82, ...q }); break;
    case "avif": pipeline = pipeline.avif({ quality: 55, ...q }); break;
    case "tiff": pipeline = pipeline.tiff({ compression: "lzw", ...q }); break;
    case "gif": pipeline = pipeline.gif(); break;
  }

  emit(onProgress, "encode", `Writing ${target.toUpperCase()}`, 0.5);
  let output;
  try {
    output = await pipeline.toBuffer();
  } catch (err) {
    throw inputError(`Could not convert image: ${err?.message || err}`, DECODE_HINT, { path: absInput });
  }
  signal?.throwIfAborted();

  // Check the encoded bytes, not the request, before reporting anything.
  const outMeta = await sharp(output, { animated }).metadata();
  const after = describeMetadata(outMeta);
  const leftover = after.blocks.filter((b) => b !== "icc");
  if (!keepMetadata && (leftover.length || after.hasGps)) {
    throw new Error(`Metadata removal failed: ${leftover.join(", ")} remained. Nothing was written.`);
  }

  await atomicWriteFile(outPath, output);
  emit(onProgress, "write", "Saved", 1);
  const outHeight = animated && outMeta.pageHeight ? outMeta.pageHeight : outMeta.height;
  return {
    tool: "convert-image",
    inputPath: absInput,
    path: outPath,
    format: outMeta.format,
    width: outMeta.width,
    height: outHeight,
    originalFormat: meta.format,
    originalWidth: original.width,
    originalHeight: original.height,
    resized: outMeta.width !== original.width || outHeight !== original.height,
    frames: animated ? (outMeta.pages ?? frames) : 1,
    framesDropped: animated ? 0 : frames - 1,
    metadataStripped: !keepMetadata,
    removedMetadata: keepMetadata ? [] : before.blocks.filter((b) => !after.blocks.includes(b)),
    removedGps: !keepMetadata && before.hasGps,
    keptMetadata: after.blocks,
    originalBytes: buffer.length,
    bytes: output.length,
    sha256: sha256(output),
  };
}
