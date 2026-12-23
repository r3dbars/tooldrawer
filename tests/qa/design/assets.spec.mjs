import { test, expect } from "../fixture.mjs";
import { DRAWERS } from "../../../src/tools/drawers.js";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

async function openWithoutAssets(page, path) {
  const blocked = new Set();
  const models = [];
  // Exercise manual mode here. A missing font or illustration must not
  // start inference. stress/idle checks first-visit downloads separately.
  await page.addInitScript(id => localStorage.setItem("td-manual-model-" + id, "1"), path.slice(1));
  await page.context().route("**/*", route => {
    const request = route.request();
    const { hostname, pathname } = new URL(request.url());
    // Tool artwork moved from WebP to SVG, so block every image as well as WebP fetches.
    const type = request.resourceType();
    if (type === "font" || type === "image" || /\.webp$/i.test(pathname)) {
      blocked.add(type === "font" ? "font" : "image");
      return route.abort();
    }
    if (["models.tooldrawer.app", "huggingface.co"].includes(hostname) ||
        /\.(onnx|bin|traineddata)(\.gz)?$/i.test(pathname)) {
      models.push(request.url());
      return route.abort();
    }
    return route.fallback();
  });
  await page.goto(path);
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await expect.poll(() => [...blocked].sort()).toEqual(["font", "image"]);
  return models;
}

async function onScreen(page, control) {
  // Check before the trial tap so Playwright cannot scroll a misplaced control into view.
  await expect(control).toBeInViewport({ ratio: 0.99 });
  const box = await control.boundingBox();
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await control.tap({ trial: true });
}

async function checkFileControls(page, panel, chooseName) {
  const choose = panel.getByRole("button", { name: chooseName });
  await onScreen(page, choose);
  await onScreen(page, panel.getByRole("button", { name: /Try .*sample/i }));
  const [picker] = await Promise.all([page.waitForEvent("filechooser"), choose.tap()]);
  expect(await picker.element().evaluate(input => input.closest("main").dataset.panel))
    .toBe(await panel.getAttribute("data-panel"));
}

for (const tool of DRAWERS) {
  test(`@design @mobile @${tool.id} file controls work without fonts or images at 390px`, async ({ page }) => {
    const models = await openWithoutAssets(page, tool.path);
    const panel = page.locator(`main[data-panel="${tool.id}"]`);
    await checkFileControls(page, panel, tool.pick);
    expect(models).toEqual([]);
  });
}
