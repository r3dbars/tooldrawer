import { test, expect } from "../fixture.mjs";

test("@redact delayed clipboard success never shows Copied for later edits", async ({ page }) => {
  await page.goto("/redact");
  const studio = page.locator("main:not([hidden]) .studio");
  await studio.getByLabel("Or paste text to redact…").fill("Send draft to alex@example.org");
  await studio.getByRole("button", { name: "Review text", exact: true }).click();
  const output = studio.getByLabel("Review redacted text");
  const copy = studio.getByRole("button", { name: "Copy", exact: true });
  await expect(output).toHaveValue("Send draft to [redacted]");

  await copy.evaluate(button => {
    const write = navigator.clipboard.writeText;
    navigator.clipboard.writeText = text => {
      navigator.clipboard.writeText = write;
      window.pendingText = text;
      return new Promise(resolve => {
        window.finishCopy = () => resolve(write(text));
      });
    };

    // Record even a brief confirmation that disappears before a retrying assertion.
    window.labels = [];
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) window.labels.push(node.textContent);
      }
    });
    observer.observe(button, { childList: true });
    window.stopWatching = () => observer.disconnect();
  });
  await copy.click();
  expect(await page.evaluate(() => window.pendingText)).toBe("Send draft to [redacted]");

  await studio.getByLabel("Name or phrase to hide").fill("draft");
  await expect(output).toHaveValue("Send [redacted] to [redacted]");
  const edited = "Send final version to [redacted]";
  await output.fill(edited);
  const labels = await page.evaluate(async () => {
    window.finishCopy();
    await new Promise(requestAnimationFrame);
    window.stopWatching();
    return window.labels;
  });
  expect(labels).not.toContain("Copied");
  expect(await page.evaluate(() => window.copied)).toBe("Send draft to [redacted]");
  await expect(output).toHaveValue(edited);

  await copy.click();
  await expect(studio.getByRole("button", { name: "Copied", exact: true })).toBeVisible();
  expect(await page.evaluate(() => window.copied)).toBe(edited);
});
