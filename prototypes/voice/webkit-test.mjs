import { webkit, devices } from "playwright";
import assert from "node:assert/strict";

const browser = await webkit.launch();
try {
  const page = await browser.newPage(devices["iPhone 13"]);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(process.argv[2] || "http://127.0.0.1:9289/");
  await page.evaluate(() => {
    window.mediaErrors = [];
    document.querySelector("audio").onerror = event => window.mediaErrors.push(event.target.error.message);
  });
  const tap = selector => page.locator(selector).tap();
  await tap("#play");
  await page.waitForFunction(() => document.querySelector("audio").currentTime > 0.08);
  await tap("textarea");
  await page.locator("textarea").fill("The train stopped by the lake.");
  for (const name of ["Heart", "Jasper", "Rosie"]) {
    if (name !== "Heart") {
      await tap("#choose");
      await page.locator(".pick").filter({ hasText: name }).tap();
    }
    const start = Date.now();
    await tap("#play");
    await page.waitForFunction(name => {
      const audio = document.querySelector("audio");
      return document.querySelector("#save").download === "ToolDrawer-" + name + ".wav"
        && audio.currentTime > 0.08 && audio.duration > 1;
    }, name, {timeout: 60000});
    const peak = await page.evaluate(async () => {
      const response = await fetch(document.querySelector("#save").href);
      const buffer = await new OfflineAudioContext(1, 1, 24000).decodeAudioData(await response.arrayBuffer());
      return buffer.getChannelData(0).reduce((peak, x) => Math.max(peak, Math.abs(x)), 0);
    });
    assert(peak > 0.01);
    console.log(name, Date.now() - start, "ms", peak);
  }
  assert.deepEqual(await page.evaluate(() => window.mediaErrors), []);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
