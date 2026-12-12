import { test, expect } from "../fixture.mjs";

test("@transcribe replacing the sample clears the matched quote and its highlight", async ({ page }) => {
  await page.goto("/transcribe");
  const output = page.locator("#tx-output");
  await page.locator("#tx-sampleBtn").click();
  await expect(output).toContainText(/your country/i, { timeout: 120_000 });

  const review = page.locator("#tx-result details.quote-review");
  const summary = review.getByText("Check a quote", { exact: true });
  const quote = review.getByLabel("Quote to check", { exact: true });
  const result = review.locator("output");
  const highlight = review.locator("mark");
  const [phrase] = (await output.innerText()).match(/your country/i);
  await summary.click();
  await quote.fill(phrase);
  await expect(result).toHaveText("Exact match");
  await expect(highlight).toBeVisible();
  await expect(highlight).toHaveText(phrase);

  const picker = page.waitForEvent("filechooser");
  await page.locator("#tx-pickBtn").click();
  await (await picker).setFiles("public/examples/story.mp4");
  await expect(output).toContainText(/red kite flew across the sky/i, { timeout: 120_000 });
  await expect(review).toHaveJSProperty("open", false);
  await summary.click();
  await expect(quote).toBeVisible();
  await expect(quote).toHaveValue("");
  await expect(result).toHaveText("");
  await expect(highlight).toHaveCount(0);

  await quote.fill(phrase);
  await expect(result).toHaveText("No match");
});
