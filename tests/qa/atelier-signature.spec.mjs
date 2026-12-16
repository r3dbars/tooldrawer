import { test, expect } from "./fixture.mjs";
test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false });

async function mount(page, reducedMotion = "no-preference") {
  await page.emulateMedia({ reducedMotion });
  await page.goto("/?atelier=1");
  await page.locator("svg[data-signature]").scrollIntoViewIfNeeded();
  // Watch the dots from the moment the script swaps its paths for circles, and keep
  // the peak movement per region so assertions don't depend on a lucky frame.
  await page.evaluate(() => {
    const svg = document.querySelector("svg[data-signature]");
    const box = svg.viewBox.baseVal;
    const mid = { x: box.width / 2, y: box.height * 0.44 };
    const orig = new Map();
    const fresh = () => ({ left: 0, right: 0, outer: 0, all: 0, swell: 1, glow: 0, pegOpacity: false });
    let peak = fresh();
    new MutationObserver(records => {
      for (const r of records) for (const g of r.addedNodes) {
        if (g.nodeName !== "g") continue;
        const base = Number(g.getAttribute("fill-opacity") || 1);
        for (const c of g.children) orig.set(c, {
          cx: c.getAttribute("cx"), cy: c.getAttribute("cy"), r: c.getAttribute("r"), hole: base < 1, base,
        });
      }
    }).observe(svg, { childList: true });
    (function sample() {
      for (const [c, o] of orig) {
        const shift = Math.hypot(c.getAttribute("cx") - o.cx, c.getAttribute("cy") - o.cy);
        const x = +o.cx, y = +o.cy;
        peak.all = Math.max(peak.all, shift);
        if (x < 640) peak.left = Math.max(peak.left, shift);
        if (x > box.width - 640) peak.right = Math.max(peak.right, shift);
        // Keyboard focus swells dots within 450 board units of the middle; beyond
        // that only a ripple can move them.
        if (Math.hypot(x - mid.x, y - mid.y) > 520) peak.outer = Math.max(peak.outer, shift);
        peak.swell = Math.max(peak.swell, c.getAttribute("r") / o.r);
        const op = c.getAttribute("fill-opacity");
        if (op !== null && !o.hole) peak.pegOpacity = true;
        if (op !== null && o.hole) peak.glow = Math.max(peak.glow, op - o.base);
      }
      requestAnimationFrame(sample);
    })();
    window.__signature = {
      peak: () => peak,
      clear: () => { peak = fresh(); },
      circles: () => orig.size,
      paths: () => svg.querySelectorAll(":scope > path").length,
      restored: () => orig.size > 0 && [...orig].every(([c, o]) =>
        c.getAttribute("cx") === o.cx && c.getAttribute("cy") === o.cy && c.getAttribute("r") === o.r &&
        !c.hasAttribute("fill-opacity")),
    };
  });

  const board = page.locator("svg[data-signature]");
  await expect(board).toHaveAttribute("role", "button");
  return board;
}

const peak = page => page.evaluate(() => window.__signature.peak());
const restored = page => page.evaluate(() => window.__signature.restored());
const clear = page => page.evaluate(() => window.__signature.clear());

test("@site @atelier homepage signature ripples outward from a click and settles", async ({ page }) => {
  const board = await mount(page);
  await expect(board).toHaveAttribute("tabindex", "0");
  await expect(board).toHaveAttribute("aria-label", "ToolDrawer. Send a wave across the dots");
  expect(await board.getAttribute("aria-labelledby")).toBeNull();
  expect(await page.evaluate(() => window.__signature.paths())).toBeGreaterThan(0);

  const box = await board.boundingBox();
  await board.click({ position: { x: 12, y: box.height / 2 } });
  expect(await page.evaluate(() => window.__signature.paths())).toBe(0);
  expect(await page.evaluate(() => window.__signature.circles())).toBeGreaterThan(400);

  // The wave starts at the far left and crosses the whole board.
  await expect.poll(async () => (await peak(page)).left, { timeout: 3000 }).toBeGreaterThan(2);
  await expect.poll(async () => (await peak(page)).right, { timeout: 4000 }).toBeGreaterThan(0.5);
  const seen = await peak(page);
  expect(seen.swell).toBeGreaterThan(1.05);
  expect(seen.glow).toBeGreaterThan(0.05);
  expect(seen.pegOpacity).toBe(false);

  // Leaving the board ends the hover lens; every dot returns to its exact place.
  await page.mouse.move(640, 20);
  await expect.poll(() => restored(page), { timeout: 6000 }).toBe(true);
});

