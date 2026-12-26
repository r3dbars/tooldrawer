// Private runner for small, trusted PNG fixtures.
import { readFile, writeFile } from "node:fs/promises";
import { isMain } from "../../scripts/args.mjs";
import { encodePng, parsePng } from "../../scripts/fixtures/encoders.mjs";
import { erase } from "./erase.mjs";

async function frame(path) {
  const bytes = await readFile(path);
  if (bytes.length < 33 || bytes.readUInt32BE(16) > 2048 || bytes.readUInt32BE(20) > 2048 ||
      bytes[28] !== 0) throw Error("Use a non-interlaced PNG up to 2048 pixels per side.");
  // The fixture decoder does not expand color keys or animated frames.
  for (let pos = 8; pos + 12 <= bytes.length; pos += 12 + bytes.readUInt32BE(pos)) {
    const type = bytes.toString("ascii", pos + 4, pos + 8);
    if (type === "tRNS" || type === "acTL") throw Error("Convert to a single RGBA PNG first.");
  }
  const { width, height, pixels, channels } = parsePng(bytes);
  if (!pixels) throw Error("Use an 8-bit grayscale, RGB or RGBA PNG.");
  if (channels === 4) return { width, height, data: pixels };
  const data = new Uint8Array(width * height * 4);
  for (let p = 0, k = 0; p < data.length; p += 4, k += channels) {
    data[p] = pixels[k];
    data[p + 1] = channels === 3 ? pixels[k + 1] : pixels[k];
    data[p + 2] = channels === 3 ? pixels[k + 2] : pixels[k];
    data[p + 3] = channels === 2 ? pixels[k + 1] : 255;
  }
  return { width, height, data };
}

export async function run(input, selection, output, replacement) {
  const photo = await frame(input);
  const mask = await frame(selection);
  if (photo.width !== mask.width || photo.height !== mask.height) throw Error("Match the mask to the photo dimensions.");
  const coverage = new Uint8Array(mask.width * mask.height);
  const rgba = mask.data;
  for (let i = 0; i < coverage.length; i++) {
    const p = i * 4;
    if (rgba[p + 3] && (rgba[p] !== rgba[p + 1] || rgba[p] !== rgba[p + 2]))
      throw Error("Use a grayscale mask. White selects and black protects.");
    coverage[i] = Math.round(rgba[p] * rgba[p + 3] / 255);
  }
  const { data, ...receipt } = erase(photo, coverage, replacement === undefined ? undefined : await frame(replacement));
  await writeFile(output, encodePng(photo.width, photo.height, data), { flag: "wx" });
  return { ...receipt, output };
}

if (isMain(import.meta)) {
  const args = process.argv.slice(2);
  if (args.length < 3 || args.length > 4 || args.includes("--help")) {
    console.error("node prototypes/erase/run.mjs photo.png mask.png new.png [replacement.png]");
    if (!args.includes("--help")) process.exitCode = 2;
  } else {
    try {
      console.log(JSON.stringify(await run(...args)));
    } catch (error) {
      console.error(error.code || error.message);
      process.exitCode = 1;
    }
  }
}
