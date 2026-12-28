// What a file tool shows while it works, and right after a save.
import { test, expect } from "./fixture.mjs";
import { fileURLToPath } from "node:url";
const example = name => fileURLToPath(new URL("../../public/examples/" + name, import.meta.url));

test("a save says so on the pressed button and a second photo steps in front of the first", async ({ page }) => {
  await page.goto("/cutout");
  const studio = page.locator('main[data-panel="cutout"] .studio');
  await studio.locator('input[type="file"]').setInputFiles(example("macaw.webp"));
  const save = studio.getByRole("button", { name: "Save transparent PNG", exact: true });
  await expect(save).toBeVisible({ timeout: 120_000 });

  // The whole cutout shows first, and the handle stays inside the picture at both ends.
  const frame = studio.locator(".compare-frame"), handle = studio.locator(".compare-divider span"), slider = studio.getByRole("slider", { name: "Reveal original photo" });
  await expect(slider).toHaveAttribute("aria-valuetext", "0% original, 100% cutout");
  const inside = async () => {
    const [f, h] = [await frame.boundingBox(), await handle.boundingBox()];
    expect(h.x).toBeGreaterThanOrEqual(f.x);
    expect(h.x + h.width).toBeLessThanOrEqual(f.x + f.width);
  };
  await inside();
  await expect(studio.locator(".before")).toHaveCount(0);
  await slider.press("End");
  await expect(studio.locator(".before")).toBeVisible();
  await inside();

  const width = (await save.boundingBox()).width, download = page.waitForEvent("download");
  await save.click();
  await expect(save).toHaveAttribute("data-saved", /Download started|Saved/);
  expect((await save.boundingBox()).width).toBe(width);
  await expect(page.locator("#saveNotice")).toHaveText("Download started");
  await expect(page.locator("#saveNotice")).toHaveCSS("clip-path", "inset(50%)");
  await expect(save).not.toHaveAttribute("data-saved", /./, { timeout: 5000 });
  await download;

  await studio.locator('input[type="file"]').setInputFiles(example("daisy.png"));
  await expect(studio).toHaveClass(/replacing/);
  const cancel = studio.getByRole("button", { name: "Cancel", exact: true });
  await expect(cancel).toBeVisible();
  expect((await cancel.boundingBox()).y).toBeLessThan((await frame.boundingBox()).y);
  await cancel.click();
  // Cancelled: the first photo is back as it was, under its own name.
  await expect(studio).not.toHaveClass(/replacing/);
  await expect(studio.locator(".filename")).toHaveText("macaw.webp");
  await expect(studio.locator(".output")).toHaveCSS("opacity", "1");
});

test("the time over the sound wave is whole at both ends", async ({ page }) => {
  await page.goto("/voice");
  const wave = page.locator("#v-wave"), tip = page.locator("#v-tip");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.locator("#v-tot")).toHaveText(/^0:\d\d$/, { timeout: 60_000 });
  const box = await wave.boundingBox();
  for (const x of [box.x + 2, box.x + box.width - 2]) {
    await page.mouse.move(x, box.y + box.height / 2);
    await expect(tip).toHaveClass(/show/);
    const seen = await tip.evaluate(node => {
      const { left, top, right, bottom } = node.getBoundingClientRect();
      node.style.pointerEvents = "auto";
      const whole = [[left + 2, top + 2], [right - 2, top + 2], [left + 2, bottom - 2], [right - 2, bottom - 2]].every(p => document.elementFromPoint(...p) === node);
      node.style.pointerEvents = "";
      return whole;
    });
    expect(seen).toBe(true);
  }
});
