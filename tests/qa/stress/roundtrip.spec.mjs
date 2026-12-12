import { test, expect, download, wav } from "../fixture.mjs";

test("@voice @transcribe CPU Voice WAV roundtrips through the audio picker", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("tooldrawer:voice-model", "small"));
  const sentence = "The yellow school bus stopped at the park.";
  await page.goto("/voice?text=" + encodeURIComponent(sentence));
  await expect(page.locator("#v-model")).toHaveValue("small");
  await expect(page.locator("#v-reader")).toHaveText(sentence);
  const buffer = await download(page, page.locator("#v-wavBtn"), /\.wav$/);
  expect(wav(buffer)).toBeGreaterThan(1);

  await page.locator("#toolSwitch").click();
  await page.locator('.dr-item[data-tool="transcribe"]').click();
  const chooser = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await chooser).setFiles({ name: "roundtrip.wav", mimeType: "audio/wav", buffer });

  await expect(page.locator("#tx-output:visible, #tx-err:visible")).toBeVisible({ timeout: 120_000 });
  await expect(page.locator("#tx-err")).toBeHidden();
  await expect(page.locator("#tx-output")).toContainText(/\byellow\b.*\bschool\b.*\bbus\b.*\bpark\b/is);
});
