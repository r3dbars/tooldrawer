// Local preview only. Call packedPart(pin, part) with a manifest pin and
// modelPart range. Tests supply a synthetic blob directory.
import { block, pack } from "../prototypes/flux-transport/codec.mjs";
import { cachedPart } from "./flux-delivery.mjs";

// Queue before opening the blob. Keep only a completion signal in the queue,
// so neither a failed read nor the last packed frame survives into the next job.
let ready = Promise.resolve();

export async function packedPart(pin, { start, size, index }, directory) {
  if (!Number.isSafeInteger(pin.bytes) || !Number.isSafeInteger(index) || index < 0 ||
      start !== index * block || start >= pin.bytes || size !== Math.min(block, pin.bytes - start))
    throw Error("Invalid packed model range");

  const previous = ready;
  const { promise, resolve } = Promise.withResolvers();
  ready = promise;
  await previous;
  try {
    // cachedPart checks the original block SHA-256 before pack sees any bytes.
    const raw = await cachedPart(pin, { start, size, index }, directory);
    return pack(raw);
  } finally {
    resolve();
  }
}
