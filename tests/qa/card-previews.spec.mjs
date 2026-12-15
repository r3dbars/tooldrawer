import { test, expect, fits } from "./fixture.mjs";

test("@site @examples play local examples on demand, one at a time", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const audio = [];
  page.on("request", request => {
    if (request.resourceType() === "media") audio.push(request.url());
  });
  await page.goto("/?classic=1#drawer");
  const group = page.locator("#liveGroup");
  await expect(group.locator(".card-preview:visible")).toHaveCount(5);
  await expect(group.locator("[data-app=transcribe] .clip-transcript")).toContainText("Now we have a studio.");
  expect(audio).toEqual([]);
  for (const name of ["voiceover sample", "transcript recording", "original noisy audio", "enhanced audio"]) {
    await group.getByRole("button", { name: "Play " + name }).click();
    await page.waitForFunction(() => !player.paused && player.currentTime > 0);
    await expect(group.locator("[data-playing]")).toHaveCount(1);
    await expect(group.locator("[data-playing]")).toHaveAccessibleName("Stop " + name);
    await expect(page).toHaveURL(/\/\?classic=1#drawer$/);
  }
  await page.locator("#toolSearch").fill("remove background");
  expect(await page.evaluate(() => player.paused)).toBe(true);
  await expect(group.locator("[data-playing]")).toHaveCount(0);
  await expect(group.locator(".app-card:visible").first()).toHaveAttribute("data-app", "cutout");
  await expect(group.locator(".card-preview:visible")).toHaveCount(0);
  await expect(group.locator(".app-card:visible").first().getByRole("link")).toHaveAttribute("href", "/cutout");
  await page.locator("#clearSearch").click();
  await expect(group.locator(".app-card:visible")).toHaveCount(6);
  await expect(group.locator("#preview-cutout input")).toHaveAccessibleName(/headphones/);
  await expect(group.locator(".app-card").first()).toHaveAttribute("data-app", "voice");
});

test("@site @examples @mobile scroll through five demos and compare by touch and keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/?classic=1#drawer");
  const cards = page.locator(".feature");
  await expect(cards).toHaveCount(5);
  for (const card of await cards.all()) {
    const preview = card.locator(".card-preview");
    await card.evaluate(c => c.scrollIntoView({ behavior: "instant" }));
    await expect(preview).toBeInViewport({ ratio: .9 });
    const slider = preview.getByRole("slider");
    if (await slider.count()) {
      await preview.locator("img").evaluateAll(images => Promise.all(images.map(image => image.decode())));
      await slider.tap({ position: { x: 70, y: 60 } });
      expect(Number(await slider.inputValue())).toBeLessThan(40);
      await slider.press("End");
      await expect(slider).toHaveAttribute("aria-valuetext", "100% original");
      await slider.press("Home");
      await expect(slider).toHaveAttribute("aria-valuetext", "0% original");
      const split = await preview.locator(".split").boundingBox();
      expect(Math.abs(split.x - (await preview.boundingBox()).x)).toBeLessThan(2);
    } else {
      const play = preview.locator("[data-clip]").first();
      await play.tap();
      await page.waitForFunction(() => !player.paused && player.currentTime > 0);
      await play.tap();
      expect(await page.evaluate(() => player.paused)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  }
  await fits(page);
});

test("@site @examples voice sample follows the spoken line and resets on stop", async ({ page }) => {
  await page.goto("/?classic=1#show-voice");
  const preview = page.locator("#preview-voice");
  const lines = preview.locator(".script-line span");
  await expect(lines.first()).toBeVisible();
  await preview.getByRole("button").click();
  await expect(lines.last()).toBeVisible({ timeout: 7000 });
  await expect(lines.first()).toBeHidden();
  await preview.getByRole("button").click();
  await expect(lines.first()).toBeVisible();
});

test("@site @examples comparison motion yields to touch and respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/?classic=1#show-cutout");
  const cutout = page.locator("#preview-cutout input");
  await expect.poll(() => cutout.inputValue()).not.toBe("50");
  await cutout.press("End");
  await page.waitForTimeout(200);
  expect(await cutout.inputValue()).toBe("100");
  await page.emulateMedia({ reducedMotion: "reduce" });
  const upscale = page.locator("#preview-upscale input");
  await upscale.scrollIntoViewIfNeeded();
  await page.waitForTimeout(400);
  expect(await upscale.inputValue()).toBe("50");
});

test("@site @examples missing assets leave working links and let visitors retry audio", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.route("**/examples/headphones.webp", route => route.abort());
  await page.route("**/examples/speech/v1/af_heart-radio.mp3", route => route.abort(), { times: 1 });
  await page.goto("/?classic=1#drawer");
  await page.locator("#show-cutout").scrollIntoViewIfNeeded();
  await expect(page.locator("#preview-cutout")).toHaveAttribute("hidden", "");
  const play = page.getByRole("button", { name: "Play voiceover sample" });
  await play.click();
  await expect(page.locator("#toast")).toContainText("Try again");
  await play.click();
  await page.waitForFunction(() => !player.paused && player.currentTime > 0);
  await page.getByRole("button", { name: "Stop voiceover sample" }).click();
  expect(await page.evaluate(() => player.paused)).toBe(true);
  await page.locator('a[data-tool-card][href="/cutout"]').click();
  await expect(page).toHaveURL(/\/cutout$/);
});
