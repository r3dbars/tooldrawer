import { test, expect } from "../fixture.mjs";

test("@extract OCR edits survive denied clipboard access and replace the sample in Redact", async ({ page }) => {
  await page.goto("/extract");
  const studio = page.locator("main:visible .studio");
  const button = name => studio.getByRole("button", { name, exact: true });
  const text = studio.getByLabel("Extracted text");
  await button("Try a sample").click();
  await expect(text).toHaveValue(/lemon dressing[\s\S]*olive oil/i, { timeout: 120_000 });

  const actions = ["Save TXT", "Copy", "Text to Speech", "Redact"];
  await text.clear();
  for (const name of actions) await expect(button(name)).toBeDisabled();

  const edited = "Updated order\nContact orders@example.org";
  await text.fill(edited);
  for (const name of actions) await expect(button(name)).toBeEnabled();

  await page.evaluate(() => {
    navigator.clipboard.writeText = async () => {
      throw new DOMException("Clipboard denied", "NotAllowedError");
    };
    document.execCommand = () => false;
  });
  await button("Copy").click();
  await expect(button("Select & copy")).toBeVisible();
  await expect(text).toBeFocused();
  expect(await text.evaluate(el => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(edited);

  await page.evaluate(() => { navigator.clipboard.writeText = async text => { window.retried = text; }; });
  await button("Select & copy").click();
  expect(await page.evaluate(() => window.retried)).toBe(edited);
  await button("Redact").click();
  await expect(page).toHaveURL(/\/redact$/);
  // Exact matches exclude every line of the original OCR sample.
  await expect(studio.getByLabel("Or paste text to redact…")).toHaveValue(edited);
  await button("Review text").click();
  await expect(studio.getByLabel("Original text")).toHaveValue(edited);
  await expect(studio.getByLabel("Review redacted text")).toHaveValue("Updated order\nContact [redacted]");
  for (const replace of [false, true]) {
    await page.goBack();
    await text.fill("Second document");
    await button("Redact").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByText("Keep current")).toBeFocused();
    await dialog.getByText(replace ? "Replace document" : "Keep current").click();
    if (!replace) await expect(studio.getByLabel("Original text")).toHaveValue(edited);
    else await expect(studio.getByLabel("Or paste text to redact…")).toHaveValue("Second document");
  }
});
