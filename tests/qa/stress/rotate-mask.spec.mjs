import { test, expect, download } from "../fixture.mjs";

test("@redact @mobile manual mask stays aligned after rotation and undo restores the sample", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/redact");
  const studio = page.locator("main:not([hidden]) .studio");
  const button = name => studio.getByRole("button", { name, exact: true });
  const canvas = studio.locator("canvas.redaction");
  const count = studio.locator(".rail .note");
  await button("Try a sample").tap();
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  const initial = parseInt(await count.innerText(), 10);
  expect(initial).toBeGreaterThanOrEqual(2);

  await canvas.scrollIntoViewIfNeeded();
  const original = await canvas.evaluate(c => c.toDataURL());
  const { x, y, width, height } = await canvas.boundingBox();
  const left = Math.round(x + width * 0.1);
  const top = Math.round(y + height * 0.05);
  const right = Math.round(x + width * 0.4);
  const bottom = Math.round(y + height * 0.25);
  await page.mouse.move(left, top);
  await page.mouse.down();
  await page.mouse.move(right, bottom, { steps: 5 });
  await page.mouse.up();
  await expect(count).toHaveText(`${initial + 1} masks`);

  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(async () => (await canvas.boundingBox()).width).not.toBe(width);
  await expect(count).toHaveText(`${initial + 1} masks`);

  // Compare every exported pixel against the pre-drag sample in portrait coordinates.
  async function checkExport(masked) {
    const bytes = await download(page, button("Save flattened PNG"), /^redacted\.png$/);
    const result = await page.evaluate(async ({ original, png, rect, masked }) => {
      const pixels = async url => {
        const image = new Image();
        image.src = url;
        await image.decode();
        const { width, height } = image;
        const ctx = new OffscreenCanvas(width, height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        return { width, height, data: ctx.getImageData(0, 0, width, height).data };
      };
      const before = await pixels(original);
      const after = await pixels(png);
      const { width, height } = before;
      if (after.width !== width || after.height !== height) return "Export dimensions changed";
      const [x0, y0, x1, y1] = rect;
      let changed = 0;
      for (let row = 0; row < height; row++) {
        for (let col = 0; col < width; col++) {
          const inside = masked && col >= Math.floor(x0 * width) && col < Math.ceil(x1 * width)
            && row >= Math.floor(y0 * height) && row < Math.ceil(y1 * height);
          const i = (row * width + col) * 4;
          for (let channel = 0; channel < 4; channel++) {
            const prior = before.data[i + channel];
            const expected = inside ? (channel === 3 ? 255 : 17) : prior;
            if (after.data[i + channel] !== expected) return `Unexpected pixel at (${col}, ${row})`;
            if (channel === 0 && prior !== expected) changed++;
          }
        }
      }
      return changed;
    }, {
      original, png: "data:image/png;base64," + bytes.toString("base64"), masked,
      rect: [(left - x) / width, (top - y) / height, (right - x) / width, (bottom - y) / height],
    });
    if (masked) expect(result).toBeGreaterThan(0);
    else expect(result).toBe(0);
  }

  await checkExport(true);
  await button("Undo mask").tap();
  await expect(count).toHaveText(`${initial} masks`);
  await checkExport(false);
});

test("@redact @mobile a second finger cancels the magnified touch without changing the export", async ({ page }) => {
  await page.goto("/redact");
  const studio = page.locator("main:not([hidden]) .studio");
  await studio.getByRole("button", { name: "Try a sample" }).tap();
  const canvas = studio.locator("canvas.redaction");
  await expect(canvas).toBeVisible({ timeout: 120_000 });
  await canvas.scrollIntoViewIfNeeded();
  const original = await canvas.evaluate(c => c.toDataURL());
  const { x, y, width, height } = await canvas.boundingBox();
  const client = await page.context().newCDPSession(page);
  const first = { x: x + width / 4, y: y + height / 3, id: 1 };
  const second = { ...first, x: x + width * .7, id: 2 };
  const touch = (type, ...touchPoints) => client.send("Input.dispatchTouchEvent", { type, touchPoints });
  const lens = studio.locator(".mask-lens");
  await touch("touchStart", first);
  await expect(lens).toBeVisible();
  await touch("touchMove", { ...first, x: first.x + 36 });
  await expect(lens).toBeVisible();
  await touch("touchStart", first, second);
  await expect(lens).toBeHidden();
  await touch("touchEnd");
  expect(await canvas.evaluate(c => c.toDataURL()) === original).toBe(true);
  await expect(studio.getByRole("button", { name: "Save flattened PNG" })).toBeEnabled();
});
