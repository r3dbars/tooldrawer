import { open, readFile } from "node:fs/promises";
import sharp from "sharp";
import { parseHevcStill, shouldDecodeHevc } from "../shared/heif.js";
import { imageError } from "./image-error.mjs";
import { readHeicRgba } from "./heic-read.mjs";

export async function readFileHead(path, n = 64) {
  const fh = await open(path, "r");
  try {
    const buf = Buffer.alloc(n);
    const { bytesRead } = await fh.read(buf, 0, n, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

export async function openStillRgba(path, { failOn = "error", limitInputPixels, autoOrient = true, signal } = {}) {
  const peek = await readFileHead(path);
  if (shouldDecodeHevc(peek, { name: path })) {
    const still = parseHevcStill(await readFile(path));
    if (still) return readHeicRgba(still, { path, signal, limitInputPixels });
  }
  try {
    let image = sharp(path, { failOn, limitInputPixels });
    if (autoOrient) image = image.rotate();
    const decoded = await image.toColorspace("srgb").ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data: decoded.data, width: decoded.info.width, height: decoded.info.height, info: decoded.info };
  } catch (err) {
    throw imageError(err, path);
  }
}
