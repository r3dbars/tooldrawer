import { openAsBlob } from "node:fs";
import { readFile } from "node:fs/promises";
import sharp from "sharp";
import { parseHevcStill, shouldDecodeHevc } from "../shared/heif.js";
import { incompleteImage } from "../shared/image-copy.js";
import { corruptInput } from "./errors.mjs";
import { imageError } from "./image-error.mjs";
import { readHeicRgba } from "./heic-read.mjs";

export async function readImageHeader(path, n = 64) {
  try {
    const file = await openAsBlob(path);
    const bytes = await file.slice(0, n).arrayBuffer();
    const kind = await incompleteImage(file, new DataView(bytes, 0, Math.min(12, bytes.byteLength)));
    if (kind) throw corruptInput(`This ${kind} is incomplete.`, "Wait for the copy or download to finish, then use the complete file.");
    return Buffer.from(bytes);
  } catch (err) {
    throw imageError(err);
  }
}

// Center enlarged pixels like canvas and the upscaler's tiles. A half-pixel
// shift can close a clear hole or offset the smooth base from the detail.
export async function enlargeRgba(image, { width, height }, w, h) {
  const sx = w / width, sy = h / height, pad = 2;
  // Limit the scaled border to 252 pixels per axis for tiny cutouts. An
  // odd first scale keeps each source pixel centered on an output pixel.
  const maxScale = 63;
  if (Math.max(sx, sy) > maxScale) {
    const mid = await enlargeRgba(image, { width, height }, width * maxScale, height * maxScale);
    return enlargeRgba(sharp(mid.data, { raw: mid.info }), mid.info, w, h);
  }
  const padded = await image.extend({ top: pad, bottom: pad, left: pad, right: pad, extendWith: "copy" })
    .raw().toBuffer({ resolveWithObject: true });
  const { data, info } = await sharp(padded.data, { raw: padded.info })
    .affine([[sx, 0], [0, sy]], {
      interpolator: "bicubic", idx: -pad, idy: -pad, odx: (sx - 1) / 2, ody: (sy - 1) / 2,
    }).raw().toBuffer({ resolveWithObject: true });
  // The offsets put the picture at the top left. Pack each row in place.
  for (let y = 1; y < h; y++) {
    const start = y * info.width * 4;
    data.copyWithin(y * w * 4, start, start + w * 4);
  }
  const out = data.subarray(0, w * h * 4);
  // Bicubic interpolation can leave neighboring colors at zero alpha.
  for (let k = 0; k < out.length; k += 4) if (!out[k + 3]) out[k] = out[k + 1] = out[k + 2] = 0;
  return { data: out, info: { width: w, height: h, channels: 4 } };
}

export async function openStillRgba(path, { failOn = "error", limitInputPixels, autoOrient = true, signal } = {}) {
  try {
    const peek = await readImageHeader(path);
    if (shouldDecodeHevc(peek, { name: path })) {
      const still = parseHevcStill(await readFile(path));
      if (still) return await readHeicRgba(still, { signal, limitInputPixels });
    }
    let image = sharp(path, { failOn, limitInputPixels });
    if (autoOrient) image = image.rotate();
    const decoded = await image.toColorspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: decoded.data, width: decoded.info.width, height: decoded.info.height, info: decoded.info };
  } catch (err) {
    signal?.throwIfAborted();
    throw imageError(err);
  }
}
