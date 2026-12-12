import { test, expect } from "../fixture.mjs";

test("@extract quote checks follow edits to the extracted text at 320px", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto("/extract");
  const studio = page.locator("main:visible .studio");
  await studio.getByRole("button", { name: "Try a sample", exact: true }).click();
  const source = studio.getByLabel("Extracted text", { exact: true });
  await expect(source).toHaveValue(/\S/, { timeout: 120_000 });

  const statement = "The proposal was approved.";
  const negated = "The proposal was not approved.";
  await source.fill("Meeting minutes\n" + statement);
  const review = studio.locator("details").filter({ has: page.locator("summary", { hasText: /^Check a quote$/ }) });
  await review.locator("summary").click();
  const quote = review.getByLabel("Quote to check", { exact: true });
  const result = review.locator("output");
  const highlight = review.locator("mark");

  await quote.fill(statement);
  await expect(result).toBeVisible();
  await expect(result).toHaveText("Exact match");
  await expect(highlight).toHaveText(statement);

  await quote.fill("The proposal was\n  approved.");
  await expect(result).toHaveText("Formatting differs");
  await expect(highlight).toHaveJSProperty("textContent", statement);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);

  await quote.fill(negated);
  await expect(result).toHaveText("No match");
  await expect(highlight).toBeHidden();

  await quote.fill(statement);
  await expect(result).toHaveText("Exact match");
  await source.fill("Meeting minutes\n" + negated);
  await expect(quote).toHaveValue(statement);
  await expect(result).toHaveText("No match");
  await expect(highlight).toBeHidden();
});
