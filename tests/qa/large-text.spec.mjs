import { test, expect } from "./fixture.mjs";

// A page zoomed to 200% on a phone is about 195 px wide. Larger text alone keeps the
// width and doubles the words. Either way every key and link stays on the screen.
const outside = page => page.evaluate(() =>
  [...document.querySelectorAll("#topbar :is(a,button), main:not([hidden]) :is(.td-keys button,.pick)")]
    .filter(node => node.checkVisibility())
    .map(node => [node, node.getBoundingClientRect(), node.querySelector(".cap")])
    .filter(([, box, cap]) => box.left < 0 || box.right > innerWidth || box.width < 40 || box.height < 44 ||
      cap && (cap.scrollWidth > cap.clientWidth + 1 || cap.scrollHeight > cap.clientHeight + 1))
    .map(([node, box]) => `${node.getAttribute("aria-label") || node.textContent.trim()} ${Math.round(box.left)}-${Math.round(box.right)}`));

test.use({ isMobile: true, hasTouch: true });

test("@voice @transcribe keys and the top bar stay on screen when a phone page is zoomed", async ({ page }) => {
  await page.setViewportSize({ width: 195, height: 422 });
  for (const [path, key] of [["/voice", "#v-playBtn"], ["/transcribe", "#tx-pickBtn"], ["/clean-audio", ".pick"]]) {
    await page.goto(path);
    await expect(page.locator(`main:not([hidden]) ${key}`).first()).toBeVisible();
    await expect.poll(() => outside(page), path).toEqual([]);
  }
});

test("@voice @transcribe keys and the top bar stay on screen with text at 200%", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const [path, key] of [["/voice", "#v-playBtn"], ["/transcribe", "#tx-pickBtn"], ["/clean-audio", ".pick"]]) {
    await page.goto(path);
    await expect(page.locator(`main:not([hidden]) ${key}`).first()).toBeVisible();
    await page.addStyleTag({ content: "html{-webkit-text-size-adjust:200%!important;text-size-adjust:200%!important}" });
    await expect.poll(() => outside(page), path).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(390);
  }
});
