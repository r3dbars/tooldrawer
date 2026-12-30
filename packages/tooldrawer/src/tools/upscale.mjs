import { availableParallelism } from "node:os";
import { stat } from "node:fs/promises";
import ort from "../core/ort.mjs";
import { step as stageStep } from "../core/stage.mjs";
import sharp from "sharp";
import { fetchAsset } from "../core/assets.mjs";
import { inputError } from "../core/errors.mjs";
import { IMAGE_TYPES, imageError } from "../core/image-error.mjs";
import { heifDisplaySize, shouldDecodeHevc } from "../shared/heif.js";
import { openStillRgba, readImageHeader } from "../core/still-image.mjs";
import { assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile } from "../core/io.mjs";
import { PREPARE_TARGETS } from "../core/prepare.mjs";
import { fastRoutes, openFast } from "../core/upscale-fast.mjs";
import { keepColor, realUpscale, tilePlan, UPSCALE_SCALE } from "../shared/real-upscale.js";

const MAX_PIXELS = 600000;

function checkSize({ width, height }) {
  if (Math.max(width, height) > 1024 || width * height > MAX_PIXELS) {
    throw inputError(
      `This image is ${width} × ${height} px. Choose a single still image up to 1,024 pixels per side and 600,000 pixels total.`,
      "Crop or resize the original to fit both limits, then try the smaller copy.",
    );
  }
}

async function readImage(path, signal) {
  if ((await stat(path)).size > 12e6) throw inputError("Choose an image up to 12 MB.", "Export a smaller JPEG or crop the original first.");
  const peek = await readImageHeader(path, 512 * 1024);
  const heif = heifDisplaySize(peek);
  if (heif || shouldDecodeHevc(peek, { name: path })) {
    if (heif) checkSize(heif);
    const opened = await openStillRgba(path, { signal, limitInputPixels: MAX_PIXELS });
    checkSize(opened);
    const { data, width, height } = opened;
    for (let k = 0; k < data.length; k += 4) if (!data[k + 3]) data.fill(0, k, k + 3);
    return { rgb: data, width, height };
  }
  const image = sharp(path, { limitInputPixels: MAX_PIXELS, failOn: "error" });
  // Read the size without the pixel limit so the error can name it. This decodes nothing.
  const meta = await sharp(path, { limitInputPixels: false }).metadata();
  // sharp reports AVIF as heif too.
  if (!["jpeg", "png", "webp", "tiff", "heif", "gif"].includes(meta.format)) {
    throw inputError(`Image Upscaler cannot read ${meta.format.toUpperCase()} files.`, IMAGE_TYPES);
  }
  if (meta.pages > 1) {
    throw inputError(`This file holds ${meta.pages} images or animation frames.`, "Choose a single still image.");
  }
  checkSize(meta.autoOrient);
  const { data, info } = await image.autoOrient().toColourspace("srgb").ensureAlpha().raw()
    .toBuffer({ resolveWithObject: true });
  // Canvas discards hidden color. Keep it out of neighboring detail here too.
  for (let k = 0; k < data.length; k += 4) if (!data[k + 3]) data.fill(0, k, k + 3);
  return { rgb: data, width: info.width, height: info.height };
}

// Enlarge 4× with output pixel 4x+1.5 centered on input pixel x, like the
// model's tiles and the browser canvas. sharp's resize lands half an output
// pixel down and right, which blurs the blend and offsets color from detail.
// Copy the edge outward first so the border does not fade into the background.
export async function enlargeBase({ rgb, width, height }) {
  const pad = 2, scale = UPSCALE_SCALE, wide = width + 2 * pad, w = width * scale, h = height * scale;
  const padded = await sharp(rgb, { raw: { width, height, channels: 4 } })
    .extend({ top: pad, bottom: pad, left: pad, right: pad, extendWith: "copy" }).raw().toBuffer();
  const big = await sharp(padded, { raw: { width: wide, height: height + 2 * pad, channels: 4 } })
    .affine([[scale, 0], [0, scale]], { interpolator: "bicubic", odx: 1.5, ody: 1.5 }).raw().toBuffer();
  // Each cropped row moves toward the start, leaving unread rows intact.
  // Reuse the padded buffer to avoid a second 16 MiB image at 512 × 512.
  const rowBytes = w * 4, stride = wide * scale * 4, inset = scale * pad;
  for (let y = 0; y < h; y++) {
    const start = (y + inset) * stride + inset * 4;
    big.copyWithin(y * rowBytes, start, start + rowBytes);
  }
  return big.subarray(0, h * rowBytes);
}

