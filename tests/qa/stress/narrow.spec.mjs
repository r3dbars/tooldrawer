import { test, expect } from "../fixture.mjs";

test.use({ viewport: { width: 320, height: 568 } });

const longEdit = "W".repeat(4096);
const actions = {
  redact: ["Copy", "Save TXT"],
  spreadsheet: ["+ Row", "+ Column", "Save CSV"],
  extract: ["Copy", "Save TXT", "Text to Speech", "Redact"],
};

async function longFile(page, tool) {
  const stem = "document-" + "x".repeat(220);
  if (tool === "redact")
    return { name: stem + ".txt", mimeType: "text/plain", buffer: Buffer.from("Call alex@example.org") };

  await page.setContent("<p>Sample Market</p><p>Total $32.95</p>");
  return { name: stem + ".pdf", mimeType: "application/pdf", buffer: await page.pdf() };
}

async function fitsPage(page) {
  // The spreadsheet may scroll inside its grid, but the page must stay put.
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  expect(await page.evaluate(() => window.scrollX)).toBe(0);
}

for (const tool of Object.keys(actions)) {
  for (const source of ["sample", "long filename"]) {
    test(`@${tool} @mobile 320px ${source} keeps result actions reachable`, async ({ page }) => {
      const file = source === "sample" ? null : await longFile(page, tool);
      await page.goto("/" + tool);
      const studio = page.getByRole("main").locator(".studio");
      const button = name => studio.getByRole("button", { name, exact: true });

      if (file) {
        await studio.locator('input[type="file"]').setInputFiles(file);
        await expect(studio.locator(".filename")).toHaveText(file.name);
      } else {
        await button("Try a sample").click();
      }
      await expect(studio.locator("progress")).toBeHidden({ timeout: 120_000 });
      await expect(studio.locator(".readout")).toHaveText("");
      await fitsPage(page);

      const imageSample = tool === "redact" && !file;
      if (imageSample) {
        await expect(studio.locator("canvas.redaction")).toBeVisible();
        await button("Undo mask").click();
      } else {
        const field = studio.getByLabel({
          redact: "Review redacted text",
          spreadsheet: "Row 2, column 4",
          extract: "Extracted text",
        }[tool], { exact: true });
        await field.fill(longEdit);
        await expect(field).toHaveValue(longEdit);
        if (tool === "spreadsheet") await studio.locator("summary").click();
      }
      await fitsPage(page);

      const names = imageSample ? ["Undo mask", "Save flattened PNG"] : actions[tool];
      for (const name of [...names, "Start over"]) {
        const action = button(name);
        await action.click({ trial: true });
        // Allow fractional clipping at a vertical scroll boundary only.
        await expect(action).toBeInViewport({ ratio: 0.99 });
        const box = await action.boundingBox();
        expect(box.x, name).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width, name).toBeLessThanOrEqual(320);
        await fitsPage(page);
      }
      await button("Start over").click();
      await expect(button("Try a sample")).toBeVisible();
    });
  }
}
