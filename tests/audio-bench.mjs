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
  browser.on("request", request => {
    const url = new URL(request.url());
    if (url.hostname === "models.tooldrawer.app") parts++;
    if (url.hostname === "huggingface.co" && url.pathname.startsWith("/onnx-community/")) remoteModels++;
  });
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.longTasks = [];
    new PerformanceObserver(list => window.longTasks.push(...list.getEntries()))
      .observe({ type: "longtask" });
  });
  for (const tool of ["voice", "transcribe"]) {
    const voice = tool === "voice";
    for (let i = 0; i < 3; i++) {
      parts = remoteModels = 0;
      await page.goto(base + "/" + tool);
      await page.waitForSelector("body.standalone");
      // Allow the same brief pause before every click, including cold starts.
      await page.waitForTimeout(500);
      const start = await page.evaluate(voice => {
        const start = performance.now();
        document.querySelector(voice ? "#v-playBtn" : "#tx-sampleBtn").click();
        return start;
      }, voice);
      const done = voice ? ".app.playing:not(.synthesizing)" : "#tx-result:not([hidden])";
      const completed = await page.waitForFunction(selector =>
        document.querySelector(selector) ? performance.now() : false,
        done + ", .err:not([hidden])", { timeout: 240000, polling: "raf" });
      const metrics = await page.evaluate(({ start, end }) => ({
        ms: Math.round(end - start),
        longestTaskMs: Math.round(Math.max(0, ...window.longTasks.filter(t => t.startTime >= start).map(t => t.duration))),
        runtime: document.querySelector("#statusText").innerText,
        error: document.querySelector(".err:not([hidden])")?.innerText,
      }), { start, end: await completed.jsonValue() });
      console.log(tool, i === 0 ? "first" : "reload", { ...metrics, parts, remoteModels });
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
      if (voice && process.env.GPU) assert.match(metrics.runtime, /WebGPU/);
      if (!voice) assert.match(await page.innerText("#tx-output"), /my fellow Americans/i);
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
