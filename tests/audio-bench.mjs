// Optional browser benchmark. Run separately from the offline unit tests.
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
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.longTasks = [];
    new PerformanceObserver(list => window.longTasks.push(...list.getEntries()))
      .observe({ type: "longtask" });
  });
  for (const tool of ["voice", "transcribe"]) {
    const voice = tool === "voice";
    for (let i = 0; i < 3; i++) {
      await page.goto(base + "/" + tool);
      await page.waitForSelector("body.standalone");
      const start = await page.evaluate(voice => {
        const start = performance.now();
        document.querySelector(voice ? "#v-playBtn" : "#tx-sampleBtn").click();
        return start;
      }, voice);
      const done = voice ? ".app.playing:not(.synthesizing)" : "#tx-result:not([hidden])";
      await page.waitForSelector(done + ", .err:not([hidden])", { timeout: 240000 });
      const metrics = await page.evaluate(start => ({
        ms: Math.round(performance.now() - start),
        longestTaskMs: Math.round(Math.max(0, ...window.longTasks.filter(t => t.startTime >= start).map(t => t.duration))),
        runtime: document.querySelector("#statusText").innerText,
        error: document.querySelector(".err:not([hidden])")?.innerText,
      }), start);
      console.log(tool, i === 0 ? "first" : "reload", metrics);
      assert.ifError(metrics.error);
      if (!voice) assert.match(await page.innerText("#tx-output"), /my fellow Americans/i);
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
