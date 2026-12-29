import { spawn } from "node:child_process";
import sharp from "sharp";
import { annexB, sizeAfter } from "../shared/heif.js";
import { inputError, unsupportedError } from "./errors.mjs";

export function ffmpegHevcError(err) {
  if (err?.code === "ENOENT") {
    return unsupportedError(
      "HEIC photos need ffmpeg on this machine.",
      "Install ffmpeg (for example `brew install ffmpeg` on macOS) and try again.",
    );
  }
  return inputError(
    "Could not decode this HEIC photo.",
    "Export it as JPEG, or check that ffmpeg on this machine can decode HEVC.",
  );
}

function hevcToPng(annex, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn("ffmpeg", [
      "-hide_banner", "-v", "error",
      "-f", "hevc", "-i", "pipe:0",
      "-frames:v", "1", "-an", "-map_metadata", "-1",
      "-f", "image2pipe", "-vcodec", "png", "pipe:1",
    ], { stdio: ["pipe", "pipe", "pipe"], signal });
    const out = [], err = [];
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0 && out.length) resolve(Buffer.concat(out));
      else reject(Object.assign(new Error(Buffer.concat(err).toString("utf8").trim() || "ffmpeg stopped"), { ffmpeg: true }));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(annex);
  });
}

export async function readHeicRgba(still, { signal, limitInputPixels } = {}) {
  const shown = sizeAfter(still.width, still.height, still.transforms);
  if (limitInputPixels && shown.width * shown.height > limitInputPixels) {
    throw inputError(`This image is ${shown.width} × ${shown.height} px.`, "Choose a smaller photo.");
  }
  // The complete grid must fit in memory before its clean aperture is cut out.
  if (still.width * still.height > 100e6 || shown.width * shown.height > 100e6) {
    throw inputError("This HEIC photo is too large to open.", "Export a smaller JPEG.");
  }
  const layers = [];
  for (const tile of still.tiles) {
    const raw = annexB(tile.hvcC, tile.sample);
    if (!raw?.length) throw inputError("Could not decode this HEIC photo.", "Export it as JPEG.");
    let png;
    try {
      png = await hevcToPng(raw, signal);
    } catch (err) {
      signal?.throwIfAborted();
      throw ffmpegHevcError(err);
    }
    layers.push({ input: png, left: tile.x, top: tile.y });
  }
  const pixels = (image) => image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let out = await pixels(still.tiles.length === 1 && still.tiles[0].x === 0 && still.tiles[0].y === 0
    ? sharp(layers[0].input)
    : sharp({
      create: { width: still.width, height: still.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).composite(layers));
  // sharp turns and flips a picture before it adds the tiles, whatever order they
  // are called in, so each step starts from the finished pixels of the last one.
  for (const t of still.transforms) {
    if (t.type === "irot" && !t.value) continue;
    signal?.throwIfAborted();
    const { width, height, channels } = out.info;
    const image = sharp(out.data, { raw: { width, height, channels } });
    out = await pixels(t.type === "clap" ? image.extract({ left: t.left, top: t.top, width: t.width, height: t.height })
      : t.type === "irot" ? image.rotate((360 - t.value) % 360) : t.value ? image.flop() : image.flip());
  }
  const { data, info } = out;
  return { data, width: info.width, height: info.height, info };
}
