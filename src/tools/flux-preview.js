import { checkLocalWebGPU, localModel, localModelPart } from "./local-model.js";

// Adapter for public/flux/engine.js. This preview only has same-origin raw
// parts, even if a delivery lock elsewhere lists a compressed mirror.
export function fluxPreviewModel(manifest) {
  const model = localModel({ revision: manifest?.revision, files: manifest?.files });
  return Object.freeze({ ...model, cacheKey: "klein-" + model.revision });
}

export function fluxPreviewPart(model, name, index) {
  const part = localModelPart(model, name, index);
  return { ...part, path: "/flux/files/" + name + "?part=" + index };
}

export function checkFluxPreview(model, facts, size = 512) {
  if (size !== 512 && size !== 1024)
    return { status: "blocked", reason: "size", allowDownload: false };
  if (typeof facts.worker?.OffscreenCanvas?.prototype?.convertToBlob !== "function")
    return { status: "blocked", reason: "png", allowDownload: false };
  // FP32 attention, 24 heads, 512 text tokens and a 16 px image grid.
  const limit = Math.max(768 * 1024 ** 2, 4 * 24 * (512 + (size / 16) ** 2) ** 2);
  const requiredLimits = { maxBufferSize: limit, maxStorageBufferBindingSize: limit };
  const result = checkLocalWebGPU(model, requiredLimits, facts);
  // Suggest a smaller image only when it passes. Never change a requested
  // size, select different weights or send a failed job elsewhere.
  if (size === 1024 && result.reason === "gpu_limit" &&
      checkFluxPreview(model, facts, 512).status !== "blocked") {
    return { ...result, suggestedSize: 512 };
  }
  return result;
}
