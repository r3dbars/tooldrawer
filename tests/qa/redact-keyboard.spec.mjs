import { test, expect, download } from "./fixture.mjs";

const panel = page => page.locator("main:not([hidden]) .studio");
const button = (p, name) => p.getByRole("button", { name, exact: true });

test("@redact keyboard toggles a word, places a box, undoes, and exports the box pixels", async ({ page }) => {
  // One small printed page with no automatic masks.
  await page.setContent(`
    <style>@page { size: 360pt 144pt; margin: 0 } body { margin: 0; font: 32px/180px Arial; text-align: center }</style>
    <div>Apricots,12</div>
  `);
  const buffer = await page.pdf({ preferCSSPageSize: true });
  await page.goto("/redact");
  const p = panel(page);
  await p.locator('input[type="file"]').setInputFiles({ name: "note.pdf", mimeType: "application/pdf", buffer });
  await expect(p.locator("progress")).toBeHidden({ timeout: 120_000 });

  const count = p.locator(".rail .note");
  const save = button(p, "Save flattened PNG");
  const undo = button(p, "Undo mask");
  const addBox = button(p, "Add box");
  const word = p.getByRole("checkbox", { name: "Mask this word" });
  await expect(count).toHaveText("0 masks");
  await expect(save).toBeDisabled();
  expect((await p.getByLabel("Detected word").boundingBox()).height).toBeGreaterThanOrEqual(44);
  expect((await word.boundingBox()).width).toBeLessThanOrEqual(24);
  expect((await word.locator("..").boundingBox()).height).toBeGreaterThanOrEqual(44);

  // Word toggle: focus the detected word list, Tab to the checkbox, Space toggles.
  await p.getByLabel("Detected word").focus();
  await expect(p.locator(".mask-mark")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(word).toBeFocused();
  await page.keyboard.press("Space");
  await expect(word).toBeChecked();
  await expect(count).toHaveText("1 mask");
  await expect(save).toBeEnabled();
  await page.keyboard.press("Space");
  await expect(word).not.toBeChecked();
  await expect(count).toHaveText("0 masks");
  await page.keyboard.press("Space");
  await expect(count).toHaveText("1 mask");
  await undo.focus();
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("0 masks");
  await expect(word).not.toBeChecked();

  // Manual box: Escape cancels without a mask and returns focus to Add box.
  await addBox.focus();
  await page.keyboard.press("Enter");
  const canvas = p.locator("canvas.redaction");
  await expect(canvas).toBeFocused();
  await expect(canvas).toHaveAttribute("aria-label", /Arrow keys move the box/);
  await page.keyboard.press("Tab");
  await expect(p.getByLabel("Detected word")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(canvas).toBeFocused();
  await expect(save).toBeDisabled();
  await expect(undo).toBeDisabled();
  await expect(word).toBeDisabled();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Escape");
  await expect(addBox).toBeFocused();
  await expect(canvas).not.toHaveAttribute("tabindex");
  await expect(count).toHaveText("0 masks");
  await expect(save).toBeDisabled();

  // Enter applies; Undo removes it; a fresh box starts from the default spot.
  await page.keyboard.press("Enter");
  await expect(canvas).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("1 mask");
  await undo.focus();
  await page.keyboard.press("Enter");
  await expect(count).toHaveText("0 masks");

  await addBox.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowDown");
  await expect(p.getByText("Box 37% across, 45% down, 30% wide, 8% tall.")).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(addBox).toBeFocused();
  await expect(count).toHaveText("1 mask");
  await expect(p.locator(".mask-mark")).toBeHidden();
  await expect(save).toBeEnabled();

  const bytes = await download(page, save, /^redacted\.png$/);
  expect(bytes.toString("ascii", 1, 4)).toBe("PNG");
  const out = await page.evaluate(async url => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const { width: W, height: H } = image;
    const canvas = document.createElement("canvas");
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, W, H).data;
    // Default box (0.35W, 0.45H, 0.3W, 0.06H), moved right one step, grown down one step.
    const [x, y, w, h] = [0.35 * W + W / 50, 0.45 * H, 0.3 * W, 0.06 * H + H / 50].map(Math.round);
    let inside = 0, strayMask = 0, outline = 0, transparent = 0;
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 4, [r, g, b, a] = data.slice(k, k + 4);
      const mask = r === 17 && g === 17 && b === 17 && a === 255;
      if (i >= x && i < x + w && j >= y && j < y + h) inside += mask;
      else strayMask += mask;
      if (Math.max(r, g, b) - Math.min(r, g, b) > 20) outline++;
      if (a < 255) transparent++;
    }
    return { area: w * h, inside, strayMask, outline, transparent, corner: [...data.slice(0, 4)] };
  }, "data:image/png;base64," + bytes.toString("base64"));

  expect(out.inside).toBe(out.area);
  expect(out.strayMask).toBeLessThan(out.area * 0.005);
  expect(out.outline).toBe(0);
  expect(out.transparent).toBe(0);
  expect(out.corner).toEqual([255, 255, 255, 255]);
});
