import { test, expect } from "./fixture.mjs";

// Real touch sequences go through the Chrome DevTools Protocol, because
// Playwright's touchscreen only taps. Covers the first homepage waveform.
test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

async function waveform(page, paused) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?atelier=1");
  const listen = page.locator("#show-voice .listen");
  const seek = page.locator("#show-voice .track input");
  await expect(seek).toHaveAttribute("aria-label", "Seek in Text to Speech sample");
  await seek.evaluate((el) => el.scrollIntoView({ block: "center" }));
  if (paused) {
    await listen.click();
    await expect(listen).toHaveAttribute("aria-label", "Pause Text to Speech sample");
    await listen.click();
    await expect(listen).toHaveAttribute("aria-label", "Play Text to Speech sample");
  }
  const box = await seek.boundingBox();
  const value = Number(await seek.inputValue());
  const start = { x: box.x + Math.max(4, (box.width * value) / 1000), y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, x, y) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: type === "touchEnd" ? [] : [{ x, y, id: 1 }],
    });
  const drag = async (dx, dy) => {
    await touch("touchStart", start.x, start.y);
    for (let i = 1; i <= 10; i++) await touch("touchMove", start.x + (dx * i) / 10, start.y + (dy * i) / 10);
    await touch("touchEnd");
  };
  return { seek, box, value, drag, scroll: () => page.evaluate(() => scrollY) };
}

for (const paused of [false, true]) {
  const state = paused ? "paused" : "ready";

  test(`@craft @site @mobile @touch dragging the first homepage waveform seeks while ${state}`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Touch drag uses the Chrome DevTools Protocol");
    const { seek, box, value, drag, scroll } = await waveform(page, paused);
    const text = await seek.getAttribute("aria-valuetext");
    const top = await scroll();
    await drag(box.width * 0.6, 0);
    await expect.poll(async () => Number(await seek.inputValue())).toBeGreaterThan(value + 400);
    await expect(seek).not.toHaveAttribute("aria-valuetext", text);
    expect(await scroll()).toBe(top);
    expect(await page.evaluate(() => [scrollX, document.documentElement.scrollWidth <= innerWidth])).toEqual([
      0,
      true,
    ]);
    if (paused)
      await expect(page.locator("#show-voice .listen")).toHaveAttribute("aria-label", "Play Text to Speech sample");
  });

  test(`@craft @site @mobile @touch a vertical swipe over the first homepage waveform scrolls without seeking while ${state}`, async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "Touch drag uses the Chrome DevTools Protocol");
    const { seek, value, drag, scroll } = await waveform(page, paused);
    const text = await seek.getAttribute("aria-valuetext");
    const top = await scroll();
    await drag(0, -100);
    await expect.poll(scroll).toBeGreaterThan(top + 20);
    expect(Number(await seek.inputValue())).toBe(value);
    await expect(seek).toHaveAttribute("aria-valuetext", text);
  });
}
