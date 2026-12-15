import { test, expect } from "../fixture.mjs";

test("@redact rapid tool switches keep file edits without idle model downloads", async ({ page, context }) => {
  // Keep data saver coverage independent of normal automatic preparation.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  const downloads = [];
  await context.route(url =>
    /(^|\.)(models\.tooldrawer\.app|huggingface\.co|hf\.co)$/i.test(url.hostname) ||
    /\.(onnx(?:_data)?|bin|safetensors|gguf|traineddata(?:\.gz)?)$/i.test(url.pathname),
  route => {
    if (route.request().method() !== "GET") return route.fallback();
    downloads.push(route.request().url());
    return route.abort();
  });

  await page.goto("/redact");
  const panel = page.locator("main:visible");
  await expect(page.locator("main[data-panel]")).toHaveCount(1);
  await panel.locator('input[type="file"]').setInputFiles({
    name: "contact.txt", mimeType: "text/plain", buffer: Buffer.from("Email alex@example.org"),
  });
  const review = panel.getByLabel("Review redacted text");
  const edit = "Reviewed contact: [redacted]";
  await review.fill(edit);

  for (const tool of ["voice", "transcribe"]) {
    await page.locator("#toolSwitch").click();
    await page.locator(`.dr-item[data-tool="${tool}"]`).click();
    await expect(panel).toHaveAttribute("data-panel", tool);
  }

  await page.goBack();
  await page.goBack();
  await expect(panel).toHaveAttribute("data-panel", "redact");

  // Allow delayed warm-up requests to surface after the last switch.
  await page.waitForTimeout(3000);
  await expect(review).toHaveValue(edit);
  await expect(page.locator("main[data-panel]")).toHaveCount(3);
  expect(downloads).toEqual([]);
});
