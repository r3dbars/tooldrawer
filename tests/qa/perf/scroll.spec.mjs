import { test, expect } from "../fixture.mjs";
import { websiteApps } from "../../../src/website.js";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 3 });

test("@mobile the very first swipe carries through the title into the tour", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "This test sends touch input via CDP");
  await page.goto("/?tour=1");
  await expect(page.locator(".word.running")).toBeVisible();
  const art = page.locator(".drawer-art > canvas");
  await expect(art).toHaveCount(1);
  await expect(art).not.toHaveAttribute("data-painted", "");
  await expect(page.locator(".drawer-art button:not([hidden])")).toHaveCount(0);
  const session = await page.context().newCDPSession(page);
  const send = (type, y) => session.send("Input.dispatchTouchEvent", {
    type, touchPoints: y ? [{ x: 185, y, id: 1 }] : [],
  });
  await send("touchStart", 540);
  for (const y of [524, 490, 448, 420, 391, 370, 360, 356]) await send("touchMove", y);
  await send("touchEnd");
  await expect(page.locator(".opening")).toBeVisible();
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(80);
  await expect(page.locator(".mast .skip")).toBeVisible();
  await expect(page.locator(".mast .home-mark")).toBeHidden();
  // The drawer art paints once the tour reaches it.
  await page.locator(".drawer-art").scrollIntoViewIfNeeded();
  await expect(art).toHaveAttribute("data-painted", "");
  await expect(page.locator(".drawer-art").getByRole("button")).toHaveCount(4);
  // Skip leaves the tour for the scrolling homepage's drawer (tour-exit.spec.mjs covers the details).
  await page.locator(".mast .skip").click();
  await page.waitForURL(url => url.pathname === "/" && url.hash === "#drawer" && !url.searchParams.has("tour"));
  await expect(page.locator("#drawer")).toBeInViewport();
});

test("@mobile the tour has stable spacing as browser controls move", async ({ page }) => {
  await page.goto("/#story");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".opening.ready")).toBeVisible();
  await page.locator(".bridge").evaluate(node => Promise.all(node.getAnimations()
    .filter(a => a.timeline === document.timeline).map(a => a.finished)));
  const outcome = await page.evaluate(async () => {
    const next = () => new Promise(requestAnimationFrame);
    await next();
    await next();
    const panel = document.querySelector("#again");
    const bridge = document.querySelector(".bridge");
    const first = bridge.getBoundingClientRect().top + scrollY;
    const top = panel.getBoundingClientRect().top + scrollY;
    const height = innerHeight;
    // Model a change to the visible viewport with the same small viewport
    // (100svh). A desktop browser resize would change both at once.
    Object.defineProperty(window, "innerHeight", { configurable: true, value: height - 86 });
    try {
      window.scrollTo({ top: 70, behavior: "instant" });
      await next();
      await next();
      return {
        shift: panel.getBoundingClientRect().top + scrollY - top,
        hold: bridge.getBoundingClientRect().top + scrollY - first,
      };
    } finally {
      delete window.innerHeight;
    }
  });
  expect(Math.abs(outcome.shift)).toBeLessThan(1);
  expect(outcome.hold).toBeGreaterThan(30);
  expect(outcome.hold).toBeLessThan(55);
});

