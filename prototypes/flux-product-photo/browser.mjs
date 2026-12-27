import { compose, size, supportsUpscale } from "./compose.mjs";

async function decode(blob) {
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width !== size || bitmap.height !== size) throw Error("Choose a 512 × 512 photo.");
    const ctx = new OffscreenCanvas(size, size).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    return ctx.getImageData(0, 0, size, size);
  } finally {
    bitmap.close();
  }
}

function encode({ data }) {
  const canvas = new OffscreenCanvas(size, size);
  canvas.getContext("2d").putImageData(new ImageData(data, size, size), 0, 0);
  return canvas.convertToBlob({ type: "image/png" });
}

export function generate(request, signal) {
  signal.throwIfAborted();
  const worker = new Worker("/flux/engine.js");
  const cancel = () => worker.terminate();
  let abort;
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    const fail = () => reject(Error("Local generation failed. Check the saved model and desktop GPU."));
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({ data }) => {
      if (data.error) fail();
      else if (data.blob) resolve(data.blob);
    };
    worker.postMessage(request);
  }).finally(() => {
    signal.removeEventListener("abort", abort);
    cancel();
  }).then(decode);
}

// Supply a fresh cutout tool context from the private website harness.
export async function productPhoto(file, setting, ctx, openLocal) {
  const { infer } = await import("../../src/tools/inference.js");
  const photo = await decode(file);
  const { png, subject, scene } = await compose({ photo, setting, signal: ctx.signal }, {
    encode, generate,
    async cutout(input, signal) {
      const source = await encode(input);
      signal.throwIfAborted();
      return decode(await infer(ctx, "cutout", source));
    },
  });
  const output = new File([png], "product-photo.png", { type: png.type });
  const canOpen = openLocal && supportsUpscale({
    width: size, height: size, size: output.size, type: output.type,
  });
  return { output, subject, scene, upscale: canOpen ? () => openLocal("upscale", output) : undefined };
}
