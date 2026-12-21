import { readFile } from "node:fs/promises";
import { test, expect } from "../fixture.mjs";
import { isCutoutPreview } from "../helpers/cutout.mjs";

test("@cutout @error blocked workers offer browser recovery and private retry", async ({ page }) => {
  // Skip the warm-up on open so each attempt below is the job's own worker.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await page.goto("/cutout");
  const studio = page.locator('main[data-panel="cutout"] .studio');
  const input = studio.locator('input[type="file"]');
  await expect(input).toBeAttached();
  const requests = [];
  const origin = new URL(page.url()).origin;
  await page.route(/^https?:/, route => {
    const request = route.request();
    const url = new URL(request.url());
    if (isCutoutPreview(request, origin)) return route.continue();
    if (request.method() === "GET" && url.href === origin + "/favicon.png?v=6") return route.continue();
    // Basic diagnostics post to this origin; the fixture checks those bodies carry no content.
    if (request.method() === "POST" && url.href === origin + "/api/events") return route.continue();
    // Lazy app chunks are normal browser code, not uploads or model fetches.
    if (request.method() === "GET" && request.resourceType() === "script"
      && url.origin === origin && /\.m?js$/.test(url.pathname))
      return route.continue();
    requests.push(request.url());
    return route.abort();
  });
  await page.evaluate(() => {
    window.attempts = 0;
    window.shares = [];
    window.Worker = class {
      constructor() {
        window.attempts++;
        if (window.attempts === 2) {
          queueMicrotask(() => this.onerror(new Event("error", { cancelable: true })));
          return;
        }
        if (window.attempts === 3) {
          queueMicrotask(() => this.onmessage({ data: { errorName: "CompileError", error: "Compilation refused" } }));
          return;
        }
        throw new DOMException("Worker blocked by sandbox", "SecurityError");
      }
      postMessage() {}
      terminate() {}
    };
    navigator.share = async () => { window.shares.push("share"); };
    window.addEventListener("message", ({ data }) => {
      if (["ui/update-model-context", "ui/message", "ui/download-file"].includes(data?.method))
        window.shares.push(data.method);
    });
  });

  const retry = studio.getByRole("button", { name: "Retry", exact: true });
  const status = studio.getByRole("status");
  const link = status.getByRole("link", { name: "tooldrawer.app/cutout" });
  await input.setInputFiles({
    name: "private-photo.webp", mimeType: "image/webp",
    buffer: await readFile(new URL("../../../public/art/cutout.webp", import.meta.url)),
  });
  for (const attempt of [1, 2, 3]) {
    if (attempt > 1) await retry.click();
    await expect.poll(() => page.evaluate(() => window.attempts)).toBe(attempt);
    await expect(status).toContainText("in your browser");
    await expect(link).toBeVisible();
    await expect(link).toHaveAttribute("href", "https://tooldrawer.app/cutout");
    await expect(link).toHaveAttribute("rel", /\bnoreferrer\b/);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(studio.locator(".filename")).toHaveText("private-photo.webp");
    await expect(studio.locator("progress")).toBeHidden();
    await expect(retry).toBeEnabled();
    await expect(retry).toBeVisible();
    expect(await page.evaluate(() => [window.shares, window.copied || ""])).toEqual([[], ""]);
    expect(requests).toEqual([]);
  }
});
