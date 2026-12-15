import { test, expect, fits } from "./fixture.mjs";

test("@site @examples play local examples on demand, one at a time", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const audio = [];
  page.on("request", request => {
    if (request.resourceType() === "media") audio.push(request.url());
  });
  await page.goto("/#drawer");
  const group = page.locator("#liveGroup");
  await expect(group.locator(".card-preview:visible")).toHaveCount(6);
  await expect(group.locator("[data-app=transcribe] .clip-transcript")).toContainText("I could hear the ocean.");
  expect(audio).toEqual([]);
  for (const name of ["voiceover sample", "transcript recording", "original noisy audio", "enhanced audio"]) {
    await group.getByRole("button", { name: "Play " + name }).click();
    await page.waitForFunction(() => !player.paused && player.currentTime > 0);
    await expect(group.locator("[data-playing]")).toHaveCount(1);
    await expect(group.locator("[data-playing]")).toHaveAccessibleName("Stop " + name);
    await expect(page).toHaveURL(/\/#drawer$/);
  }
  await page.locator("#toolSearch").fill("remove background");
  expect(await page.evaluate(() => player.paused)).toBe(true);
  await expect(group.locator("[data-playing]")).toHaveCount(0);
  await expect(group.locator(".app-card:visible").first()).toHaveAttribute("data-app", "cutout");
  await expect(group.locator(".app-card:visible").first().getByRole("slider")).toHaveAccessibleName(/headphones/);
  await page.locator("#clearSearch").click();
  await expect(group.locator(".app-card:visible")).toHaveCount(6);
  await expect(group.locator(".app-card").first()).toHaveAttribute("data-app", "voice");
});

test("@site @examples @mobile expand each example and compare both images with touch and keyboard", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/#drawer");
  const cards = page.locator(".app-card");
  await expect(cards).toHaveCount(6);
  for (const card of await cards.all()) {
    const toggle = card.locator(".preview-toggle");
    const preview = card.locator(".card-preview");
    await expect(preview).toBeHidden();
    await toggle.tap();
    await expect(preview).toBeVisible();
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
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
    } else if (await card.getAttribute("data-app") === "youtube") {
      await expect(preview.locator(".clip-transcript")).toContainText("00:12");
    } else {
      await preview.locator("[data-clip]").first().tap();
      await page.waitForFunction(() => !player.paused && player.currentTime > 0);
    }
    await fits(page);
    await toggle.tap();
    await expect(preview).toBeHidden();
    expect(await page.evaluate(() => player.paused)).toBe(true);
  }
});

test("@site @examples missing assets leave working links and let visitors retry audio", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await page.route("**/examples/headphones.webp", route => route.abort());
  await page.route("**/examples/speech/v1/af_heart-radio.mp3", route => route.abort(), { times: 1 });
  await page.goto("/#drawer");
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
