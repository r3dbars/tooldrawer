import { readFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";
import { videoStats } from "./helpers/video.mjs";

test("@add-captions timed words follow the edited video without requesting a model", async ({ page }) => {
  const requests = [];
  page.on("request", req => {
    if (/huggingface\.co|models\.tooldrawer\.app|edit-video-runtime\/worker\.js/.test(req.url())) requests.push(req.url());
  });
  await page.goto("/add-captions");
  const panel = page.locator('main[data-panel="add-captions"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  const video = { name: "clip.mp4", mimeType: "video/mp4", buffer: await readFile("public/examples/story.mp4") };
  const open = end => panel.locator('input[type="file"]').setInputFiles([{
    name: "clip.json", mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ words: [{ text: "Hello", start: 0.3, end: 0.75 }, { text: "there.", start: 1.2, end }] })),
  }, video]);
  await open(30);
  await expect(panel.getByText(/Choose timed words for this video/)).toBeVisible();
  await open(1.8);
  await button("Edit text").click();
  const sentence = panel.getByRole("textbox", { name: /Caption 1 at/ });
  await expect(sentence).toHaveValue("Hello there.");
  await sentence.press("End");
  await expect.poll(() => panel.locator("video").evaluate(v => v.currentTime)).toBeCloseTo(1.2, 1);
  await sentence.fill("");
  await expect(button("Save video")).toBeDisabled();
  await sentence.press("ControlOrMeta+z");
  await expect(sentence).toHaveValue("Hello there.");
  await button("Style").click();
  await button("Sky").click();
  await button("Start over").click();
  await page.getByRole("button", { name: "Keep editing" }).click();
  const stats = await videoStats(page, await download(page, button("Save video"), /clip-captioned\.(mp4|webm)$/));
  expect([stats.width, stats.height]).toEqual([800, 450]);
  expect(stats.duration).toBeCloseTo(4.75, 1);
  await button("Start over").click();
  await expect(button("Try a sample")).toBeVisible();
  expect(requests).toEqual([]);
});
