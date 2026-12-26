// The clean images and damage masks are for scoring only.
import { buildImageFixture } from "../../scripts/fixtures/builders/images.mjs";
import { mulberry32, parsePng } from "../../scripts/fixtures/encoders.mjs";

export function scan(name) {
  const id = { text: "img-upscale-text-shapes-standard", daisy: "img-photo-cleared-daisy-standard" }[name];
  const { primary } = buildImageFixture({ id, seed: 104 });
  const { width, height, pixels, channels } = parsePng(primary);
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (let p = 0; p < width * height; p++) {
    for (let c = 0; c < 3; c++) rgba[p * 4 + c] = pixels[p * channels + c];
  }
  return { width, height, rgba };
}

export function damage({ width, height, rgba }, seed = 19082) {
  const random = mulberry32(seed);
  const damaged = new Uint8Array(rgba);
  const mask = new Uint8Array(width * height);
  function mark(x, y, bright, opacity, kind) {
    const p = y * width + x;
    const value = bright ? 255 - random() * 12 : random() * 12;
    for (let c = 0; c < 3; c++) {
      const i = 4 * p + c;
      damaged[i] = Math.round(rgba[i] * (1 - opacity) + value * opacity);
    }
    mask[p] = kind;
  }
  // Opaque dust of both polarities, plus translucent, curved emulsion scratches.
  for (let i = 0; i < Math.floor(width * height / 100); i++) {
    mark(Math.floor(random() * width), Math.floor(random() * height), random() < 0.5, 1, 1);
  }
  for (let y = 4; y < height - 5; y++) {
    mark(Math.round(width * 0.28 + y * 0.27 + 3 * Math.sin(y / 24)), y, true, 0.95, 2);
    mark(Math.round(width * 0.75 - y * 0.17), y, false, 0.9, 2);
  }
  return { damaged, mask };
}
