import { test, expect, wav, download, fits } from "./fixture.mjs";
import { DRAWERS } from "../../src/tools/drawers.js";

const panel = page => page.locator("main:not([hidden]) .studio");
const button = (p, name) => p.getByRole("button", { name, exact: true });
async function ready(p) {
  await expect(p.locator("progress")).toBeHidden({ timeout: 120_000 });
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
  test("@" + id + " @mobile sample, edit, export and reset", { tag: id === "edit-audio" ? ["@lab"] : [] }, async ({ page }) => {
    await page.goto(path);
    const p = panel(page);
    const click = name => button(p, name).click();
    const save = (name, ext) => download(page, button(p, name), ext);
    await click("Try a sample");
    await ready(p);
    await expect(page.locator(".result-example")).toBeHidden();
    if (id === "redact") {
      const count = async () => parseInt(await p.locator(".rail .note").innerText());
      const initial = await count();
      expect(initial).toBeGreaterThanOrEqual(2);
      await click("Undo mask");
      expect(await count()).toBe(initial - 1);
      const canvas = p.locator("canvas.redaction");
      await canvas.scrollIntoViewIfNeeded();
      const { x, y, width, height } = await canvas.boundingBox();
      await page.mouse.move(x + width * 0.1, y + height * 0.05);
      await page.mouse.down();
      await page.mouse.move(x + width * 0.4, y + height * 0.25, { steps: 5 });
      await page.mouse.up();
      expect(await count()).toBe(initial);
      const out = await png(page, await save("Save flattened PNG", /\.png$/), 0.2, 0.15);
      expect(out.point).toEqual([17, 17, 17, 255]);
      expect(out.transparent).toBe(0);
    }
    if (id === "spreadsheet") {
      const rows = p.locator("tr");
      await expect(rows).toHaveCount(3);
      await expect(rows.nth(1).locator("input").last()).toHaveValue("32.95");
      await click("+ Column");
      await click("+ Row");
      await expect(rows).toHaveCount(4);
      await expect(rows.last().locator("input")).toHaveCount(5);
      await rows.last().locator("input").first().fill('A, "quoted" entry');
      expect((await save("Save CSV", /\.csv$/)).toString()).toContain('"A, ""quoted"" entry"');
      await rows.last().locator("button").click();
      await expect(rows).toHaveCount(3);
    }
    if (id === "extract") {
      const area = p.getByLabel("Extracted text", { exact: true });
      await expect(area).toHaveValue(/lemon/i);
      await area.fill("Two lemons and a lime.");
      await click("Copy");
      expect(await page.evaluate(() => window.copied)).toBe(await area.inputValue());
      expect((await save("Save TXT", /\.txt$/)).toString()).toBe(await area.inputValue());
      await click("Text to Speech");
      await expect(page.locator("#v-reader")).toHaveText("Two lemons and a lime.");
      await page.goBack();
      await expect(page).toHaveURL("/extract");
    }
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
    if (id === "clip") {
      const search = p.getByRole("searchbox");
      await search.fill("missing word");
      await expect(button(p, "Play clip")).toBeDisabled();
      await expect(button(p, "Save clip WAV")).toBeDisabled();
      await search.fill("red kite");
      await click("Play clip");
      await expect.poll(() => p.locator("audio").evaluate(a => a.currentTime)).toBeGreaterThan(0);
      await p.getByLabel("Start in seconds").fill("3");
      await p.getByLabel("End in seconds").fill("2");
      await expect(button(p, "Save clip WAV")).toBeDisabled();
      await p.getByLabel("Start in seconds").fill("0.5");
      expect(wav(await save("Save clip WAV", /\.wav$/))).toBeCloseTo(1.5, 2);
    }
    if (id === "clean-audio" || id === "audiobook") {
      if (id === "audiobook") {
        await p.getByLabel("Narrator").selectOption("bf_emma");
        await click("Make audiobook");
        await ready(p);
      }
      const audio = p.locator("audio").first();
      await click("Play");
      await expect.poll(() => audio.evaluate(a => a.currentTime)).toBeGreaterThan(0.1);
      if (id === "clean-audio") {
        // The first Original builds one shared preview. Switching back keeps it.
        const cleaned = await audio.evaluate(a => a.src);
        await click("Original");
        const pair = await audio.evaluate(a => a.src);
        expect(pair).not.toBe(cleaned);
        await click("Cleaned");
        expect(await audio.evaluate(a => a.src)).toBe(pair);
      } else {
        await click("1×");
        expect(await audio.evaluate(a => a.playbackRate)).toBeGreaterThan(1);
      }
      await click("Pause");
      await p.getByRole("slider").press("Home");
      await expect.poll(() => audio.evaluate(a => a.currentTime)).toBe(0);
      const length = wav(await save(id === "audiobook" ? "Save WAV" : "Save clean WAV", /\.wav$/));
      expect(length).toBeCloseTo(await audio.evaluate(a => a.duration), 2);
      if (id === "clean-audio") {
        await p.getByText("More options", { exact: true }).click();
        await click("Shorten pauses");
        await expect(button(p, "Shortened")).toHaveAttribute("aria-pressed", "true");
        const shortened = wav(await save("Save shortened WAV", /\.wav$/));
        expect(shortened).toBeLessThan(length - 1);
        await expect.poll(() => audio.evaluate(a => a.duration)).toBeCloseTo(shortened, 2);
        await click("Undo");
        await expect(button(p, "Cleaned")).toHaveAttribute("aria-pressed", "true");
      }
    }
    if (id === "caption") {
      const cue = p.locator(".cue").first();
      await expect(cue).toHaveValue(/kite/i);
      await cue.fill("Edited caption.");
      for (const ext of ["SRT", "VTT"]) {
        const data = (await save("Save " + ext, /\.(srt|vtt)$/)).toString();
        expect(data).toContain("Edited caption.");
        expect(data).toContain(" --> ");
        expect(data.startsWith("WEBVTT")).toBe(ext === "VTT");
      }
      await click("Create video");
      await ready(p);
      const video = p.locator("video").last();
      await expect(p.locator("video")).toHaveCount(2);
      await video.evaluate(v => v.play());
      await expect.poll(() => video.evaluate(v => v.currentTime)).toBeGreaterThan(0.05);
      const file = await save(/^Save (MP4|WEBM)$/i, /\.(mp4|webm)$/);
      expect(file.length).toBeGreaterThan(10000);
    }
    await fits(page);
    await expect.poll(() => p.evaluate(n => n.scrollWidth - n.clientWidth)).toBeLessThanOrEqual(1);
    await click("Start over");
    await expect(button(p, "Try a sample")).toBeVisible();
  });
}

test("@redact text detects email and custom phrases, exports only the edited copy", async ({ page }) => {
  await page.goto("/redact");
  const p = panel(page);
  await p.locator("textarea:visible").fill("Call Alex at alex@example.org on Friday.");
  await button(p, "Review text").click();
  await p.getByLabel("Name or phrase to hide").fill("Alex, Friday");
  const output = p.getByLabel("Review redacted text");
  await expect(output).not.toHaveValue(/alex|example|friday/i);
  await expect(output).toHaveValue(/Call.*redacted/i);
  await button(p, "Copy").click();
  const file = await download(page, button(p, "Save TXT"), /\.txt$/);
  expect(file.toString()).toBe(await output.inputValue());
  expect(await page.evaluate(() => window.copied)).toBe(file.toString());
});
