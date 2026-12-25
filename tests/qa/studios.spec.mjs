import { test, expect, expectFocusRing, wav, download, fits, holdable } from "./fixture.mjs";
import { DRAWERS } from "../../src/tools/drawers.js";
import { checkReframed, chooseRight, savedVideo, SAMPLE_NOTE, VERTICAL_NAME } from "./helpers/reframe.mjs";
import { checkEdited, cleanUp, savedLength, videoStats, EDIT_VIDEO_READY, EDIT_VIDEO_SAVE, SAVED_NAME } from "./helpers/video.mjs";

const panel = page => page.locator("main:not([hidden]) .studio");
const button = (p, name) => p.getByRole("button", { name, exact: true });
async function ready(p, timeout = 120_000) {
  // The words come first: the progress bar waits a moment before it shows.
  await expect(p.locator(".readout")).toHaveText("", { timeout });
  await expect(p.getByRole("progressbar")).toBeHidden();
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
    if (id === "add-captions") {
      await click("Editorial");
      const stats = await videoStats(page, await save("Save video", /-captioned\.(mp4|webm)$/));
      expect(stats.speech).toBeGreaterThan(2);
      expect(stats.duration).toBeCloseTo(4.58, 0);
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

// A result or message that arrives at once must not flash the progress card,
// which pushes the page down and back. A longer job still offers Cancel.
test("@cutout @craft only a job that takes a moment shows its progress", async ({ page }) => {
  await holdable(page);
  // No model load, so the photo's own work is all there is to show.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await page.goto("/cutout");
  const p = panel(page), cancel = button(p, "Cancel");
  const file = { name: "notes.png", mimeType: "image/png", buffer: Buffer.from("Buy lemons.") };
  await expect(button(p, "Try a sample")).toBeVisible();
  await p.evaluate(studio => {
    window.flashes = 0;
    const shown = () => { if ([...studio.querySelectorAll("button")].find(b => b.textContent === "Cancel").getClientRects().length) window.flashes++; };
    new MutationObserver(shown).observe(studio, { subtree: true, childList: true, attributes: true });
  });
  await p.locator('input[type="file"]').setInputFiles(file);
  await expect(p.locator(".readout")).toContainText("Could not open this photo");
  expect(await page.evaluate(() => window.flashes)).toBe(0);

  await button(p, "Start over").click();
  await page.evaluate(() => { window.__decodeDelay = 5000; });
  await p.locator('input[type="file"]').setInputFiles(file);
  await expect(cancel).toBeVisible({ timeout: 2000 });
  await expect(p.locator(".readout")).toContainText("Opening locally");
  await cancel.click();
  await expect(p.locator(".readout")).toContainText("Stopped");
  await expect(cancel).toBeHidden();
});

for (const [id, file] of [["cutout", "public/examples/daisy.png"], ["upscale", "public/examples/butterfly.png"]])
  test(`@${id} the keyboard stays in the tool after a result and Start over`, async ({ page }) => {
    await page.goto("/" + id);
    const studio = page.locator(`main[data-panel="${id}"] .studio`);
    await studio.locator("input[type=file]").setInputFiles(file);
    await expect(studio.locator("[data-focus-result]")).toBeFocused({ timeout: 90_000 });
    await studio.getByRole("button", { name: "Start over" }).press("Enter");
    await expect(studio.locator(".pick")).toBeFocused();
  });

test("@transcribe the keyboard moves to a finished transcript", async ({ page }) => {
  await page.goto("/transcribe");
  await page.locator("#tx-sampleBtn").focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#tx-output")).toBeFocused({ timeout: 90_000 });
});

for (const [id, message] of [
  ["identify-speakers", "Could not decode audio"],
  ["remove-music", "No readable audio track"],
]) {
  test(`@${id} @keyboard @error an unreadable recording leaves Retry ready for another file`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
    await page.goto("/" + id);
    const studio = panel(page), retry = button(studio, "Retry");
    const press = key => page.keyboard.press(key);
    await button(studio, "Try a sample").focus();
    await press("Shift+Tab");
    await expectFocusRing(studio.locator(".pick"));
    const picker = page.waitForEvent("filechooser");
    await press("Enter");
    await (await picker).setFiles({ name: "broken.wav", mimeType: "audio/wav", buffer: Buffer.from("incomplete") });
    await expect(studio.locator(".readout")).toContainText(message);
    await expectFocusRing(retry);
    await press("Shift+Tab");
    await expectFocusRing(button(studio, "Start over"));
    await press("Tab");
    await expectFocusRing(retry);
    const replacement = page.waitForEvent("filechooser");
    await press("Enter");
    await (await replacement).setFiles([]);
    await expectFocusRing(retry);
  });
}
