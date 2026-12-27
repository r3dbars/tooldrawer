// Place a transparent cutout on a saved background, entirely offline.
// node replace.mjs cutout.png background.png result.png
import { createRequire } from "node:module";
import { guardArgs, isMain, refuse } from "../../scripts/args.mjs";
import {
  assertOutputPathAllowed, ensureReadableFile, resolveOutputPath, sha256, writeOutputFile,
} from "../../packages/tooldrawer/src/core/io.mjs";
import { compositeCutout, supportsUpscale } from "./compose.mjs";

const require = createRequire(new URL("../../packages/tooldrawer/package.json", import.meta.url));

async function decode(path, foreground) {
  const sharp = require("sharp");
  const source = sharp(path, { limitInputPixels: 12_000_000, failOn: "warning" });
  const meta = await source.metadata();
  if (foreground && (meta.format !== "png" || !meta.hasAlpha || meta.depth !== "uchar"))
    throw Error("Choose an 8-bit PNG with transparency from Background Remover.");
  if (!foreground && !["png", "jpeg"].includes(meta.format))
    throw Error("Choose an opaque PNG or JPEG background.");
  if (Math.max(meta.width, meta.height) > 8192)
    throw Error("Choose images up to 8192 pixels per side.");
  const { data, info } = await source.autoOrient().toColorspace("srgb").ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}

async function fitBackground(scene, { width, height }) {
  if (scene.width === width && scene.height === height) return scene;
  // Check before cropping so invisible margins and faint alpha cannot disappear in the resize.
  for (let i = 3; i < scene.data.length; i += 4)
    if (scene.data[i] !== 255) throw Error("Expected an opaque scene.");
  const sharp = require("sharp");
  const raw = { width: scene.width, height: scene.height, channels: 4 };
  const data = await sharp(scene.data, { raw }).resize(width, height, { fit: "cover", position: "centre" })
    .raw().toBuffer();
  return { width, height, data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.length) };
}

export async function replaceBackground({ cutout, background, output, signal }) {
  signal?.throwIfAborted();
  const inputPaths = [await ensureReadableFile(cutout), await ensureReadableFile(background)];
  const target = await assertOutputPathAllowed(
    resolveOutputPath(inputPaths[0], output, "png", "-new-background"), { inputPaths },
  );
  const subject = await decode(inputPaths[0], true);
  signal?.throwIfAborted();
  const scene = await decode(inputPaths[1], false);
  signal?.throwIfAborted();
  const fitted = await fitBackground(scene, subject);
  signal?.throwIfAborted();
  const { image, opaque, clear, blended } = compositeCutout(subject, fitted);
  const { width, height } = image;
  const sharp = require("sharp");
  const png = await sharp(image.data, { raw: { width, height, channels: 4 } }).png().toBuffer();
  const path = await writeOutputFile(target, png, { inputPaths, signal });
  return {
    path, width, height, bytes: png.length, sha256: sha256(png),
    opaque, clear, blended, backgroundFitted: fitted !== scene,
    upscaleEligible: supportsUpscale({ width, height, size: png.length, type: "image/png" }),
  };
}

if (isMain(import.meta)) {
  guardArgs(null, import.meta);
  const args = process.argv.slice(2);
  if (args.length !== 3 || args.some(arg => !arg.trim() || arg.startsWith("-")))
    refuse("Pass a cutout, a background and a new PNG path.", import.meta);
  const [cutout, background, output] = args;
  try {
    console.log(JSON.stringify(await replaceBackground({ cutout, background, output })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = error.exitCode ?? 1;
  }
}
