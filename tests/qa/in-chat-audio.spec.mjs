import { test, expect } from "./fixture.mjs";

test("@site @transcribe @voice switching homepage players pauses the previous panel", { tag: "@lab" }, async ({ page }) => {
  await page.goto("/");
  const voice = page.frameLocator('.chat[data-tool="voice"] iframe').locator("#v-playBtn");
  const chat = page.locator('.chat[data-tool="transcribe"]');
  await chat.locator(".bubble").scrollIntoViewIfNeeded();
  await chat.getByRole("button", { name: /Try sample/i }).click();
  const transcript = chat.frameLocator("iframe");
  await expect(transcript.locator("#tx-output")).toContainText(/podcast/i, { timeout: 120_000 });
  const recording = transcript.getByRole("button", { name: /^(Play|Pause) recording$/ });
  await recording.click();
  await expect(recording).toHaveAccessibleName("Pause recording");
  // Bring the player back below the sticky homepage header before clicking it.
  await page.locator('.chat[data-tool="voice"] iframe').scrollIntoViewIfNeeded();
  await voice.click();
  await expect(voice).toHaveAccessibleName("Pause");
  await expect(recording).toHaveAccessibleName("Play recording", { timeout: 1500 });
  await recording.click();
  await expect(recording).toHaveAccessibleName("Pause recording");
  await expect(voice).toHaveAccessibleName("Play", { timeout: 1500 });
});
