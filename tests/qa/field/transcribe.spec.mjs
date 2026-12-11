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
