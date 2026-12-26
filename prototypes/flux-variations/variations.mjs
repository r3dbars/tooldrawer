import { formats } from "../../src/tools/image-composition.js";
import { imageSize } from "../../src/tools/local-vision.js";

const revision = "e7b7dc27f91deacad38e78976d1f2b499d76a294";

export function parseSeed(value) {
  if (typeof value !== "string" || !/^[0-9]{1,10}$/.test(value) || Number(value) > 0xffffffff)
    throw RangeError("Use a whole seed from 0 to 4294967295.");
  return Number(value);
}

async function header(blob) {
  const bytes = new Uint8Array(await blob.slice(0, 512 * 1024).arrayBuffer());
  const type = { 0xff: "image/jpeg", 0x89: "image/png", 0x52: "image/webp" }[bytes[0]];
  return type && type === blob.type && imageSize(bytes);
}

// One dedicated worker per edit. Never feed a generated result back as the reference.
function render(request, { signal, spawn = () => new Worker("/flux/variation-worker.js"), status }) {
  const worker = spawn();
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    worker.onerror = worker.onmessageerror = () => reject(Error("Couldn’t run the variation."));
    worker.onmessage = ({ data }) => {
      if (signal?.aborted || data?.activity === true) return;
      if (data?.error) reject(Error(data.error));
      else if (data?.blob instanceof Blob && data.seed === request.seed &&
          data.width === request.width && data.height === request.height &&
          data.blob.type === "image/png" && data.blob.size)
        resolve(data.blob);
      else if (data?.blob === undefined && typeof data?.status === "string") status?.(data.status);
      else reject(Error("Unexpected variation result."));
    };
    worker.postMessage(request);
  }).finally(() => {
    signal?.removeEventListener("abort", abort);
    worker.onmessage = worker.onerror = worker.onmessageerror = null;
    worker.terminate();
  });
}

// Yield each checked PNG before starting the next render. To retry, pass the
// first unfinished seed and the remaining count with the same input and settings.
export async function* variations({ reference, prompt, width = 512, height = 512, seed, count = 3 },
  options = {}) {
  const { signal, decode = blob => createImageBitmap(blob) } = options;
  signal?.throwIfAborted();
  if (!Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
      !Number.isInteger(count) || count < 1 || count > 3)
    throw RangeError("Choose 1 to 3 pictures and a seed from 0 to 4294967295.");
  if (!formats.some(([w, h]) => width === w && height === h))
    throw RangeError("Choose a supported image size.");
  if (typeof prompt !== "string" || !prompt.trim() || prompt.length > 1200)
    throw Error("Describe the change in up to 1,200 characters.");
  if (!(reference instanceof Blob) || !reference.size || reference.size > 32 * 1024 ** 2)
    throw Error("Choose one picture up to 32 MiB.");
  const size = await header(reference);
  if (!size || Math.min(size.width, size.height) < 16 || size.width * size.height > 24_000_000)
    throw Error("Choose a PNG, JPEG or WebP up to 24 megapixels and at least 16 pixels per side.");

  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted();
    const current = (seed + i) >>> 0;
    const blob = await render({ action: "generate", reference, prompt: prompt.trim(),
      width, height, revision, seed: current, allowDownload: false, retain: false }, options);
    signal?.throwIfAborted();
    const dimensions = await header(blob);
    if (dimensions?.width !== width || dimensions.height !== height)
      throw Error("Unexpected PNG dimensions.");
    const bitmap = await decode(blob);
    try {
      if (bitmap.width !== width || bitmap.height !== height) throw Error("Unexpected PNG dimensions.");
    } finally {
      bitmap.close();
    }
    signal?.throwIfAborted();
    yield { seed: current, width, height, blob, name: "variation-" + current + ".png" };
  }
}