test("@mobile native scrolling keeps the plug moving and reuses the drawer across the tour boundary", async ({ page }) => {
  await page.goto("/#story");
  test.skip(!await page.evaluate(() => !!window.ScrollTimeline && "rangeStart" in Animation.prototype),
    "This engine uses the event-driven fallback");
  await page.evaluate(() => document.fonts.ready);
  await expect(page.locator(".opening.ready")).toBeVisible();
  const bridge = page.locator(".bridge");
  await bridge.evaluate(node => Promise.all(node.getAnimations()
    .filter(a => a.timeline === document.timeline).map(a => a.finished)));
  const travel = await page.locator(".bridge-path").evaluateHandle(node => node.getAnimations()[0]);
  const hold = await bridge.evaluate(async node => {
    const position = () => node.getBoundingClientRect().top + scrollY;
    const frame = window.requestAnimationFrame;
    const start = position();
    window.requestAnimationFrame = () => 0;
    try {
      scrollBy({ top: 100, behavior: "instant" });
      await new Promise(resolve => frame(() => frame(resolve)));
      return position() - start;
    } finally {
      window.requestAnimationFrame = frame;
    }
  });
  expect(hold).toBeGreaterThan(52);
  expect(hold).toBeLessThan(61);
  await page.evaluate(() => dispatchEvent(new Event("scroll")));
  await expect(bridge).toHaveClass(/lit/);
  // A change in label height must not restart a live scroll animation.
  await bridge.evaluate(async node => {
    node.style.paddingBottom = "15px";
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    node.style.removeProperty("padding-bottom");
  });
  expect(await travel.evaluate(a => a.playState !== "idle" && a.effect.target.getAnimations().includes(a))).toBe(true);
  await travel.dispose();
  const cross = offset => page.locator(".welcome").evaluate((el, delta) => {
    const y = el.getBoundingClientRect().top + scrollY - document.querySelector(".mast").offsetHeight;
    scrollTo({ top: y + delta, behavior: "instant" });
  }, offset);
  await cross(-170);
  const art = page.locator(".drawer-layers");
  await expect(art).toBeVisible();
  await expect(page.locator(".mast .skip")).toBeVisible();
  const stack = await art.elementHandle();
  for (const offset of [55, -60, 130]) {
    await cross(offset);
    await expect(page.locator(".mast .skip")).toBeVisible({ visible: offset < 0 });
    expect(await stack.evaluate(node => node.isConnected)).toBe(true);
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(art).toHaveCount(0);
  await expect.poll(() => page.locator(".bridge-path").evaluate(node => node.getAnimations({ subtree: true }).length)).toBe(0);
});

test("@mobile drawer tracks the CSS box, batches scroll and stays idle below the fold", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("td-intro-seen", "1"));
  await page.goto("/?classic=1");
  await page.evaluate(() => document.fonts.ready);
  const art = page.locator(".drawer-art > canvas");
  await expect(art).toHaveAttribute("data-painted", "");
  for (const viewport of [{ width: 390, height: 844 }, { width: 844, height: 390 }]) {
    await page.setViewportSize(viewport);
    await expect.poll(() => art.evaluate(canvas => {
      const width = canvas.getBoundingClientRect().width;
      return canvas.width >= width && canvas.width <= Math.ceil(2 * width);
    })).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  // Measure steady-state scrolling after the one-shot canvas reveal.
  if (await page.locator(".drawer-layers").count()) {
    await expect(page.locator(".drawer-art")).toHaveAttribute("data-layered", "");
  }
  const result = await art.evaluate(async canvas => {
    const tick = () => new Promise(requestAnimationFrame);
    await tick();
    await tick();
    const surfaces = [...canvas.parentElement.querySelectorAll("canvas")];
    const layered = canvas.parentElement.hasAttribute("data-layered");
    const pixels = surfaces.reduce((sum, part) => sum + part.width * part.height, 0);
    const hero = document.querySelector(".welcome").offsetHeight;
    const list = document.querySelector("#liveGroup").getBoundingClientRect();
    let paints = 0;
    for (const part of surfaces) {
      const ctx = part.getContext("2d"), clear = ctx.clearRect;
      ctx.clearRect = function (...args) { paints++; return clear.apply(this, args); };
    }
    for (let step = 8; step <= 30; step++) {
      scrollTo({ top: hero * step / 100, behavior: "instant" });
      dispatchEvent(new Event("scroll"));
    }
    const sync = paints;
    await tick();
    await tick();
    const merged = paints;
    scrollTo({ top: list.top, behavior: "instant" });
    await tick();
    await tick();
    paints = 0;
    for (const fraction of [.05, .15, .4, .75, .55, .08]) {
      scrollTo({ top: list.top + list.height * fraction, behavior: "instant" });
      await tick();
    }
    await tick();
    return { sync, merged, below: paints, layered, pixels, area: canvas.width * canvas.height };
  });
  expect(result).toMatchObject({ sync: 0, merged: result.layered ? 0 : 1, below: 0 });
  expect(result.pixels).toBeLessThan(result.area * 2.5);
  await expect(page.locator(".action-track")).toHaveAttribute("data-docked", "");
  await expect(page.locator(".mast")).toBeInViewport();
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.locator(".drawer-art").getByRole("button")).toHaveCount(4);
  await expect(page.locator(".tour")).toBeVisible();
});

