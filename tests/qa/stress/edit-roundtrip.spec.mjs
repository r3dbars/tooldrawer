import { test, expect, download, wav } from "../fixture.mjs";
import { readFile } from "node:fs/promises";
import { inspectWav } from "../../../scripts/voice-wav.mjs";

// A first visit: change one word of the starter script, play it, save the WAV,
// then hand that WAV to Speech to Text. The new word must be in the transcript
// and in the saved TXT, and the word it replaced must be gone.
test("@voice @transcribe @mobile an edited word survives Voice WAV to Transcribe TXT", { tag: "@lab" }, async ({ page }) => {
  await page.goto("/voice");
  const reader = page.locator("#v-reader");
  await expect(reader).toContainText("the sound of the sea");

  // Tapping the starter script selects it all. Put the caret on one word instead,
  // as a double-tap would, and type over it.
  await reader.tap();
  const editor = page.locator("#v-editor");
  await expect(editor).toBeFocused();
  await editor.evaluate(el => {
    const at = el.value.lastIndexOf("sea");
    el.setSelectionRange(at, at + 3);
  });
  await page.keyboard.type("forest");
  await expect(editor).toHaveValue(/the sound of the forest\.$/);
  await page.locator("#v-editBtn").tap();
  await expect(reader).toContainText("the sound of the forest");

  // New speech streams while it renders, so the key, not the media element, says it is playing.
  const play = page.locator("#v-playBtn");
  await play.tap();
  await expect(play).toHaveAccessibleName("Pause", { timeout: 120_000 });
  await expect(page.locator("#v-err")).toBeHidden();
  const bytes = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  expect(wav(bytes)).toBeGreaterThan(2);
  expect(inspectWav(bytes).failed).toEqual([]);

  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="transcribe"]').click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles({ name: "edited.wav", mimeType: "audio/wav", buffer: bytes });
  const output = page.locator("#tx-output");
  await expect(page.locator("#tx-output:visible, #tx-err:visible")).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(output).toContainText(/\bforest\b/i, { timeout: 120_000 });
  await expect(output).toContainText(/\bradio\b/i);
  await expect(output).not.toContainText(/\bsea\b/i);

  const pending = page.waitForEvent("download");
  await page.locator("#tx-txtBtn").click();
  const txt = await readFile(await (await pending).path(), "utf8");
  await test.info().attach("edited.txt", { body: txt, contentType: "text/plain" });
  expect(txt.trim()).toBe((await output.innerText()).trim());
  expect(txt).toMatch(/\bforest\b/i);
  expect(txt).not.toMatch(/\bsea\b/i);
});

// Start A, cancel it mid-run, then choose B. Nothing from A may reach B's
// transcript, its copy or its TXT, even after A's work would have finished.
test("@transcribe a cancelled sample never writes into the next file's transcript", async ({ page }) => {
  await page.goto("/transcribe");
  const output = page.locator("#tx-output");
  await page.locator("#tx-sampleBtn").click();
  await expect(page.locator("#tx-progDeck")).toBeVisible();
  // Let the sample reach the model before cancelling, so a late chunk is possible.
  await expect(page.locator("#tx-progLabel")).toContainText(/Loading|Preparing|Transcribing/, { timeout: 60_000 });
  await page.locator("#tx-cancel").click();
  await expect(page.locator("#tx-pickBtn")).toBeEnabled();

  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles("public/examples/story.mp4");
  await expect(output).toContainText(/red kite flew across the sky/i, { timeout: 120_000 });
  await expect(page.locator("#tx-progDeck")).toBeHidden();
  const text = await output.innerText();
  // Give a late A result time to land.
  await page.waitForTimeout(3000);
  await expect(output).toHaveText(text);
  expect(text).not.toMatch(/your country/i);
  await page.locator("#tx-copyBtn").click();
  expect(await page.evaluate(() => window.copied)).toBe(text);
  const pending = page.waitForEvent("download");
  await page.locator("#tx-txtBtn").click();
  const txt = await readFile(await (await pending).path(), "utf8");
  expect(txt.trim()).toBe(text.trim());
});
