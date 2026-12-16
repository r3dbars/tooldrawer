import { test, expect } from "./fixture.mjs";

// Drives a real touch sequence through the Chrome DevTools Protocol, because
// Playwright's touchscreen only taps. Uses the QA config baseURL and touch emulation.
test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

test("@site @mobile @touch dragging across the upscale demo moves its comparison slider", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Touch drag uses the Chrome DevTools Protocol");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?atelier=1#show-upscale");

  const slider = page.locator(".compare.upscale input[type=range]");
  await slider.scrollIntoViewIfNeeded();
  await expect(slider).toBeVisible();
  await expect.poll(() => slider.inputValue()).toBe("50");

  const box = await slider.boundingBox();
  const y = box.y + box.height / 2;
  const from = box.x + box.width * 0.5;
  const to = box.x + box.width * 0.85;
  const scrollY = await page.evaluate(() => scrollY);

  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x) => cdp.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }],
  });
  await touch("touchStart", from);
  for (let i = 1; i <= 10; i++) await touch("touchMove", from + (to - from) * i / 10);
  await touch("touchEnd");

  await expect.poll(async () => Number(await slider.inputValue())).toBeGreaterThan(70);
  expect(await slider.getAttribute("aria-valuetext")).not.toBe("50% original");
  expect(await page.evaluate(() => scrollY)).toBe(scrollY);
  expect(await page.evaluate(() => [scrollX, document.documentElement.scrollWidth <= innerWidth])).toEqual([0, true]);
});

test("@site @mobile @touch a vertical swipe over a comparison scrolls without moving the divider", async ({page}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?atelier=1#show-cutout");
  const slider = page.locator(".compare.cutout input");
  await slider.evaluate(el => el.scrollIntoView({block:"center"}));
  const rect = await slider.boundingBox();
  const top = await page.evaluate(() => scrollY);
  const x = rect.x + rect.width * .22, y = rect.y + rect.height * .7;
  const session = await page.context().newCDPSession(page);
  const touch = (type, dy) => session.send("Input.dispatchTouchEvent", {
    type, touchPoints: type === "touchEnd" ? [] : [{ x, y: y - dy, id: 1 }]
  });
  await touch("touchStart", 0);
  for (let dy = 10; dy <= 100; dy += 10) await touch("touchMove", dy);
  await touch("touchEnd");
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(top + 20);
  await expect(slider).toHaveValue("50");
  await expect(slider).toHaveAttribute("aria-valuetext", "50% original");
});