test("@site @atelier @keyboard homepage signature ripples on Enter and on Space release", async ({ page }) => {
  const board = await mount(page);
  await page.locator('footer a[href="#top"]').focus();
  await page.keyboard.press("Tab");
  await expect(board).toBeFocused();
  expect(await board.evaluate(el => el.matches(":focus-visible"))).toBe(true);

  // Focus alone swells the middle but never reaches the outer dots.
  await expect.poll(async () => (await peak(page)).all, { timeout: 3000 }).toBeGreaterThan(0.5);
  await page.waitForTimeout(500);
  expect((await peak(page)).outer).toBe(0);

  await page.keyboard.press("Enter");
  await expect.poll(async () => (await peak(page)).left, { timeout: 4000 }).toBeGreaterThan(0.5);
  await expect.poll(async () => (await peak(page)).right, { timeout: 4000 }).toBeGreaterThan(0.5);

  // Let the Enter wave leave the board, then hold Space: nothing runs and the page
  // doesn't scroll until the key comes up, like a native button.
  await page.waitForTimeout(2500);
  await clear(page);
  const top = await page.evaluate(() => scrollY);
  await page.keyboard.down(" ");
  await page.waitForTimeout(600);
  expect((await peak(page)).outer).toBe(0);
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await page.keyboard.up(" ");
  await expect.poll(async () => (await peak(page)).outer, { timeout: 4000 }).toBeGreaterThan(0.5);
  expect(await page.evaluate(() => scrollY)).toBe(top);
  await expect(board).toBeFocused();

  await page.keyboard.press("Shift+Tab");
  await expect(board).not.toBeFocused();
  await expect.poll(() => restored(page), { timeout: 6000 }).toBe(true);
});

test("@site @atelier @keyboard homepage signature only brightens holes with reduced motion", async ({ page }) => {
  const board = await mount(page, "reduce");
  const top = await page.evaluate(() => scrollY);

  // No hover lens: moving across the board leaves the original artwork untouched.
  const box = await board.boundingBox();
  for (const f of [0.1, 0.5, 0.9]) await page.mouse.move(box.x + box.width * f, box.y + box.height / 2, { steps: 4 });
  await page.waitForTimeout(400);
  expect(await page.evaluate(() => window.__signature.paths())).toBeGreaterThan(0);
  expect(await page.evaluate(() => window.__signature.circles())).toBe(0);

  await board.click({ position: { x: 12, y: box.height / 2 } });
  await expect.poll(async () => (await peak(page)).glow, { timeout: 3000 }).toBeGreaterThan(0.2);
  await expect.poll(() => restored(page), { timeout: 4000 }).toBe(true);
  // No dot moved or grew and no peg changed opacity.
  const still = seen => {
    expect(seen.all).toBe(0);
    expect(seen.swell).toBe(1);
    expect(seen.pegOpacity).toBe(false);
  };
  still(await peak(page));

  await clear(page);
  await board.focus();
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await peak(page)).glow, { timeout: 3000 }).toBeGreaterThan(0.2);
  await expect.poll(() => restored(page), { timeout: 4000 }).toBe(true);
  still(await peak(page));
  expect(await page.evaluate(() => scrollY)).toBe(top);
});
