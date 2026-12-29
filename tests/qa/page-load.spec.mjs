import { websiteApps } from "../../src/website.js";
import { test, expect } from "./fixture.mjs";

// What a page does between its first paint and a ready tool. Scripts are held back until
// the server's HTML has painted, so the result does not depend on the machine's speed.
// The byte budget for the same pages is in tests/size-budget.test.mjs.
const PAGES = [...Object.keys(websiteApps).map(id => "/" + id), "/remove-background", "/clean-voice-memo", "/", "/install"];

async function observeShifts(page) {
  await page.addInitScript(() => {
    window.shifts = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.shifts.push([entry.value, entry.sources.map(s => s.node?.id || s.node?.className || s.node?.nodeName)]);
    }).observe({ type: "layout-shift", buffered: true });
  });
}

for (const [size, viewport] of Object.entries({ phone: { width: 412, height: 823 }, "small phone": { width: 320, height: 568 }, desktop: { width: 1350, height: 940 } })) {
  test(`@site @mobile nothing jumps while a page loads on a ${size}`, { tag: "@required" }, async ({ page }) => {
    await page.setViewportSize(viewport);
    await observeShifts(page);
    let release, recordings;
    await page.route(/\/(?:tools|start|chunk-[\w-]+)\.js/, async route => { await release.promise; await route.continue().catch(() => {}); });
    page.on("request", request => {
      const { pathname } = new URL(request.url());
      if (pathname.endsWith(".mp3")) recordings.push(pathname);
    });
    for (const path of PAGES) {
      release = Promise.withResolvers(); recordings = [];
      await page.goto(path, { waitUntil: "commit" });
      await page.locator("h1").waitFor();
      await expect(page.locator(".result-example")).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready.then(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))));
      const intro = page.locator("#intro");
      const before = await intro.count() && await intro.evaluate(node => [node.getBoundingClientRect().toJSON(), node.innerText]);
      release.resolve();
      if (before) {
        await page.locator("#tool-panels > main > *").first().waitFor();
        await expect(page.getByRole("button", { name: "How it works" })).toBeVisible();
        expect(await intro.evaluate(node => [node.getBoundingClientRect().toJSON(), node.innerText]), path + " heading").toEqual(before);
      }
      await page.waitForTimeout(500);
      const shifts = await page.evaluate(() => window.shifts);
      expect(shifts.reduce((sum, [value]) => sum + value, 0), path + " " + JSON.stringify(shifts)).toBeLessThan(0.05);
      // Text to Speech readies its opening script, so its main key plays at once.
      expect(recordings, path + " recordings nobody played").toEqual(path === "/voice" ? ["/examples/speech/v1/af_heart-radio.mp3"] : []);
    }
  });
}

test("@site @mobile @clean-audio preload stays within the layout shift budget on a small phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await observeShifts(page);
  // Hold the RNNoise download just long enough for .open-download to reveal, then let it finish.
  const revealed = Promise.withResolvers();
  await page.route(/^https:\/\/(?:models\.tooldrawer\.app\/v1\/|cdn\.jsdelivr\.net\/npm\/@shiguredo\/)/, async route => {
    await revealed.promise;
    await route.fallback();
  });
  try {
    await page.goto("/clean-audio");
    const cancel = page.getByRole("button", { name: "Cancel model download" });
    const link = page.getByRole("link", { name: "RNNoise" });
    await expect(cancel).toBeVisible();
    const sample = await page.getByRole("button", { name: "Try a sample" }).boundingBox();
    expect((await cancel.boundingBox()).y).toBeGreaterThanOrEqual(sample.y + sample.height);
    await cancel.click({ trial: true });
    await page.locator("#sound").click({ trial: true });
    revealed.resolve();
    await expect(page.locator(".model-note .ready")).toHaveText("Ready on this device", { timeout: 30_000 });
    await expect(page.locator(".open-download")).toBeHidden();
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
    await expect(page.locator(".model-note .ready")).toBeVisible();
    await expect(link).toBeVisible();
    await page.locator(".remove-model").click({ trial: true });
    const shifts = await page.evaluate(() => window.shifts);
    expect(shifts.reduce((sum, [value]) => sum + value, 0), JSON.stringify(shifts)).toBeLessThan(0.05);
  } finally {
    revealed.resolve();
  }
});