test("@mobile the website catalog uses the phone artwork and the drag target matches Transcribe", async ({ page }) => {
  await page.goto("/?classic=1#drawer");
  const images = page.locator(".grid-live a[data-tool-card] img");
  await expect(images).toHaveCount(Object.keys(websiteApps).length);
  const mismatches = await images.evaluateAll(async nodes => {
    await Promise.all(nodes.map(image => {
      image.loading = "eager";
      return image.decode();
    }));
    return nodes.filter(image => image.currentSrc !== new URL("/art/flat/" + image.closest("[data-tool]").dataset.tool + ".svg", location.href).href)
      .map(image => image.src);
  });
  expect(mismatches).toEqual([]);
  await expect(page.locator(".drop-veil img")).toHaveAttribute("src", "/art/flat/transcribe.svg");
});

test("@mobile the logo follows native scrolling even when the page misses animation frames", async ({ page }) => {
  await page.goto("/?classic=1#top");
  await page.evaluate(() => document.fonts.ready);
  const mark = page.locator(".home-mark");
  test.skip(!await page.evaluate(() => !!window.ScrollTimeline && "rangeStart" in Animation.prototype),
    "This engine uses the event-driven fallback");
  await expect.poll(() => mark.evaluate(el => el.getAnimations().length)).toBe(1);
  await expect(page.locator(".drawer-art")).toHaveAttribute("data-layered", "");
  const views = await mark.evaluate(async logo => {
    const heading = document.querySelector(".welcome h1");
    const art = document.querySelector(".drawer-art");
    const front = art.querySelector('[data-part="front"]');
    const height = document.querySelector(".welcome").offsetHeight;
    const frame = window.requestAnimationFrame;
    const views = [];
    // Hold the JS scroll handler until after the compositor has moved the page.
    // A sticky mark driven by that handler alone would overlap the headline.
    window.requestAnimationFrame = () => 0;
    try {
      for (const fraction of [0, .17, .39, .5, 0]) {
        scrollTo({ top: height * fraction, behavior: "instant" });
        await new Promise(resolve => frame(() => frame(resolve)));
        const rect = logo.getBoundingClientRect();
        views.push({ width: rect.width, artWidth: art.offsetWidth, gap: heading.getBoundingClientRect().top - rect.bottom,
          handle: front.getBoundingClientRect().top - art.getBoundingClientRect().top,
          alpha: Number(getComputedStyle(heading).opacity) });
      }
    } finally {
      window.requestAnimationFrame = frame;
    }
    return views;
  });
  const [start, moving, closing, compact, back] = views;
  expect(moving.width).toBeLessThan(start.width);
  expect(moving.alpha).toBeGreaterThan(.9);
  expect(moving.gap).toBeGreaterThan(8);
  expect(compact.width).toBeLessThan(moving.width);
  // The perspective slide covers 13.4% of the square canvas, at any size.
  expect(start.handle - compact.handle).toBeCloseTo(start.artWidth * .134, 0);
  expect(Math.abs(closing.handle - compact.handle)).toBeLessThan(1);
  expect(closing.alpha).toBeLessThan(moving.alpha);
  expect(back.handle).toBeCloseTo(start.handle, 1);
  expect(compact.alpha).toBe(0);
  expect(back.width).toBeCloseTo(start.width, 1);
  expect(back.alpha).toBe(1);
});

