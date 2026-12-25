// Compares a saved picture with the photo it should have come from. The right size and some clear
// pixels are easy to fake, so checks.mjs also asks these whether the content is the same.
import { basename } from "node:path";
import { subjectMask } from "./fixtures.mjs";

export const SUBJECTS = new Set(["mug.png", "sneaker.jpg"]);

// Is the visible part of a cutout the subject of the photo? The person may ask for a trim, a square
// or a new size, so both are cropped to the strongly colored part of what shows and compared at one
// size. That part leaves out a white sole and a grey cast shadow, which a good cutout may keep or lose.
// extra is how much more shows than the subject, 1 for an exact cutout.
export async function cutoutMatch(sharp, source, output, mode) {
  const pixels = path => sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const photo = await pixels(source), made = await pixels(output), mask = await subjectMask(basename(source));
  for (let i = 0; i < mask.length; i++) photo.data[i * 4 + 3] = mask[i];
  const view = async ({ data, info: { width, height } }) => {
    const columns = new Uint32Array(width), rows = new Uint32Array(height);
    let visible = 0, colored = 0;
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i += 4) {
      // On white, the background shows as near-white.
      if (mode === "white" && Math.min(data[i], data[i + 1], data[i + 2]) > 235) data[i + 3] = 0;
      if (data[i + 3] < 128) continue;
      visible++;
      if (Math.max(data[i], data[i + 1], data[i + 2]) - Math.min(data[i], data[i + 1], data[i + 2]) < 60) { data[i + 3] = 0; continue; }
      colored++;
      columns[x]++; rows[y]++;
    }
    // A speck of leftover color must not stretch the crop.
    const least = Math.max(2, Math.sqrt(colored) / 50), solid = n => n >= least;
    const x0 = columns.findIndex(solid), x1 = columns.findLastIndex(solid), y0 = rows.findIndex(solid), y1 = rows.findLastIndex(solid);
    if (x0 < 0 || y0 < 0) return null;
    const image = await sharp(data, { raw: { width, height, channels: 4 } }).extract({ left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 })
      .resize(96, 96, { fit: "fill" }).raw().toBuffer();
    return { image, shown: visible / colored };
  };
  const subject = await view(photo), result = await view(made);
  if (!result) return { iou: 0, kept: 0, extra: 0 };
  const want = subject.image, got = result.image;
  let both = 0, either = 0, kept = 0;
  for (let i = 0; i < want.length; i += 4) {
    const a = want[i + 3] >= 128, b = got[i + 3] >= 128;
    if (a || b) either++;
    if (!a || !b) continue;
    both++;
    if (Math.abs(want[i] - got[i]) + Math.abs(want[i + 1] - got[i + 1]) + Math.abs(want[i + 2] - got[i + 2]) < 90) kept++;
  }
  return { iou: both / either, kept: both ? kept / both : 0, extra: result.shown / subject.shown };
}

// Mean difference per channel, 0 to 255, between a small picture and its enlargement scaled back
// down. Null when the shape changed. Laid on a plain color, because
// colors under clear pixels mean nothing. A result with no clear part may have been laid on white.
export async function enlargedDiff(sharp, source, output, keepsAlpha) {
  const { width, height } = await sharp(source).metadata(), big = await sharp(output).metadata();
  if (Math.abs(big.height - big.width * height / width) > 2) return null;
  const pixels = async (path, background) => sharp(await sharp(path).resize(width, height, { fit: "fill" }).ensureAlpha().png().toBuffer()).flatten({ background }).raw().toBuffer();
  const diffs = await Promise.all((keepsAlpha ? ["#808080"] : ["#808080", "#ffffff"]).map(async background => {
    const a = await pixels(source, background), b = await pixels(output, background);
    let sum = 0;
    for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
    return sum / a.length;
  }));
  return Math.min(...diffs);
}
