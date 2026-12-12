import { test, expect, download, wav } from "./fixture.mjs";

const panel = page => page.locator("main:not([hidden]) .studio");
const button = (p, name) => p.getByRole("button", { name, exact: true });

async function ready(p) {
  await expect(p.locator("progress")).toBeHidden({ timeout: 120_000 });
  await expect(p.locator(".readout")).toHaveText("");
}

async function openInventory(page, path) {
  // Print in memory before navigation. Each row occupies a separate small page.
  await page.setContent(`
    <style>
      @page { size: 360pt 144pt; margin: 0 }
      body { margin: 0; font: 32px/180px Arial; text-align: center }
      div + div { break-before: page }
    </style>
    <div>Fruit,Count</div><div>Apricots,12</div><div>Plums,7</div>
  `);
  const buffer = await page.pdf({ preferCSSPageSize: true });
  await page.goto(path);
  const p = panel(page);
  if (path === "/spreadsheet") await p.getByLabel("Layout").selectOption("table");
  await p.locator('input[type="file"]').setInputFiles({
    name: "inventory.pdf", mimeType: "application/pdf", buffer,
  });
  await ready(p);
  return p;
}

test("@extract multipage PDF preserves page breaks and passes edited text to Redact", async ({ page }) => {
  const p = await openInventory(page, "/extract");
  const text = p.getByLabel("Extracted text");
  await expect(text).toHaveValue("Fruit,Count\n\nApricots,12\n\nPlums,7");
  const revised = (await text.inputValue()) + "\norders@example.org";
  await text.fill(revised);
  await button(p, "Redact").click();
  await expect(page).toHaveURL(/\/redact$/);
  await expect(p.getByLabel("Or paste text to redact…")).toHaveValue(revised);
  await button(p, "Review text").click();
  await expect(p.getByLabel("Review redacted text")).toHaveValue(revised.replace("orders@example.org", "[redacted]"));
});

test("@redact multipage PDF requires every page reviewed and flattens only the chosen mask", async ({ page }) => {
  const p = await openInventory(page, "/redact");
  const save = button(p, "Save flattened PDF");
  const index = p.locator(".rail .note");
  await expect(index).toHaveText("1 / 3 · 0 masks");
  await expect(save).toBeDisabled();
  await button(p, "Next").click();
  await expect(index).toHaveText("2 / 3 · 0 masks");

  const canvas = p.locator("canvas.redaction");
  await canvas.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await canvas.boundingBox();
  await page.mouse.move(x + width * 0.2, y + height * 0.3);
  await page.mouse.down();
  await page.mouse.move(x + width * 0.8, y + height * 0.7, { steps: 4 });
  await page.mouse.up();
  await expect(index).toHaveText("2 / 3 · 1 mask");
  await expect(save).toBeDisabled();
  await button(p, "Next").click();
  await expect(index).toHaveText("3 / 3 · 0 masks");
  await expect(p.getByText(/Pages without masks: 1, 3/)).toBeVisible();
  await expect(save).toBeDisabled();
  await p.getByRole("checkbox", { name: /reviewed every page/ }).check();
  await expect(save).toBeEnabled();
  await button(p, "Previous").click();
  await expect(index).toHaveText("2 / 3 · 1 mask");
  const review = p.getByRole("checkbox", { name: /reviewed every page/ });
  await button(p, "Undo mask").click();
  await expect(review).toBeDisabled();
  await expect(review).not.toBeChecked();
  await expect(save).toBeDisabled();
  const bounds = await canvas.boundingBox();
  await page.mouse.move(bounds.x + bounds.width * 0.2, bounds.y + bounds.height * 0.3);
  await page.mouse.down();
  await page.mouse.move(bounds.x + bounds.width * 0.8, bounds.y + bounds.height * 0.7, { steps: 4 });
  await page.mouse.up();
  await expect(save).toBeDisabled();
  await review.check();
  const bytes = await download(page, save, /^redacted\.pdf$/);

  // Reopen the downloaded bytes with the same PDF.js module already loaded by the studio.
  const pages = await page.evaluate(async data => {
    const pdfjs = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@5.4.624/build/pdf.min.mjs");
    const task = pdfjs.getDocument({ data: Uint8Array.fromBase64(data) });
    try {
      const doc = await task.promise;
      const results = [];
      for (let i = 1; i <= doc.numPages; i++) {
        const sheet = await doc.getPage(i);
        const viewport = sheet.getViewport({ scale: 1 });
        const canvas = document.createElement("canvas");
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext("2d");
        await sheet.render({ canvasContext: ctx, viewport }).promise;
        // Sample the interior of the dragged box, away from its rounded pixel boundaries.
        const pixels = ctx.getImageData(canvas.width * 0.25, canvas.height * 0.35,
          canvas.width * 0.5, canvas.height * 0.3).data;
        let dark = 0;
        for (let j = 0; j < pixels.length; j += 4) if (pixels[j] < 64) dark++;
        results.push({ text: (await sheet.getTextContent()).items.length, ink: dark / (pixels.length / 4) });
      }
      return results;
    } finally {
      await task.destroy();
    }
  }, bytes.toString("base64"));
  expect(pages.map(p => p.text)).toEqual([0, 0, 0]);
  // Only the middle page should be completely obscured in this region.
  expect(pages[1].ink).toBe(1);
  for (const other of [pages[0], pages[2]]) {
    expect(other.ink).toBeGreaterThan(0.001);
    expect(other.ink).toBeLessThan(0.5);
  }
});

test("@spreadsheet table mode combines PDF rows and exports the corrected cells", async ({ page }) => {
  const p = await openInventory(page, "/spreadsheet");
  const cells = p.locator("table input");
  await expect(cells).toHaveCount(6);
  expect(await cells.evaluateAll(nodes => nodes.map(n => n.value)))
    .toEqual(["Fruit", "Count", "Apricots", "12", "Plums", "7"]);
  await p.getByLabel("Row 3, column 2").fill("8");
  const csv = await download(page, button(p, "Save CSV"), /^spreadsheet\.csv$/);
  expect(csv.toString().trim()).toBe('"Fruit","Count"\r\n"Apricots","12"\r\n"Plums","8"');
});

test("@audiobook pasted chapters export distinct WAVs and join in reading order", async ({ page }) => {
  await page.goto("/audiobook");
  const p = panel(page);
  const story = "Chapter one begins here.\n\nChapter two ends by the sea.";
  await p.getByLabel("Or paste an article to narrate…").fill(story);
  await button(p, "Set up chapters").click();
  await expect(p.getByLabel("Book text")).toHaveValue(story);
  await expect(p.locator(".output .note").first()).toHaveText(/^2 chapters/);
  await button(p, "Make audiobook").click();
  await ready(p);
  const saves = button(p, "Save WAV");
  await expect(saves).toHaveCount(2);
  const first = await download(page, saves.first(), /^chapter-1\.wav$/);
  const second = await download(page, saves.last(), /^chapter-2\.wav$/);
  const book = await download(page, button(p, "Save full audiobook"), /^audiobook\.wav$/);
  expect(first.equals(second)).toBe(false);
  expect(wav(book)).toBeCloseTo(wav(first) + wav(second), 3);
  expect(book.subarray(44).equals(Buffer.concat([first.subarray(44), second.subarray(44)]))).toBe(true);
  await p.getByLabel("Book text").fill("A different story.");
  await expect(saves).toHaveCount(0);
  await expect(button(p, "Save full audiobook")).toHaveCount(0);
});
