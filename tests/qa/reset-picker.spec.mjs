import { writeFile } from "node:fs/promises";
import { test, expect, download } from "./fixture.mjs";

test("the same photo can replace a text search and cancelling keeps the result", { tag: ["@find-moments", "@site"] }, async ({ page }, info) => {
  await page.goto("/find-moments");
  const panel = page.locator('main[data-panel="find-moments"]');
  const button = name => panel.getByRole("button", { name, exact: true });
  const summary = panel.locator(".fm-summary"), matching = panel.locator(".fm-ref-chip");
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
  const frame = await download(page, button("Save frame"), /\.png$/);
  await writeFile(photo, frame);
  const save = () => download(page, button("Save list"), /\.csv$/);
  await choose({ name: "empty.png", mimeType: "image/png", buffer: Buffer.alloc(0) });
  await expect(panel.getByText("This file is empty. Choose another copy.")).toBeVisible();
  await choose({ name: "partial.png", mimeType: "image/png", buffer: frame.subarray(0, -12) });
  await expect(panel.getByText(/PNG is incomplete/)).toBeVisible();
  await expect(button("Save list")).toBeEnabled();
  await expect(summary).not.toContainText("for reference photo");
  await choose(photo);
  await expect(matching).toContainText("Matching photo");
  const first = await save();
  expect(first.toString()).toContain("visual match");

  await panel.locator(".fm-query").fill("a person");
  await button("Find").click();
  await expect(matching).toHaveCount(0);
  await expect(summary).toHaveText(/moments? found|No clear match/);
  await choose(photo);
  await expect(matching).toContainText("Matching photo");
  await expect(panel.locator(".fm-query")).toHaveValue("");
  expect(await save()).toEqual(first);

  await panel.locator('.fm input[type="file"]').dispatchEvent("cancel");
  await expect(matching).toContainText("Matching photo");
  expect(await save()).toEqual(first);
});