test("@mobile the moving drawer keeps each tile tappable and respects motion changes", async ({ page }) => {
  await page.goto("/?classic=1#top");
  test.skip(!await page.evaluate(() => !!window.ScrollTimeline && "rangeStart" in Animation.prototype),
    "The canvas fallback has its own interaction test");
  const art = page.locator(".drawer-art");
  const live = art.locator(":scope > canvas");
  const layers = art.locator(".drawer-layers");
  const controls = art.getByRole("button");
  await expect(layers).toBeVisible();
  const blank = await layers.locator("canvas").evaluateAll(parts => parts.filter(part => {
    const ctx = part.getContext("2d");
    return !ctx.getImageData(0, 0, part.width, part.height).data.some((v, i) => i % 4 === 3 && v > 128);
  }).map(part => part.dataset.part));
  expect(blank).toEqual([]);
  await expect(controls).toHaveCount(4);
  if (await page.evaluate(() => !matchMedia("(any-hover: hover)").matches)) {
    await controls.last().dispatchEvent("pointerenter", { pointerType: "mouse" });
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(live).toBeHidden();
  }
  for (const control of await controls.all()) {
    await control.tap();
    await expect(live).toBeVisible();
    await expect(layers).toBeVisible();
    await expect(live).toBeHidden();
  }
  await controls.first().tap();
  await expect(live).toBeVisible();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(layers).toHaveCount(0);
  await expect(live).toBeVisible();
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect(layers).toBeVisible();
  const scroll = fraction => page.locator(".welcome").evaluate((el, f) => {
    scrollTo({ top: el.offsetHeight * f, behavior: "instant" });
  }, fraction);
  await scroll(.23);
  await expect(controls).toHaveCount(1);
  await expect(controls).toHaveAccessibleName("Nudge drawer");
  await scroll(.45);
  await controls.first().tap();
  await expect(live).toBeVisible();
  await expect(layers).toBeVisible();
  await scroll(0);
  await expect(controls).toHaveCount(4);
});

test("@mobile the setup button leaves the toolbar in sync with the tool count", async ({ page }) => {
  await page.goto("/?classic=1#top");
  await page.evaluate(() => document.fonts.ready);
  await page.locator("#liveGroup").evaluate(el => el.scrollIntoView({ behavior: "instant" }));
  const track = page.locator(".action-track");
  await expect(track).toHaveAttribute("data-docked", "");
  const delta = await track.evaluate(async el => {
    const count = document.querySelector("#drawer > h2");
    const frame = window.requestAnimationFrame;
    // The page can move before the next JS frame on an iPhone. The button
    // must move with its row as soon as the row is below the toolbar.
    window.requestAnimationFrame = () => 0;
    try {
      scrollBy({ top: count.getBoundingClientRect().top - 118, behavior: "instant" });
      await new Promise(resolve => frame(() => frame(resolve)));
      return el.querySelector(".btn").getBoundingClientRect().top - count.getBoundingClientRect().top;
    } finally {
      window.requestAnimationFrame = frame;
    }
  });
  expect(Math.abs(delta)).toBeLessThan(1);
});

test("@mobile the toolbar still works without scroll timelines", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "ScrollTimeline", { value: undefined }));
  await page.goto("/?classic=1#top");
  const mark = page.locator(".home-mark");
  await expect(page.locator(".drawer-art canvas")).toHaveAttribute("data-painted", "");
  const initial = await mark.boundingBox();
  await page.locator("#liveGroup").evaluate(el => el.scrollIntoView({ behavior: "instant" }));
  await expect(page.locator(".tour")).toBeHidden();
  const compact = await mark.boundingBox();
  const tools = await page.locator(".catalog-links a:not(.tour)").first().boundingBox();
  expect(compact.width).toBeLessThan(initial.width);
  // The compact mark fills the toolbar up to its 13px gap before Tools.
  expect(tools.x - compact.x - compact.width).toBeCloseTo(13, 0);
  await expect(page.locator(".welcome h1")).toHaveCSS("opacity", "0");
  await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
  await expect(page.locator(".tour")).toBeVisible();
  await expect(page.locator(".welcome h1")).toHaveCSS("opacity", "1");
  await expect.poll(async () => (await mark.boundingBox()).width).toBeCloseTo(initial.width, 1);
});

test("@mobile a vertical swipe over a photo comparison scrolls the page without changing the split", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "This test sends touch input via CDP");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/?classic=1#show-cutout");
  const slider = page.locator("#preview-cutout input");
  await slider.evaluate(el => el.scrollIntoView({ block: "center", behavior: "instant" }));
  const box = await slider.boundingBox();
  const initial = await page.evaluate(() => scrollY);
  const session = await page.context().newCDPSession(page);
  for (let step = 0; step <= 10; step++) {
    await session.send("Input.dispatchTouchEvent", {
      type: step ? "touchMove" : "touchStart",
      touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height * .65 - step * 12 }],
    });
  }
  await session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(initial + 70);
  await expect(slider).toHaveValue("50");
});
