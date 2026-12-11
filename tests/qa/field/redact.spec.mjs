import { test, expect, download } from "../fixture.mjs";

async function review(page, text) {
  await page.goto("/redact");
  const studio = page.locator("main:not([hidden]) .studio");
  await studio.getByLabel("Or paste text to redact…").fill(text);
  await studio.getByRole("button", { name: "Review text", exact: true }).click();
  await expect(studio.getByLabel("Original text")).toHaveValue(text);
  return {
    result: studio.getByLabel("Review redacted text"),
    custom: studio.getByLabel("Name or phrase to hide"),
    copy: studio.getByRole("button", { name: "Copy", exact: true }),
    save: studio.getByRole("button", { name: "Save TXT", exact: true }),
  };
}

test("@redact masks both emails and a custom name, then exports the final edit byte for byte", async ({ page }) => {
  const text = "Mira Vale <mira+qa@example.org>\nCC: desk@example.net, for MIRA VALE.";
  const { result, custom, copy, save } = await review(page, text);
  await expect(result).toHaveValue("Mira Vale <[redacted]>\nCC: [redacted], for MIRA VALE.");
  await custom.fill("Mira Vale");
  const masked = "[redacted] <[redacted]>\nCC: [redacted], for [redacted].";
  await expect(result).toHaveValue(masked);

  const edited = masked + "\nReviewed — café";
  await result.fill(edited);
  await copy.click();
  await expect.poll(() => page.evaluate(() => window.copied)).toBe(edited);
  const bytes = await download(page, save, /^redacted\.txt$/);
  expect(bytes).toEqual(Buffer.from(edited, "utf8"));
});

test("@redact blocks unchanged or blank text and locks sharing again after reverting an edit", async ({ page }) => {
  const text = "Mira Vale reserved the blue room.";
  const { result, custom, copy, save } = await review(page, text);
  async function blocked() {
    await expect(copy).toBeDisabled();
    await expect(save).toBeDisabled();
  }
  await expect(result).toHaveValue(text);
  await blocked();
  await result.fill("Someone reserved the blue room.");
  await expect(copy).toBeEnabled();
  await expect(save).toBeEnabled();
  await result.fill(text);
  await blocked();
  await result.fill("  " + text + "\n");
  await blocked();
  await result.fill("  ");
  await blocked();

  await custom.fill("Mira Vale");
  await expect(result).toHaveValue("[redacted] reserved the blue room.");
  await expect(copy).toBeEnabled();
  await expect(save).toBeEnabled();
  await custom.clear();
  await expect(result).toHaveValue(text);
  await blocked();
});
