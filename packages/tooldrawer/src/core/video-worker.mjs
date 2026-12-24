// Run the shipped web worker in its own JS realm. Only verified CLI assets
// can satisfy its Cache Storage reads. Never fall through to a web download.
import { parentPort, workerData } from "node:worker_threads";
import { openAsBlob } from "node:fs";
import { VIDEO_MODELS, videoModel } from "./video-assets.mjs";

// Node 20 has no Navigator. The browser runtime reads it during WASM setup.
// Keep the fallback in this worker and leave newer Node implementations alone.
if (typeof navigator === "undefined") globalThis.navigator = { hardwareConcurrency: 1, userAgent: "Node.js" };
globalThis.self = globalThis;
globalThis.postMessage = ({ result, failure, message }) => {
  if (Number.isFinite(message?.fraction)) parentPort.postMessage({ fraction: message.fraction });
  if (result || failure) parentPort.postMessage({ result, failure });
};
// The browser bundle selects its WASM backend at import time.
const node = globalThis.process;
try {
  globalThis.process = undefined;
  await import("../video-runtime/transformers.min.js");
} finally {
  globalThis.process = node;
}
globalThis.caches = { open: async () => ({
  async match(url) {
    const model = VIDEO_MODELS.find(asset => asset.url === url);
    const file = await videoModel(model, { offline: true });
    return new Response(file.path ? await openAsBlob(file.path) : file.bytes);
  },
}) };
globalThis.fetch = async () => { throw new Error("Video model unavailable offline"); };
await import("../video-runtime/worker.js");
await self.onmessage({ data: workerData });
