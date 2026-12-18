import { test, expect } from "./fixture.mjs";

test("@site @transcribe @voice switching homepage players pauses the previous panel", { tag: "@lab" }, async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  // The story plays the Transcribe moment: it hands the podcast sample to the panel, which runs it.
  await page.goto("/#m-transcribe");
  const rail = page.locator("#rail");
  const voice = page.frameLocator('#thread .moment[data-tool="voice"] iframe').locator("#v-playBtn");
  const transcript = page.frameLocator('#thread .moment[data-tool="transcribe"] iframe');
  await expect(transcript.locator("#tx-output")).toContainText(/podcast/i, { timeout: 120_000 });
  const recording = transcript.getByRole("button", { name: /^(Play|Pause) recording$/ });
  await recording.click();
  await expect(recording).toHaveAccessibleName("Pause recording");
  // A rail stop scrolls the page to its chapter; click in the panel once the window shows it.
  const shows = k => expect.poll(() => page.evaluate(() => window.tdStory.state().shown)).toBe(k);
  await rail.getByRole("link", { name: "Text to Speech" }).click();
  await shows(0);
  await voice.click();
  await expect(voice).toHaveAccessibleName("Pause");
  await expect(recording).toHaveAccessibleName("Play recording", { timeout: 1500 });
  await rail.getByRole("link", { name: "Speech to Text" }).click();
  await shows(1);
  await recording.click();
  await expect(recording).toHaveAccessibleName("Pause recording");
  await expect(voice).toHaveAccessibleName("Play", { timeout: 1500 });
});
