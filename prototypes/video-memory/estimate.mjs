// Offline sizing only. Run node --test prototypes/video-memory/estimate.test.mjs
// Batch one, serial guidance, one whole stage resident at a time. Supply decoded
// weight bytes separately from the selected cold download, including dependencies.
// No model loading, execution, hardware probing or changes to model precision.
const MiB = 2 ** 20;

function size(n) {
  if (!Number.isSafeInteger(n) || n <= 0) throw new RangeError("Expected a positive safe integer");
  return n;
}

// Optional conventional, full video self-attention scenario from the earlier
// Flux feasibility probe. Omit it for hybrid or unknown attention layouts.
function attention(width, height, frames, {
  spatialStride, temporalStride, heads, headDim, ffWidth, queryRows = 64, elementBytes = 4,
}) {
  if (width % size(spatialStride) || height % spatialStride || (frames - 1) % size(temporalStride)) {
    throw new RangeError("Unaligned clip");
  }
  if (![2, 4].includes(elementBytes)) throw new RangeError("Expected 2 or 4 byte elements");
  const tokens = size((width / spatialStride) * (height / spatialStride) * (1 + (frames - 1) / temporalStride));
  const rows = Math.min(tokens, size(queryRows));
  const hidden = size(tokens * size(heads) * size(headDim) * elementBytes);
  const feedForward = size(tokens * size(ffWidth) * elementBytes);
  const scoreTile = size(rows * tokens * heads * elementBytes);
  // Residual, Q/K/V, output and in-place scores, or residual and MLP.
  const scratch = size(Math.max(5 * hidden + scoreTile, hidden + feedForward));
  return {
    tokens, rows, scratch, denseScoreBytes: size(tokens ** 2 * heads * elementBytes),
    buffers: { hidden, feedForward, scoreTile },
  };
}

export function estimateVideo({
  width, height, frames, coldBytes, textBytes, denoiserBytes, decoderBytes,
  embeddingBytes, grid,
}, {
  maxColdBytes = 900 * MiB, // Discovery screen, independent of device memory.
  maxBufferSize = 256 * MiB, maxStorageBufferBindingSize = 128 * MiB,
} = {}) {
  const rgbaFrame = size(size(width) * size(height) * 4);
  const rgbaClip = size(rgbaFrame * size(frames));
  const layout = grid === undefined ? null : attention(width, height, frames, grid);
  const buffers = { rgbaFrame, ...layout?.buffers };
  if (embeddingBytes !== undefined) buffers.embedding = size(embeddingBytes);

  // Partial footprints exclude runtime, copies, text/decoder activations, codec
  // and any unmodeled attention. Stream one frame instead of retaining the clip.
  const stages = {
    text: size(textBytes),
    denoise: size(size(denoiserBytes) + (layout?.scratch ?? 0)),
    decode: size(size(decoderBytes) + rgbaFrame),
  };
  const stagedBytes = Math.max(...Object.values(stages));
  const wasm32BlockedStages = Object.keys(stages).filter(key => stages[key] >= 2 ** 32);
  const binding = Math.min(size(maxBufferSize), size(maxStorageBufferBindingSize));
  const split = Object.keys(buffers).filter(key => buffers[key] > binding);
  const overDownloadBudget = size(coldBytes) > size(maxColdBytes);
  return {
    coldBytes, overDownloadBudget, stages, stagedBytes, wasm32BlockedStages,
    rgbaClip, buffers, split, attention: layout,
    // A fit never establishes portability, licensing, quality or actual peak.
    status: overDownloadBudget || wasm32BlockedStages.length ? "no-go" : "unverified",
  };
}
