import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "../../src/tools/limits.js";

export const size = 512;

function check(image) {
  if (image?.width !== size || image.height !== size ||
      !(image.data instanceof Uint8ClampedArray) || image.data.length !== size * size * 4)
    throw Error("Expected a 512 × 512 RGBA image.");
}

// Straight alpha over an opaque scene. Keep the original subject at 1:1.
export function overlay(subject, scene) {
  check(subject);
  check(scene);
  const data = scene.data.slice();
  let visible = false, clear = false;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] !== 255) throw Error("Expected an opaque scene.");
    const a = subject.data[i + 3];
    visible ||= a === 255;
    clear ||= a === 0;
    for (let j = i; j < i + 3; j++)
      data[j] = Math.round((subject.data[j] * a + data[j] * (255 - a)) / 255);
  }
  if (!visible || !clear) throw Error("Check the cutout. Expected a solid subject and a clear background.");
  return { width: size, height: size, data };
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
