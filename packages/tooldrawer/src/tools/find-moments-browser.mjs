// Run the shipped Moments bundle on a private page. Every request is fulfilled
// from verified local assets or blocked. The video stays a local File.
import { fileURLToPath } from "node:url";
import { CHROME_ARGS, loadChrome } from "../core/chrome.mjs";
import { ToolError } from "../core/errors.mjs";
import { coded } from "../core/reasons.mjs";

// Keep each DevTools message bounded, including for an in-memory model.
const CHUNK = 4 * 1024 * 1024;
const ORIGIN = "http://127.0.0.1";
const FILES = new Set(["moments-worker.js", "moments-pictures.js", "ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]);
const START_MS = 60_000, PAGE_MS = 20_000, IDLE_MS = 60_000, CLOSE_MS = 3000;

// Isolate the page like the website, so the model can use as many threads as it does there.
const HEADERS = {
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-embedder-policy": "require-corp",
};

const crash = () => coded(new ToolError("Chrome stopped while indexing the video.", {
  hint: "Close other apps and try again, or try a shorter video.",
}), "worker_crashed");

// Playwright can report a closed target as a plain Error before it emits
// close. Match just the fixed first line, never pass through the browser log.
const targetClosed = error => error?.name === "TargetClosedError" ||
  /^(?:[\w.]+: )?Target page, context or browser has been closed(?:\n|$)/.test(error?.message);

async function closeContext(context, ms) {
  let timer;
  try {
    await Promise.race([context.close(), new Promise(resolve => { timer = setTimeout(resolve, ms); })]);
  } catch {
    // Chrome may have already exited.
  } finally {
    clearTimeout(timer);
  }
}

export async function browserIndex(input, { timestamps, stepSec, assets, signal, onProgress, allowNativeFallback = false },
  { chromium, startMs = START_MS, closeMs = CLOSE_MS } = {}) {
  signal?.throwIfAborted();
  // Chrome can stop answering even after close(). Interrupt each pending step
  // so a cancelled search releases the shared worker without starting more work.
  let context, page, timer, interrupt, indexing = false;
  const timeout = new DOMException("Chrome did not answer.", "TimeoutError");
  const stopped = new Promise((_, reject) => { interrupt = reject; });
  const disconnected = () => context?.isClosed?.() || context?.browser?.()?.isConnected?.() === false;
  const onCrash = () => interrupt(crash());
  const abort = () => interrupt(signal.reason);
  const watch = ms => {
    clearTimeout(timer);
    timer = setTimeout(() => interrupt(timeout), ms);
  };
  const wait = async work => {
    const value = await Promise.race([work, stopped]);
    signal?.throwIfAborted();
    return value;
  };
  signal?.addEventListener("abort", abort, { once: true });
  try {
    watch(startMs);
    chromium ??= await wait(loadChrome("find-moments"));
    const opening = chromium.launchPersistentContext("", {
      channel: "chrome", chromiumSandbox: true, args: CHROME_ARGS, serviceWorkers: "block", timeout: startMs,
    });
    try {
      context = await wait(opening);
    } catch (error) {
      // Playwright may still hand us a context after the caller has left.
      void opening.then(late => closeContext(late, closeMs), () => {});
      throw error;
    }
    context.on?.("close", onCrash);
    if (disconnected()) throw crash();
    watch(Math.min(startMs, PAGE_MS));
    await wait(context.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.origin !== ORIGIN) return route.abort();
      const name = url.pathname.slice(1);
      if (!name) return route.fulfill({ headers: HEADERS, contentType: "text/html", body: '<input type="file">' });
      if (FILES.has(name)) return route.fulfill({
        path: fileURLToPath(new URL("../video-runtime/" + name, import.meta.url)),
        contentType: name.endsWith(".wasm") ? "application/wasm" : "text/javascript",
        headers: HEADERS,
      });
      const asset = assets.get(name);
      const offset = Number(url.searchParams.get("offset"));
      if (!asset || !Number.isSafeInteger(offset) || offset < 0) return route.abort();
      return route.fulfill({ body: asset.bytes.subarray(offset, offset + CHUNK) });
    }));
    page = context.pages?.()[0] ?? await wait(context.newPage());
    page.on?.("crash", onCrash);
    page.on?.("close", onCrash);
    if (page.isClosed?.()) throw crash();
    await wait(page.goto(ORIGIN));
    await wait(page.locator("input").setInputFiles(input));
    let last = -1;
    await wait(page.exposeFunction("indexProgress", fraction => {
      if (!indexing || signal?.aborted || !(fraction > last)) return;
      last = fraction;
      watch(IDLE_MS);
      onProgress?.(fraction);
    }));
    // Long videos may take minutes. Only bound time without frame progress.
    indexing = true;
    watch(IDLE_MS);
    const rows = await wait(page.evaluate(async ({ timestamps, stepSec, lengths, chunk }) => {
      const { createMomentsWorker, loadVideoMetadata, scanFrames } = await import("/moments-worker.js");
      const { pictureAt } = await import("/moments-pictures.js");
      const file = document.querySelector("input").files[0];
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
        pictureAt: t => pictureAt(file, t),
        onFrame: fraction => window.indexProgress(fraction),
      });
      return frames.map(({ t, audioRms, embedding }) => ({ t, audioRms, embedding: Array.from(embedding) }));
    }, { timestamps, stepSec, chunk: CHUNK, lengths: Object.fromEntries(
      Array.from(assets, ([name, asset]) => [name, asset.bytes.length]),
    ) }));
    return rows?.map(row => ({ ...row, embedding: Float32Array.from(row.embedding) })) ?? null;
  } catch (error) {
    signal?.throwIfAborted();
    // A caller with a native decoder can recover from startup failures and
    // stalls. A crash or model failure during indexing must stay visible.
    if (allowNativeFallback && (!indexing || error === timeout)) return null;
    if (error === timeout) throw coded(new ToolError("Chrome took too long to index the video.", {
      hint: "Try a shorter video or an MP4 copy.",
    }), "timeout");
    if (error?.errCode === "worker_crashed" || disconnected() || page?.isClosed?.() || targetClosed(error)) throw crash();
    if (!context) return null; // Chrome is optional on headless hosts.
    const message = error?.message === "Incomplete local model." ? "Incomplete local model." : "Could not index this video in Chrome.";
    throw coded(new ToolError(message, { hint: "Try a shorter video or an MP4 copy." }), "worker_failed");
  } finally {
    indexing = false;
    clearTimeout(timer);
    signal?.removeEventListener("abort", abort);
    context?.off?.("close", onCrash);
    page?.off?.("crash", onCrash);
    page?.off?.("close", onCrash);
    if (context) await closeContext(context, closeMs);
    signal?.throwIfAborted();
  }
}
