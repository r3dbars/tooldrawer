import { test, expect } from "./fixture.mjs";

// What a page does between its first paint and a ready tool. Scripts are held back until
// the server's HTML has painted, so the result does not depend on the machine's speed.
// The byte budget for the same pages is in tests/size-budget.test.mjs.
const PAGES = ["/voice", "/transcribe", "/clean-audio", "/cutout", "/upscale", "/remove-background", "/clean-voice-memo", "/", "/install"];
const PHOTOS = { "/cutout": 2, "/upscale": 2, "/remove-background": 2 };

for (const [size, viewport] of Object.entries({ phone: { width: 412, height: 823 }, "small phone": { width: 320, height: 568 }, desktop: { width: 1350, height: 940 } })) {
  test(`@site @mobile nothing jumps while a page loads on a ${size}`, { tag: "@required" }, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      window.shifts = [];
      new PerformanceObserver(list => {
        for (const entry of list.getEntries()) window.shifts.push([entry.value, entry.sources.map(s => s.node?.id || s.node?.className || s.node?.nodeName)]);
      }).observe({ type: "layout-shift", buffered: true });
    });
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
      // The photos belong to the page. They arrive while the tool's code is still on its way.
      const photos = page.locator(".result-example img");
      await expect(photos).toHaveCount(PHOTOS[path] ?? 0);
      await photos.evaluateAll(images => Promise.all(images.map(image => image.decode())));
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

test("@site a link that opens another tool does not keep the first page's example", async ({ page }) => {
  for (const [path, tool] of [["/cutout?tab=voice", "voice"], ["/clean-audio?tab=transcribe", "transcribe"]]) {
    await page.goto(path);
    await expect(page.getByRole("button", { name: "How it works" })).toBeVisible();
    await expect(page.locator(`main[data-panel="${tool}"]`)).toBeVisible();
    if (tool === "voice") await expect(page.locator(".result-example")).toBeHidden();
    else await expect(page.locator(".result-example")).toHaveAttribute("data-example", tool);
  }
});

test("@site a recording that fails to download can be played once the connection is back", async ({ page }) => {
  const recording = /\/examples\/.*\.mp3/;
  await page.route(recording, route => route.abort());
  await page.goto("/");
  const play = page.locator(".listen"), subtitle = page.locator(".subtitle");
  await play.click();
  await expect(subtitle).toHaveText("Open the tool to listen to this sample.");
  await page.waitForTimeout(300);
  await expect(subtitle).toHaveText("Open the tool to listen to this sample.");
  await expect(play).toHaveAccessibleName(/^Play /);
  await page.unroute(recording);
  await play.click();
  await expect.poll(() => page.locator("#voice").evaluate(audio => audio.currentTime)).toBeGreaterThan(0.1);

  await page.route(recording, route => route.abort());
  await page.goto("/transcribe");
  await expect(page.getByRole("button", { name: "How it works" })).toBeVisible();
  const clip = page.locator(".result-example audio");
  const failed = page.waitForEvent("requestfailed", request => recording.test(request.url()));
  await clip.evaluate(audio => audio.play().catch(() => {}));
  await failed;
  await expect.poll(() => clip.evaluate(audio => [audio.error, audio.paused, audio.preload])).toEqual([null, true, "none"]);
  await page.unroute(recording);
  await clip.evaluate(audio => audio.play());
  await expect.poll(() => clip.evaluate(audio => audio.currentTime)).toBeGreaterThan(0.1);
});
