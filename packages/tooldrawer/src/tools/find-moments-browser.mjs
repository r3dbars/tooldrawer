// Run the shipped Moments bundle on a private page. Every request is fulfilled
// from verified local assets or blocked. The video stays a local File.
import { fileURLToPath } from "node:url";
import { CHROME_ARGS, loadChrome } from "../core/chrome.mjs";

// Keep each DevTools message bounded, including for an in-memory model.
const CHUNK = 4 * 1024 * 1024;
const ORIGIN = "http://127.0.0.1";
const FILES = new Set(["moments-worker.js", "ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]);

// Isolate the page like the website, so the worker can use as many threads as it does there.
const HEADERS = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
};

export async function browserIndex(input, { timestamps, stepSec, assets, signal, onProgress }) {
  signal?.throwIfAborted();
  let context;
  try {
    const chromium = await loadChrome("find-moments");
    context = await chromium.launchPersistentContext("", {
      channel: "chrome", chromiumSandbox: true, args: CHROME_ARGS, serviceWorkers: "block",
    });
  } catch {
    signal?.throwIfAborted();
    return null; // Chrome is optional. Keep FFmpeg support on headless hosts.
  }
  const close = () => context.close().catch(() => {});
  signal?.addEventListener("abort", close, { once: true });
  try {
    signal?.throwIfAborted();
    await context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      const name = url.pathname.slice(1);
      if (!name) return route.fulfill({ headers: HEADERS, contentType: "text/html", body: '<input type="file"><input type="file" multiple>' });
      if (FILES.has(name)) return route.fulfill({
        path: fileURLToPath(new URL("../video-runtime/" + name, import.meta.url)),
        contentType: name.endsWith(".wasm") ? "application/wasm" : "text/javascript",
        headers: HEADERS,
      });
      const asset = assets.get(name);
      const offset = Number(url.searchParams.get("offset"));
      if (!asset || !Number.isSafeInteger(offset) || offset < 0) return route.abort();
      return route.fulfill({ body: asset.bytes.subarray(offset, offset + CHUNK) });
    });
    const page = await context.newPage();
    await page.goto(ORIGIN);
    await page.locator("input").first().setInputFiles(input);
    // Chrome opens the saved models itself, like the video. One that could not be
    // saved exists only in memory, so it goes over DevTools in chunks.
    const saved = Array.from(assets).filter(([, asset]) => asset.path);
    await page.locator("input").last().setInputFiles(saved.map(([, asset]) => asset.path));
    await page.exposeFunction("indexProgress", onProgress);
    const rows = await page.evaluate(async ({ timestamps, stepSec, lengths, chunk, saved }) => {
      const { createMomentsWorker, loadVideoMetadata, scanFrames } = await import("/moments-worker.js");
      const [file, models] = Array.from(document.querySelectorAll("input"), (input, i) => i ? input.files : input.files[0]);
      const video = document.createElement("video");
      video.muted = video.playsInline = true;
      video.preload = "auto";
      try {
        await loadVideoMetadata(video, URL.createObjectURL(file));
      } catch {
        return null; // The native decoder accepts additional containers and longer videos.
      }
      const handle = createMomentsWorker({
        post() {},
        async fetchAsset(name) {
          const local = models[saved.indexOf(name)];
          if (local) {
            const bytes = new Uint8Array(await local.arrayBuffer());
            if (bytes.length !== lengths[name]) throw Error("Incomplete local model.");
            return bytes;
          }
          const bytes = new Uint8Array(lengths[name]);
          for (let offset = 0; offset < bytes.length; offset += chunk) {
            const response = await fetch("/" + name + "?offset=" + offset);
            const part = new Uint8Array(await response.arrayBuffer());
            if (part.length !== Math.min(chunk, bytes.length - offset)) throw Error("Incomplete local model.");
            bytes.set(part, offset);
          }
          return bytes;
        },
      });
      await handle({ type: "init", base: location.origin + "/" });
      const frames = await scanFrames(file, video, timestamps, stepSec, {
        encode: async (frames, count) => (await handle({ type: "encodeFrames", frames, count })).result,
        onFrame: fraction => window.indexProgress(fraction),
      });
      return frames.map(({ t, audioRms, embedding }) => ({ t, audioRms, embedding: Array.from(embedding) }));
    }, { timestamps, stepSec, chunk: CHUNK, saved: saved.map(([name]) => name), lengths: Object.fromEntries(
      Array.from(assets, ([name, asset]) => [name, asset.bytes.length]),
    ) });
    return rows?.map(row => ({ ...row, embedding: Float32Array.from(row.embedding) })) ?? null;
  } finally {
    signal?.removeEventListener("abort", close);
    await close();
    signal?.throwIfAborted();
  }
}
