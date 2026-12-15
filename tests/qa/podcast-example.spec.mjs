import { test, expect } from "./fixture.mjs";

test("@transcribe /transcribe#example transcribes the podcast clip and reads it aloud", async ({ page }) => {
  const clips = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/examples/")) clips.push(pathname);
  });
  await page.goto("/transcribe#example");
  const sample = page.locator("#tx-sampleBtn");
  await expect(sample).toHaveText("Try the 5-second podcast sample");
  await sample.click();

  const output = page.locator("#tx-output");
  await expect(output).toContainText(/podcast/i, { timeout: 120_000 });
  await expect(output).toContainText(/studio/i);
  await expect(page.locator("#tx-meta")).toContainText(/^Podcast sample · \d+ words$/);
  expect(clips).toContain("/examples/podcast.mp3");
  expect(clips).not.toContain("/examples/jfk.wav");

  const text = await output.innerText();
  await page.locator("#tx-readBtn").click();
  const reader = page.locator("#v-reader");
  await expect(reader).toHaveText(text);
  await expect(reader).not.toContainText(/\[\d+:\d+\]/);

  // Neither panel may show markup or code in place of the transcript.
  for (const panel of [output, reader])
    await expect(panel).not.toContainText(/<\/?script|function\s*\(|=>|\b(?:const|import)\s/);
});
