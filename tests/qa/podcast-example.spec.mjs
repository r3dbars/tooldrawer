import { test, expect, download } from "./fixture.mjs";

test("@transcribe /transcribe#example transcribes the podcast clip and saves it as plain text", { tag: "@required" }, async ({ page }) => {
  const clips = [];
  page.on("request", request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/examples/")) clips.push(pathname);
  });
  await page.goto("/transcribe#example");
  const sample = page.locator("#tx-sampleBtn");
  await expect(sample).toHaveText("Try a podcast sample");
  await sample.click();

  const output = page.locator("#tx-output");
  await expect(output).toContainText(/podcast/i, { timeout: 120_000 });
  await expect(output).toContainText(/studio/i);
  await expect(page.locator("#tx-meta span")).toHaveText(["Podcast sample", /^\d+ words$/]);
  expect(clips).toContain("/examples/podcast.mp3");
  expect(clips).not.toContain("/examples/jfk.wav");

  const saved = (await download(page, page.locator("#tx-txtBtn"), /\.txt$/)).toString("utf8");
  expect(saved.replace(/\s+/g, " ").trim()).toBe((await output.innerText()).replace(/\s+/g, " ").trim());

  await expect(output).not.toContainText(/\[\d+:\d+\]|<\/?script|function\s*\(|=>|\b(?:const|import)\s/);
});
