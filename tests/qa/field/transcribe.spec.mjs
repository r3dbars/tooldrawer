import { readFile } from "node:fs/promises";
import { test, expect, download } from "../fixture.mjs";

test("@transcribe dropping story.mp4 on Voice opens Transcribe and exports the transcript", async ({ page }) => {
  await page.goto("/voice");
  const reader = page.locator("#v-reader");
  await expect(reader).toBeVisible();

  const story = await readFile(new URL("../../../public/examples/story.mp4", import.meta.url), "base64");
  const dataTransfer = await page.evaluateHandle(encoded => {
    const bytes = Uint8Array.from(atob(encoded), c => c.charCodeAt(0));
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], "story.mp4", { type: "video/mp4" }));
    return transfer;
  }, story);
  await reader.dispatchEvent("dragenter", { dataTransfer });
  await expect(page.locator("#dropzone h3")).toHaveText("Drop to open in Transcribe");
  await reader.dispatchEvent("dragover", { dataTransfer });
  await reader.dispatchEvent("drop", { dataTransfer });
  await dataTransfer.dispose();

  await expect(page).toHaveURL(/\/transcribe$/);
  const output = page.locator("#tx-output");
  await expect(output.or(page.locator("#tx-err")).filter({ visible: true })).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(page.locator("#tx-meta")).toContainText("story.mp4");
  const transcript = await output.innerText();
  expect(transcript).toMatch(/red kite flew across the sky\b.*hear the ocean\b/is);
  const txt = await download(page, page.locator("#tx-txtBtn"), /^story-transcript\.txt$/);
  expect(txt.toString("utf8")).toBe(transcript + "\n");
});

test("@transcribe replay, seek and correct before copying, saving and reading", async ({ page }) => {
  await page.goto("/transcribe");
  await page.locator("#tx-sampleBtn").tap();
  await expect(page.locator("#tx-output")).toContainText(/my fellow Americans.*what you can do for your country/i, { timeout: 120_000 });
  const play = page.locator("#tx-play"), original = page.locator("#tx-original");
  await play.tap();
  await expect(play).toHaveAccessibleName("Pause recording");
  await expect.poll(() => original.evaluate(a => a.currentTime)).toBeGreaterThan(.1);
  await play.tap();
  await page.getByRole("slider", { name:"Recording position" }).tap();
  await expect.poll(() => original.evaluate(a => a.currentTime)).toBeGreaterThan(4);
  await expect(play).toHaveAccessibleName("Play recording");
  await page.locator("#tx-edit").tap();
  const editor = page.getByLabel("Edit transcript", { exact:true });
  const originalText = await page.locator("#tx-output").textContent();
  await editor.fill("Discard these replacement words.");
  await editor.press("Escape");
  await expect(page.locator("#tx-output")).toHaveText(originalText);
  await expect(page.locator("#tx-edit")).toBeFocused();
  await page.locator("#tx-edit").tap();
  await editor.fill("Discard this draft too.");
  await page.getByRole("button", { name: "Cancel edit" }).tap();
  await expect(page.locator("#tx-output")).toHaveText(originalText);
  await page.locator("#tx-edit").tap();
  await expect(editor).toHaveValue(originalText);
  await editor.fill("");
  await expect(page.locator("#tx-txtBtn")).toBeDisabled();
  const revised = "The corrected transcript is ready.";
  await editor.fill(revised);
  await expect(page.locator("#tx-copyBtn")).toBeDisabled();
  await expect(page.locator("#tx-output")).toHaveText(originalText);
  await page.getByRole("button", { name: "Save edits" }).tap();
  await expect(page.locator("#tx-output")).toHaveText(revised);
  await expect(page.locator("#tx-meta")).toContainText("5 words");
  await page.locator("#tx-copyBtn").tap();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(revised);
  const txt = await download(page, page.locator("#tx-txtBtn"), /-transcript\.txt$/);
  expect(txt.toString()).toBe(revised + "\n");
  await page.locator("#tx-readBtn").tap();
  await expect(page.locator("#v-reader")).toHaveText(revised);
});
