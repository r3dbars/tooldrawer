// Optional browser benchmark. Run separately from the offline unit tests.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { strict as assert } from "node:assert";

const { chromium } = createRequire(import.meta.url)("playwright");
const base = new URL(process.argv[2] || "http://127.0.0.1:8787").origin;
// A temporary disk profile exercises normal model caching. An incognito page
// may discard large Cache Storage entries on every navigation.
const browser = await chromium.launchPersistentContext("", { channel: "chrome", args: ["--mute-audio"] });
try {
  const page = browser.pages()[0] || await browser.newPage();
  if (process.env.CPU) {
    await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: null }));
  }
  if (process.env.GPU) {
    await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "fast"));
  }
  const errors = [];
  let parts = 0, remoteModels = 0;
  let run;
  const transfers = new WeakMap();
  browser.on("request", request => {
    const url = new URL(request.url());
    if (url.hostname === "models.tooldrawer.app") parts++;
    else if (url.hostname === "huggingface.co" && url.pathname.startsWith("/onnx-community/")) remoteModels++;
    else if (!transfers.has(request.redirectedFrom())) return;
    // Include the CDN leg of a redirected model fetch without logging signed URLs.
    const stats = transfers.get(request.redirectedFrom()) ?? run;
    if (!stats) return;
    stats.requests++;
    transfers.set(request, stats);
  });
  browser.on("requestfinished", request => {
    const stats = transfers.get(request);
    if (!stats) return;
    stats.sizes.push(request.sizes().then(s => s.responseBodySize).catch(() => null));
  });
  browser.on("response", response => {
    const stats = transfers.get(response.request());
    if (stats && response.status() >= 400) stats.failures.push(response.status());
  });
  browser.on("requestfailed", request => transfers.get(request)?.failures.push("network"));
  page.on("pageerror", () => errors.push("pageerror"));
  async function report(metrics) {
    const sizes = await Promise.all(run.sizes);
    const complete = sizes.length === run.requests && sizes.every(n => Number.isFinite(n) && n >= 0);
    console.log(run.tool, run.pass, {
      ...metrics, parts, remoteModels,
      modelTransferBytes: complete ? sizes.reduce((sum, n) => sum + n, 0) : null,
      inferredCacheHit: !metrics.error && parts + remoteModels === 0,
      modelFailures: run.failures,
      pageErrors: errors.length - run.errorsBefore,
    });
  }
  await page.addInitScript(() => {
    window.Audio = class extends Audio {
      constructor(...args) {
        super(...args);
        window.player = this;
      }
    };
    // Warm takes can finish entirely on the streaming player. Observe the
    // audio clock crossing a non-silent speech buffer, not just the final WAV.
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (when = 0, ...rest) {
      const result = start.call(this, when, ...rest);
      const buffer = this.buffer;
      if (buffer?.sampleRate === 24000 && buffer.duration > .1 &&
          buffer.getChannelData(0).some(x => Math.abs(x) > .001)) {
        window.speechSource ??= {context:this.context, when};
      }
      return result;
    };
    window.longTasks = [];
    new PerformanceObserver(list => window.longTasks.push(...list.getEntries()))
      .observe({ type: "longtask" });
  });
  for (const tool of ["voice", "transcribe"]) {
    const voice = tool === "voice";
    for (let i = 0; i < 3; i++) {
      parts = remoteModels = 0;
      run = { tool, pass: i === 0 ? "first" : "reload", requests: 0, sizes: [], failures: [], errorsBefore: errors.length };
      // Exercise inference even when the built-in examples have instant recordings.
      const script = "A tiny radio sat on the windowsill. Today it played the sound of the sea.";
      // A fragment-only navigation would preserve the previous audio and clock.
      await page.goto(base + "/" + tool + (voice ? "?text=" + encodeURIComponent(script) : ""));
      await page.waitForSelector("body.standalone");
      if (voice) assert.equal((await page.innerText("#v-reader")).trim(), script);
      // Allow the same brief pause before every click, including cold starts.
      await page.waitForTimeout(500);
      const start = await page.evaluate(voice => {
        const start = performance.now();
        document.querySelector(voice ? "#v-playBtn" : "#tx-sampleBtn").click();
        return start;
      }, voice);
      const done = voice ? ".app.playing:not(.synthesizing)" : "#tx-result:not([hidden])";
      const completed = await page.waitForFunction(({ done, voice, start }) => {
        const now = performance.now();
        const audio = window.player;
        // Exclude the silent data-URL unlock clip. Chrome itself stays muted.
        const stream = window.speechSource;
        const streaming = stream?.context.state === "running" && stream.context.currentTime > stream.when;
        const playingWav = audio?.currentSrc.startsWith("blob:") && !audio.paused &&
          !audio.muted && audio.volume > 0 && audio.currentTime > 0;
        if (voice && (streaming || playingWav)) window.firstPlaybackMs ??= Math.round(now - start);
        const error = document.querySelector(".err:not([hidden])");
        if (error || document.querySelector(done)) window.doneAt ??= now;
        if (!window.doneAt) return false;
        // Keep the original UI duration even when the decoder starts later.
        if (voice && !error && window.firstPlaybackMs == null && now - window.doneAt < 5000) return false;
        return window.doneAt;
      }, { done, voice, start }, { timeout: 240000, polling: "raf" }).catch(async error => {
        await report({ error: error.name === "TimeoutError" ? "timeout" : "wait failed" });
        throw error;
      });
      const metrics = await page.evaluate(({ start, end, voice }) => ({
        ms: Math.round(end - start),
        ...(voice && { firstPlaybackMs: window.firstPlaybackMs ?? null }),
        longestTaskMs: Math.round(Math.max(0, ...window.longTasks.filter(t => t.startTime >= start && t.startTime <= end).map(t => t.duration))),
        runtime: voice ? document.querySelector('[data-panel="voice"]').dataset.backend : document.querySelector("#statusText").innerText.replace("stays on this device", "Local").match(/WebGPU|WASM|Local|Ready/)?.[0] ?? "unknown",
        error: document.querySelector(".err:not([hidden])") ? "tool error" : undefined,
      }), { start, end: await completed.jsonValue(), voice });
      assert.ok(metrics.ms > 0, "Expected fresh timing for this navigation");
      await report(metrics);
      if (i > 0) assert.equal(parts + remoteModels, 0, "Model fetched again on reload");
      if (process.env.MIRROR) {
        if (i === 0) assert.ok(parts > 0, "Expected R2 requests");
        assert.equal(remoteModels, 0, "R2 was bypassed");
      }
      assert.ifError(metrics.error);
      if (voice && i === 0) {
        const [download] = await Promise.all([
          page.waitForEvent("download"),
          page.locator("#v-wavBtn").click(),
        ]);
        const wav = await readFile(await download.path());
        assert.equal(wav.toString("ascii", 0, 4), "RIFF");
        assert.equal(wav.toString("ascii", 8, 12), "WAVE");
        let peak = 0;
        for (let j = 44; j + 1 < wav.length; j += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(j)));
        assert.ok(wav.length > 48000 && peak > 32, "Empty or silent speech");
      }
      if (voice && process.env.EDIT) {
        // Keep the first sentence intact. Include actual playback startup, and
        // reject stale audio from the previous take even if it is still playing.
        const before = await page.evaluate(() => player.currentSrc);
        await page.locator("#v-editBtn").click();
        await page.locator("#v-editor").fill("A tiny radio sat on the windowsill. Today it played the sound of the wind.");
        await page.locator("#v-editor").press("Escape");
        const editStart = await page.evaluate(() => {
          const t = performance.now();
          document.querySelector("#v-playBtn").click();
          return t;
        });
        const edited = await page.waitForFunction(({ before, editStart }) => {
          if (!document.querySelector("#v-err").hidden) throw Error("Edited playback failed");
          if (player.currentSrc !== before && player.currentSrc.startsWith("blob:") &&
              !player.paused && !player.muted && player.currentTime > 0)
            return Math.round(performance.now() - editStart);
        }, { before, editStart }, { timeout: 120000 });
        console.log("voice edit", { firstPlaybackMs: await edited.jsonValue() });
      }
      if (voice && process.env.GPU) assert.match(metrics.runtime, /WebGPU/);
      if (!voice) assert.ok(/my fellow Americans/i.test(await page.innerText("#tx-output")), "Sample transcript mismatch");
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
