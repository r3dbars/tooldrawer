import { build } from "esbuild";
import { readFileSync } from "node:fs";
import { test, expect } from "./fixture.mjs";

const bundle = async contents => (await build({
  stdin: { resolveDir: process.cwd(), contents }, bundle: true, write: false, format: "iife", globalName: "kit",
})).outputFiles[0].text;

test("@upscale PNG export preserves enhanced comparison pixels", async ({ page }) => {
  const { outputFiles } = await build({
    stdin: { resolveDir: process.cwd(), contents: `
      export { png } from "./src/tools/local-vision.js";
      export { imageCompare } from "./src/ui/components/image-compare.js";
    ` },
    bundle: true, write: false, format: "iife", globalName: "kit",
  });
  await page.addScriptTag({ content: outputFiles[0].text });
  const pixels = await page.evaluate(async () => {
    const canvas = color => {
      const image = document.createElement("canvas");
      const ctx = image.getContext("2d");
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, image.width, image.height);
      return image;
    };
    const result = canvas("#40a020");
    const blob = await window.kit.png(result, true); // Formerly erased the enhanced half.
    const view = window.kit.imageCompare(canvas("blue"), result, false, () => {});
    document.body.append(view);
    const copy = canvas("red");
    copy.getContext("2d").drawImage(await createImageBitmap(blob), 0, 0);
    await window.kit.png(result);
    return [view.querySelectorAll("canvas")[1], copy].map(image =>
      [...image.getContext("2d").getImageData(220, 75, 1, 1).data]);
  });
  expect(pixels).toEqual([[64, 160, 32, 255], [64, 160, 32, 255]]);
  const divider = page.getByRole("group", { name: "Image comparison" }).getByRole("slider");
  await page.getByRole("button", { name: "Zoom in" }).focus();
  for (let i = 0; i < 3; i++) await page.keyboard.press("Enter");
  await expect(divider).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "52");
  await page.getByRole("button", { name: "Fit image" }).press("Space");
  await expect(divider).toBeFocused();
});

test("@upscale @cutout light squares go behind dark artwork only", async ({ page }) => {
  await page.addScriptTag({ content: await bundle('export * from "./src/ui/components/image-compare.js";') });
  const inky = await page.evaluate(() => {
    const look = draw => {
      const picture = Object.assign(document.createElement("canvas"), { width: 1600, height: 900 });
      const pen = picture.getContext("2d");
      const fill = (color, ...box) => { pen.fillStyle = color; pen.fillRect(...box); };
      draw(pen, fill);
      return window.kit.imageCompare(picture, picture, true, null).frame.classList.contains("inky");
    };
    const words = (color, font = "200 60px sans-serif") => pen => {
      pen.fillStyle = color;
      pen.font = font;
      pen.fillText("Thin black lettering", 200, 400);
    };
    return {
      "thin black letters": look(words("#000")),
      "dark gray letters": look(words("#2b2b2b")),
      "black words beside a colored mark": look((_, fill) => { fill("#e8622a", 100, 100, 300, 300); fill("#0a0a0a", 500, 200, 500, 90); }),
      "a navy name beside a bright mark": look((pen, fill) => { fill("#e8482f", 200, 200, 500, 500); pen.fillStyle = "#1f2a5a"; pen.font = "160px sans-serif"; pen.fillText("Juniper", 800, 500); }),
      "white letters": look(words("#fff")),
      "a colored logo": look((_, fill) => fill("#3f55ff", 100, 100, 700, 500)),
      "black and white in equal parts": look((_, fill) => { fill("#000", 100, 100, 300, 300); fill("#fff", 500, 100, 300, 300); }),
      "a brown dog": look((_, fill) => { fill("#8a6440", 100, 100, 700, 500); fill("#120d0a", 300, 200, 160, 160); }),
      "nothing": look(() => {}),
    };
  });
  expect(inky).toEqual({
    "thin black letters": true, "dark gray letters": true, "black words beside a colored mark": true,
    "a navy name beside a bright mark": true,
    "white letters": false, "a colored logo": false, "black and white in equal parts": false, "a brown dog": false, "nothing": false,
  });
});

