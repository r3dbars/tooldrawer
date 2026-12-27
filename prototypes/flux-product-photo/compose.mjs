import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "../../src/tools/limits.js";

export const size = 512;

function check(image, width = size, height = size) {
  if (image?.width !== width || image.height !== height ||
      !(image.data instanceof Uint8ClampedArray) || image.data.length !== width * height * 4)
    throw Error(`Expected a ${width} × ${height} RGBA image.`);
}

// The generation workflow still requires square model inputs and outputs.
export function overlay(subject, scene) {
  check(subject);
  return compositeCutout(subject, scene).image;
}

// Straight alpha over an opaque scene. Keep the original subject at 1:1.
export function compositeCutout(subject, scene) {
  const { width, height } = subject;
  if (![width, height].every(n => Number.isSafeInteger(n) && n > 0))
    throw Error("Expected positive cutout dimensions.");
  check(subject, width, height);
  check(scene, width, height);
  const data = scene.data.slice();
  let opaque = 0, clear = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) throw Error("Expected an opaque scene.");
    const a = subject.data[i + 3];
    if (a === 0) {
      clear++;
      continue;
    }
    if (a === 255) {
      opaque++;
      data[i] = subject.data[i];
      data[i + 1] = subject.data[i + 1];
      data[i + 2] = subject.data[i + 2];
      continue;
    }
    for (let j = i; j < i + 3; j++)
      data[j] = Math.round((subject.data[j] * a + data[j] * (255 - a)) / 255);
  }
  if (!opaque || !clear) throw Error("Check the cutout. Expected a solid subject and a clear background.");
  return { image: { width, height, data }, opaque, clear, blended: width * height - opaque - clear };
}

export function supportsUpscale({ width, height, size: bytes, type }) {
  return type === "image/png" && bytes > 0 && bytes <= MAX_UPSCALE_MB * 1e6 &&
    width > 0 && height > 0 && Math.max(width, height) <= MAX_UPSCALE_SIDE &&
    width * height <= MAX_UPSCALE_PIXELS;
}

export async function compose({ photo, setting, signal }, { cutout, generate, encode }) {
  signal?.throwIfAborted();
  check(photo);
  if (typeof setting !== "string" || !setting.trim()) throw Error("Describe the setting.");
  const subject = await cutout(photo, signal);
  signal?.throwIfAborted();
  const white = new Uint8ClampedArray(size * size * 4).fill(255);
  const reference = await encode(overlay(subject, { width: size, height: size, data: white }));
  signal?.throwIfAborted();
  const scene = await generate({
    action: "generate", size, reference, allowDownload: false, retain: false,
    prompt: "Remove the product. Show only an empty setting with a clear center and no text. " + setting.trim(),
  }, signal);
  signal?.throwIfAborted();
  const result = overlay(subject, scene);
  const png = await encode(result);
  signal?.throwIfAborted();
  return { subject, scene, result, png };
}
