// One run of the local package for the fault suite, in its own worker thread (own environment,
// own module state). It runs the real diagnostics wrapper (packages/tooldrawer/src/core/
// diagnostics.mjs measure) around the real model lookup (assets.mjs fetchAsset) with a fake
// network, and returns the row the package posts to /api/local-events.
import { workerData, parentPort } from "node:worker_threads";

const { kind, tool = "speak", client = null } = workerData;
const posts = [];
globalThis.fetch = async (url, init) => {
  if (String(url).endsWith("/api/local-events")) {
    posts.push({ url: String(url), body: init.body, headers: init.headers });
    return new Response(null, { status: 202 });
  }
  // Every model host: the connection is refused, as Node's fetch reports it.
  if (kind === "network_down")
    throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }) });
  throw Error("unexpected request in the fault suite");
};

const d = await import("../../packages/tooldrawer/src/core/diagnostics.mjs");
const { fetchAsset } = await import("../../packages/tooldrawer/src/core/assets.mjs");
const run = async () => {
  if (kind === "ok") {
    // A cache hit, as assetLookup records one.
    await d.assetLookup(async () => ({ cached: true, source: "cache", bytes: new Uint8Array(64), fallbacks: [] }), []);
    return 0;
  }
  // network_down: nothing cached, every host refuses. cache_unusable: the cache folder is a file.
  await fetchAsset("Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx", { allowFallbackCache: false });
  return 0;
};
await d.trackDelivery(() => d.measure(tool, "0.6.0", client, false, run)).catch(() => {});
parentPort.postMessage({ posts });