// The model's own enlargement, by the fastest route this computer can be trusted with.
export async function enlargeDetail(source, model, { signal, onProgress, routes = fastRoutes(), openRoute = openFast } = {}) {
  // A 512px square otherwise processes four overlapping 290px tiles.
  // Bound a single pass to 512² and retain the smaller tiles for large photos.
  const onePass = Math.max(source.width, source.height) <= 512
    ? size => tilePlan(size, 512) : tilePlan;
  const enlarge = async (session, plan) => {
    try {
      signal?.throwIfAborted();
      return await stageStep("model_infer", () => realUpscale(source, ort, session, (tile, total) => {
        signal?.throwIfAborted();
        onProgress?.({ stage: "inference", message: "Enlarging image", progress: (tile - 1) / total });
      }, plan));
    } finally {
      await session.release();
    }
  };
  for (const route of routes) {
    try {
      // Core ML is quicker with the small tiles, overlap and all.
      return await enlarge(await stageStep("model_session", () => openRoute(route, model)), route === "coreml" ? tilePlan : onePass);
    } catch {
      // The next route does the whole photo again, unless the person stopped it.
      signal?.throwIfAborted();
    }
  }
  const options = { executionProviders: ["cpu"], logSeverityLevel: 3 };
  // On small Mac VMs, workers spinning between convolutions compete with
  // the threads still doing useful work. Let idle workers sleep instead.
  const cores = availableParallelism();
  if (process.platform === "darwin" && cores <= 4) {
    options.intraOpNumThreads = cores;
    options.extra = { session: { intra_op: { allow_spinning: "0" } } };
  }
  return enlarge(await stageStep("model_session", () => ort.InferenceSession.create(model, options)), onePass);
}

export async function upscale({
  inputPath, outputPath, width, detail = 50, offline = false, overwrite = false, signal, onProgress,
} = {}) {
  signal?.throwIfAborted();
  if (!Number.isInteger(detail) || detail < 0 || detail > 100) throw inputError("Detail must be an integer from 0 to 100.");
  const input = await ensureReadableFile(inputPath);
  const path = await assertOutputPathAllowed(resolveOutputPath(input, outputPath, "png", "-upscaled"), { overwrite, inputPaths: [input] });
  const source = await stageStep("input_read", async () => {
    try {
      return await readImage(input, signal);
    } catch (err) {
      signal?.throwIfAborted();
      throw imageError(err);
    }
  });
  const w = source.width * UPSCALE_SCALE, h = source.height * UPSCALE_SCALE;
  if (width === undefined) width = w;
  if (Number.isInteger(width) && width > w) {
    throw inputError(`This picture is ${source.width} px wide, so ${w} px is the widest it can go.`,
      `Use a width of ${w} or less, or leave it out for the full ${UPSCALE_SCALE}×.`);
  }
  if (!Number.isInteger(width) || width < 1) throw inputError(`Width must be an integer from 1 to ${w}.`);
  const height = Math.max(1, Math.round(width * h / w));
  const [key, file] = PREPARE_TARGETS.upscale;
  const asset = await fetchAsset(key, file, { offline, onProgress, signal });
  signal?.throwIfAborted();
  const rgb = keepColor(source, await enlargeDetail(source, asset.bytes, { signal, onProgress }));
  signal?.throwIfAborted();
  const base = await enlargeBase(source);
  const rgba = new Uint8ClampedArray(base.buffer, base.byteOffset, base.byteLength);
  // Match the panel's Detail slider: mix model RGB over the smooth base, less where the photo is see-through.
  const strength = detail / 100;
  for (let k = 0, i = 0; k < rgba.length; k += 4, i += 3) {
    const r = rgba[k], g = rgba[k + 1], b = rgba[k + 2], a = rgba[k + 3], weight = strength * a / 255;
    rgba[k] = r + weight * (rgb[i] - r);
    rgba[k + 1] = g + weight * (rgb[i + 1] - g);
    rgba[k + 2] = b + weight * (rgb[i + 2] - b);
  }
  const image = sharp(base, { raw: { width: w, height: h, channels: 4 } });
  if (width !== w) image.resize(width, height, { fit: "fill" });
  const png = await image.png().toBuffer();
  signal?.throwIfAborted();
  await writeOutputFile(path, png, { overwrite, inputPaths: [input], signal });
  return { tool: "upscale", inputPath: input, path, width, height, detail, bytes: png.length, sha256: sha256(png) };
}
