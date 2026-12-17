import { test, expect } from "../fixture.mjs";

test("@transcribe replacing a transcript copies only the new recording", async ({ page }) => {
  await page.goto("/transcribe");
  const output = page.locator("#tx-output");
  await page.locator("#tx-sampleBtn").click();
  await expect(output).toContainText(/your country/i, { timeout: 120_000 });

  const picker = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await picker).setFiles("public/examples/story.mp4");
  await expect(output).toContainText(/red kite flew across the sky/i, { timeout: 120_000 });
  await expect(output).not.toContainText(/your country/i);
  await page.locator("#tx-copyBtn").click();
  expect(await page.evaluate(() => window.copied)).toBe(await output.innerText());
});