const mirror = /^https:\/\/models\.tooldrawer\.app\/v1\//;
for (const [id, model, hold] of [
  ["upscale", "Real-ESRGAN", /\/ort-wasm-[^/]+\.wasm$/],
  ["transcribe", "Moonshine Tiny", mirror],
  ["cutout", "OR-MBG", mirror],
]) {
  test(`@site @mobile @${id} delayed model progress stays within the small phone layout shift budget`, async ({ page }) => {
    await delayedPreload(page, id, model, hold);
  });
}

test("@site @mobile @add-captions the sample stays reachable without a model download", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await observeShifts(page);
  const requests = [];
  await page.context().route(/huggingface\.co|models\.tooldrawer\.app|edit-video-runtime\/worker\.js/, route => {
    requests.push(route.request().url());
    return route.abort();
  });
  await page.goto("/add-captions");
  await expect(page.locator(".model-note")).toContainText("MB download");
  await page.waitForLoadState("networkidle");
  await expectReachable(page.getByRole("button", { name: "Try a sample" }));
  expect(requests).toEqual([]);
  const shifts = await page.evaluate(() => window.shifts);
  expect(shifts.reduce((sum, [value]) => sum + value, 0), JSON.stringify(shifts)).toBeLessThan(0.05);
});

// A trial click can scroll the footer and mask its shift when progress disappears.
async function expectReachable(target) {
  await expect(target).toBeVisible();
  expect(await target.evaluate(node => {
    const { x, y, width, height } = node.getBoundingClientRect();
    return node.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  }), target.toString()).toBe(true);
}

async function delayedPreload(page, id, model, hold) {
  await page.setViewportSize({ width: 320, height: 568 });
  await observeShifts(page);
  const release = Promise.withResolvers();
  await page.route(hold, async route => {
    await release.promise;
    await route.fallback();
  });
  try {
    await Promise.all([page.waitForRequest(hold), page.goto("/" + id)]);
    const sample = page.getByRole("button", { name: "Try a sample" });
    const link = page.getByRole("link", { name: model });
    const cancel = page.getByRole("button", { name: "Cancel model download" });
    // Upscaler can measure weights while its engine is held. The others
    // show Cancel before the first bytes arrive.
    if (id === "upscale") await expect(page.locator(".open-download [role=progressbar][aria-valuenow]")).toBeVisible();
    await expect(cancel).toBeVisible();
    await page.waitForTimeout(500);
    const box = await sample.boundingBox();
    expect((await cancel.boundingBox()).y).toBeGreaterThanOrEqual(box.y + box.height);
    // The download has the model link's place until it ends.
    for (const target of [sample, cancel, page.locator("#sound")]) await expectReachable(target);
    release.resolve();
    await expect(page.locator(".model-note .ready")).toHaveText("Ready on this device", { timeout: 30_000 });
    await expect(page.locator(".open-download")).toBeHidden();
    await page.waitForTimeout(450);
    await expectReachable(link);
    await expectReachable(page.locator(".remove-model"));
    expect(await sample.boundingBox()).toEqual(box);
    const shifts = await page.evaluate(() => window.shifts);
    expect(shifts.reduce((sum, [value]) => sum + value, 0), JSON.stringify(shifts)).toBeLessThan(0.05);
  } finally {
    release.resolve();
  }
}

test("@site a link that opens another tool does not keep the first page's example", async ({ page }) => {
  for (const [path, tool] of [["/cutout?tab=voice", "voice"], ["/clean-audio?tab=transcribe", "transcribe"]]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: "How it works" })).toBeVisible();
    await expect(page.locator(`main[data-panel="${tool}"]`)).toBeVisible();
    await expect(page.locator(".result-example")).toHaveCount(0);
  }
});

test("@site a homepage recording that fails to download can be played once the connection is back", async ({ page }) => {
  const recording = /\/static\/home\/.*\.mp3/;
  await page.route(recording, route => route.abort());
  await page.goto("/#voice");
  const play = page.locator("#voice .listen");
  await play.click();
  await expect(play).toHaveText("Try again");
  await page.unroute(recording);
  const retry = page.waitForResponse(r => recording.test(r.url()) && r.ok());
  await play.click();
  await retry;
  await expect(play).toHaveText("Stop");
});
