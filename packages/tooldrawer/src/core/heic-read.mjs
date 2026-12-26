import { spawn } from "node:child_process";
import sharp from "sharp";
import { annexB, sizeAfter } from "../shared/heif.js";
import { inputError, unsupportedError } from "./errors.mjs";

export function ffmpegHevcError(err, path) {
  if (err?.code === "ENOENT") {
    return unsupportedError(
      "HEIC photos need ffmpeg on this machine.",
      "Install ffmpeg (for example `brew install ffmpeg` on macOS) and try again.",
      { path },
    );
  }
  return inputError(
    "Could not decode this HEIC photo.",
    "Export it as JPEG, or check that ffmpeg on this machine can decode HEVC.",
    { path },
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

export async function readHeicRgba(still, { path, signal, limitInputPixels } = {}) {
  const shown = sizeAfter(still.width, still.height, still.transforms);
  if (limitInputPixels && shown.width * shown.height > limitInputPixels) {
    throw inputError(`This image is ${shown.width} × ${shown.height} px.`, "Choose a smaller photo.", { path });
  }
  if (shown.width * shown.height > 100e6) {
    throw inputError("This HEIC photo is too large to open.", "Export a smaller JPEG.", { path });
  }
  if (still.tiles.length > 64) {
    throw inputError("This HEIC photo has too many tiles to open.", "Export it as JPEG.", { path });
  }
  const layers = [];
  for (const tile of still.tiles) {
    const raw = annexB(tile.hvcC, tile.sample);
    if (!raw?.length) throw inputError("Could not decode this HEIC photo.", "Export it as JPEG.", { path });
    let png;
    try {
      png = await hevcToPng(raw, signal);
    } catch (err) {
      throw ffmpegHevcError(err, path);
    }
    layers.push({ input: png, left: tile.x, top: tile.y });
  }
  let image = still.tiles.length === 1 && still.tiles[0].x === 0 && still.tiles[0].y === 0
    ? sharp(layers[0].input)
    : sharp({
      create: { width: still.width, height: still.height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    }).composite(layers);
  for (const t of still.transforms) {
    if (t.type === "irot" && t.value) image = image.rotate((360 - t.value) % 360);
    if (t.type === "imir") image = t.value ? image.flip() : image.flop();
  }
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height, info };
}
