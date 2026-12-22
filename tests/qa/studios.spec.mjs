import { test, expect, wav, download, fits } from "./fixture.mjs";
import { DRAWERS } from "../../src/tools/drawers.js";
import { checkReframed, chooseRight, savedVideo, SAMPLE_NOTE, VERTICAL_NAME } from "./helpers/reframe.mjs";
import { checkEdited, cleanUp, savedLength, videoStats, EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, SAVED_NAME } from "./helpers/video.mjs";

const panel = page => page.locator("main:not([hidden]) .studio");
const button = (p, name) => p.getByRole("button", { name, exact: true });
async function ready(p, timeout = 120_000) {
  await expect(p.getByRole("progressbar")).toBeHidden({ timeout });
  await expect(p.locator(".readout")).toHaveText("");
}
async function png(page, data, x = 0, y = 0) {
  expect(data.toString("ascii", 1, 4)).toBe("PNG");
  return page.evaluate(async ([url, x, y]) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let transparent = 0;
    for (let i = 3; i < pixels.length; i += 4) if (!pixels[i]) transparent++;
    return {
      transparent, total: pixels.length / 4,
      point: [...ctx.getImageData(canvas.width * x, canvas.height * y, 1, 1).data],
    };
  }, ["data:image/png;base64," + data.toString("base64"), x, y]);
}

for (const { id, path } of DRAWERS) {
  test("@" + id + " @mobile sample, edit, export and reset", async ({ page }) => {
    await page.goto(path);
    const p = panel(page);
    const click = name => button(p, name).click();
    const save = (name, ext) => download(page, button(p, name), ext);
    if (id === "edit-video") test.setTimeout(EDIT_VIDEO_READY + EDIT_VIDEO_SAVE + 120_000);
    await click("Try a sample");
    await ready(p, id === "edit-video" ? EDIT_VIDEO_READY : undefined);
    await expect(page.locator(".result-example")).toBeHidden();
    if (id === "cutout") {
      const slider = p.getByLabel("Reveal original photo");
      await slider.press("End");
      await expect(slider).toHaveValue("100");
      await slider.press("Home");
      for (const mode of ["White", "Dark", "Transparent"]) {
        await click(mode);
        await expect(button(p, mode)).toHaveAttribute("aria-pressed", "true");
      }
      const out = await png(page, await save("Save transparent PNG", /\.png$/));
      expect(out.transparent).toBeGreaterThan(1000);
      expect(out.total - out.transparent).toBeGreaterThan(1000);
    }
    if (id === "clean-audio") {
      const audio = p.locator("audio").first();
      await click("Play");
      await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(0.1);
      // The first Original builds one shared preview. Switching back keeps it.
      const cleaned = await audio.evaluate(a => a.src);
      await click("Original");
      const pair = await audio.evaluate(a => a.src);
      expect(pair).not.toBe(cleaned);
      await click("Cleaned");
      expect(await audio.evaluate(a => a.src)).toBe(pair);
      await click("Pause");
      await p.getByRole("slider").press("Home");
      await expect.poll(() => audio.evaluate(a => a.currentTime)).toBe(0);
      const length = wav(await save("Save clean WAV", /\.wav$/));
      expect(length).toBeCloseTo(await audio.evaluate(a => a.duration), 2);
      await p.getByText("More options", { exact: true }).click();
      await click("Shorten pauses");
      await expect(button(p, "Shortened")).toHaveAttribute("aria-pressed", "true");
      const shortened = wav(await save("Save shortened WAV", /\.wav$/));
      expect(shortened).toBeLessThan(length - 1);
      await expect.poll(() => audio.evaluate(a => a.duration)).toBeCloseTo(shortened, 2);
      await click("Undo");
      await expect(button(p, "Cleaned")).toHaveAttribute("aria-pressed", "true");
    }
    if (id === "edit-video") {
      const original = await cleanUp(p);
      // The preview plays the edit. The slider runs from 0 to 1000.
      await click("Play");
      await expect.poll(() => p.getByRole("slider").evaluate(s => s.valueAsNumber)).toBeGreaterThan(20);
      await click("Pause");
      const bytes = await save("Save video", SAVED_NAME);
      checkEdited(await videoStats(page, bytes), { original, shown: await savedLength(p) });
    }
    if (id === "reframe-video") {
      await expect(p.locator(".rf-note")).toHaveText(SAMPLE_NOTE);
      await chooseRight(p);
      const bytes = await save("Save video", VERTICAL_NAME);
      checkReframed(await savedVideo(page, bytes, [1, 6.9, 9]), ["right", "left", "right"]);
    }
    await fits(page);
    await expect.poll(() => p.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
    await click("Start over");
    await expect(button(p, "Try a sample")).toBeVisible();
  });
}