// A blank page with the comparison on it and the styles both hosts share.
async function compare(page, { width = 600, height = 400, zoom = false, start = 50 } = {}) {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.setContent('<!doctype html><style>:root { --sans: sans-serif; --blue: #3f55ff }</style><body class="standalone"><div class="studio"></div><div style="height:2000px"></div></body>');
  for (const file of ["studio.css", "atelier/apps.css"]) await page.addStyleTag({ content: readFileSync("src/ui/" + file, "utf8") });
  await page.addScriptTag({ content: await bundle('export * from "./src/ui/components/image-compare.js";') });
  await page.evaluate(({ width, height, zoom, start }) => {
    const canvas = () => Object.assign(document.createElement("canvas"), { width, height });
    document.querySelector(".studio").append(window.kit.imageCompare(canvas(), canvas(), false, zoom ? () => {} : null, { start }));
  }, { width, height, zoom, start });
  const slider = page.getByRole("slider"), frame = page.locator(".compare-frame");
  const box = await frame.boundingBox();
  return { slider, frame, at: async value => {
    await expect.poll(async () => Math.abs(Number(await slider.getAttribute("aria-valuenow")) - value)).toBeLessThanOrEqual(1);
  }, spot: (x, y = .3) => [box.x + box.width * x, box.y + box.height * y] };
}

test("@upscale @cutout on a banner the handle stays whole and the word sits below", async ({ page }) => {
  const { slider, frame } = await compare(page, { width: 6000, height: 400, start: 0 });
  const label = page.locator(".compare-label").nth(1), handle = page.locator(".compare-divider span");
  await expect(page.locator(".image-compare")).toHaveClass(/slim/);
  const [f, h, w] = await Promise.all([frame, handle, label].map(node => node.boundingBox()));
  expect(f.height).toBeLessThan(40);
  expect(Math.abs(h.y + h.height / 2 - f.y - f.height / 2), "the handle is centered on the banner").toBeLessThan(1);
  expect(w.y).toBeGreaterThanOrEqual(h.y + h.height);
  // The whole handle can be seen and pressed, above and below the picture.
  for (const y of [h.y + 2, h.y + h.height - 2])
    expect(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.matches(".compare-divider span"), [h.x + h.width / 2, y])).toBe(true);
  const room = await page.locator(".image-compare").boundingBox();
  await slider.press("End");
  await expect(label).toBeHidden();
  expect((await page.locator(".image-compare").boundingBox()).height).toBe(room.height);
});

test("@upscale @cutout the handle jumps to a tap, and a pan or the keyboard still works", async ({ page }) => {
  const { slider, at, spot } = await compare(page, { zoom: true });
  await page.mouse.click(...spot(.2));
  await at(20);
  await expect(slider).toBeFocused();
  await page.mouse.click(...spot(.8));
  await at(80);
  await page.keyboard.press("ArrowLeft");
  await at(78);
  // Pressing the handle itself leaves it where it is.
  const handle = await page.locator(".compare-divider span").boundingBox();
  await page.mouse.click(handle.x + 5, handle.y + handle.height / 2);
  await at(78);
  // Zoomed in, a drag moves the picture and a tap still moves the handle.
  await page.getByRole("button", { name: "Zoom in" }).click();
  await page.mouse.move(...spot(.3));
  await page.mouse.down();
  await page.mouse.move(...spot(.5), { steps: 5 });
  await page.mouse.up();
  await at(78);
  await page.mouse.click(...spot(.3));
  await at(30);
});

// Real touches need the Chrome protocol.
async function phone(browser, options) {
  const context = await browser.newContext({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 800 } });
  const page = await context.newPage(), cdp = await context.newCDPSession(page);
  const touch = (type, ...points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  return { page, touch, view: await compare(page, options), [Symbol.asyncDispose]: () => context.close() };
}

test("@upscale @cutout a scroll that starts on the picture leaves the handle alone, and a tap moves it", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "Chrome only");
  await using on = await phone(browser, { start: 0 });
  const { page, touch, view: still } = on;
  const [x, y] = still.spot(.6, .8);
  await touch("touchStart", [x, y]);
  for (let i = 1; i <= 8; i++) await touch("touchMove", [x, y - 20 * i]);
  await touch("touchEnd");
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(40);
  await still.at(0);
  await page.evaluate(() => scrollTo(0, 0));
  await touch("touchStart", [x, y]);
  await touch("touchEnd");
  await still.at(60);
});

test("@upscale a pinch that starts on the picture leaves the handle alone", async ({ browser, browserName }) => {
  test.skip(browserName !== "chromium", "Chrome only");
  await using on = await phone(browser, { zoom: true });
  const { touch, view: zooming } = on;
  const [a, b] = [zooming.spot(.4, .5), zooming.spot(.6, .5)];
  await touch("touchStart", a);
  await touch("touchStart", a, b);
  for (let i = 1; i <= 6; i++) await touch("touchMove", [a[0] - 10 * i, a[1]], [b[0] + 10 * i, b[1]]);
  await touch("touchEnd");
  await expect(zooming.frame).toHaveClass(/magnified/);
  await zooming.at(50);
});
