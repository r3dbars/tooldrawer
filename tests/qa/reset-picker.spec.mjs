import { writeFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";

test("the same photo can replace a text search and cancelling keeps the result", { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  const summary = panel.locator(".fm-summary");
  const choose = async file => {
    const pending = page.waitForEvent("filechooser");
    await button("Match a reference photo").click();
    const chooser = await pending;
    await chooser.setFiles(file);
  };
  await panel.locator('input[type="file"]').first().setInputFiles("public/examples/story.mp4");
  await expect(summary).toBeVisible({ timeout: 30_000 });

  // A real path exercises the browser's same-file check. Use a frame that matches the video.
  const photo = info.outputPath("reference.png");
  await writeFile(photo, await download(page, button("Save frame"), /\.png$/));
  const save = () => download(page, button("Save JSON"), /\.json$/);
  await choose(photo);
  await expect(summary).toContainText("for reference photo");
  const first = await save();
  expect(JSON.parse(first).mode).toBe("image");

  await panel.locator(".fm-query").fill("a person");
  await button("Find").click();
  await expect(summary).toContainText("a person");
  await choose(photo);
  await expect(summary).toContainText("for reference photo");
  await expect(panel.locator(".fm-query")).toHaveValue("");
  expect(await save()).toEqual(first);

  await panel.locator('.fm input[type="file"]').dispatchEvent("cancel");
  await expect(summary).toContainText("for reference photo");
  expect(await save()).toEqual(first);
});
