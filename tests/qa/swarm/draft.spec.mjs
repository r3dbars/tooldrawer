import { test, expect } from "../fixture.mjs";

test("@voice @mobile Undo sample restores the original draft and voice after two samples", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  // Isolate sample changes from the default on-open preparation covered in narration.spec.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const modelRequests = [];
  const isModel = url => url.hostname === "models.tooldrawer.app" ||
    /(^|\.)(huggingface\.co|hf\.co)$/.test(url.hostname) || /\.(onnx|bin)$/i.test(url.pathname);
  await page.context().route(isModel, route => {
    modelRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto("/voice");
  const fits = async () => {
    await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  };
  const draft = "Meet me by the clock at noon.\nBring the blue notebook.";
  const editor = page.locator("#v-editor");
  const voice = page.locator("#v-voiceMeta");
  const bella = page.getByRole("radio", { name: /^Bella,/, includeHidden: true });
  await page.locator("details.voices summary").click();
  await bella.click();
  await expect(bella).toBeChecked();
  await page.getByRole("button", { name: "Edit text", exact: true }).click();
  await editor.fill(draft.replace("blue", "red"));
  const start = draft.indexOf("blue");
  await editor.evaluate((el, at) => el.setSelectionRange(at, at + 3), start);
  await page.keyboard.insertText("blue");
  await expect(editor).toHaveValue(draft);
  await page.getByRole("button", { name: "Done", exact: true }).click();
  await fits();

  await page.locator("#v-examples").click();
  const undo = page.getByRole("button", { name: "Undo sample", exact: true });
  for (const [id, text, speaker] of [
    ["pitch", "ToolDrawer gives", "Adam"],
    ["story", "lighthouse", "George"],
  ]) {
    await page.locator(`[data-sample="${id}"]`).click();
    await expect(page.locator("#v-reader")).toContainText(text);
    await expect(voice).toContainText(speaker);
    await expect(undo).toBeVisible();
    await fits();
  }

  await undo.click();
  await expect(editor).toHaveValue(draft);
  await expect(voice).toContainText("Bella");
  await expect(bella).toBeChecked();
  await fits();
  await page.getByRole("button", { name: "Edit text", exact: true }).click();
  await expect(editor).toBeFocused();
  await page.keyboard.insertText(" spiral");
  await expect(editor).toHaveValue(draft.replace("blue", "blue spiral"));
  expect(modelRequests).toEqual([]);
});
