import { test, expect } from "../fixture.mjs";

test("@transcribe replacing a transcript copies only the new recording", async ({ page }) => {
  await page.goto("/transcribe");
  const output = page.locator("#tx-output");
  await page.locator("#tx-sampleBtn").click();
  await expect(output).toContainText(/your country/i, { timeout: 120_000 });

  const audio = page.locator("#tx-original");
  const sample = await audio.getAttribute("src");
  await page.locator("#tx-play").click();
  await expect(audio).toHaveJSProperty("paused", false);
  const picker = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await picker).setFiles("public/examples/story.mp4");
  await expect(output).toContainText(/red kite flew across the sky/i, { timeout: 120_000 });
  await expect(output).not.toContainText(/your country/i);
  await expect(audio).not.toHaveAttribute("src", sample);
  await expect(audio).toHaveJSProperty("paused", true);
  await page.getByRole("button", { name: "Play recording" }).click();
  await expect.poll(() => audio.evaluate(el => el.currentTime)).toBeGreaterThan(.1);
  await page.locator("#tx-play").click();
  await page.locator("#tx-copyBtn").click();
  expect(await page.evaluate(() => window.copied)).toBe(await output.innerText());
});
