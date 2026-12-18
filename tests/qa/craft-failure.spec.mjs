import { readFile } from "node:fs/promises";
import { test, expect } from "./fixture.mjs";

test("@craft @cutout @error failed tool load keeps the file and offers a plain retry", async ({ page }) => {
  // Skip the warm-up on open so each attempt below is the job's own worker.
  await page.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
  await page.goto("/cutout");
  const studio = page.locator('main[data-panel="cutout"] .studio');
  const input = studio.locator('input[type="file"]');
  await expect(input).toBeAttached();
  const origin = new URL(page.url()).origin;
  const blocked = [],
    other = [];
  let offline = true;
  await page.route(/^https?:/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (request.method() === "GET" && url.href === origin + "/favicon.png?v=6") return route.continue();
    // Basic diagnostics post to this origin; the fixture checks those bodies carry no content.
    if (request.method() === "POST" && url.href === origin + "/api/events") return route.continue();
    if (
      request.method() === "GET" &&
      request.resourceType() === "script" &&
      url.origin === origin &&
      /\.m?js$/.test(url.pathname)
    ) {
      if (!offline) return route.continue();
      blocked.push(request.url());
      return route.abort("internetdisconnected");
    }
    other.push(request.url());
    return route.abort();
  });
  await page.evaluate(() => {
    window.attempts = 0;
    window.Worker = class {
      constructor() {
        window.attempts++;
        throw new DOMException("Worker blocked by sandbox", "SecurityError");
      }
      postMessage() {}
      terminate() {}
    };
  });

  const status = studio.getByRole("status");
  const retry = studio.getByRole("button", { name: "Retry", exact: true });
  await input.setInputFiles({
    name: "private-photo.webp",
    mimeType: "image/webp",
    buffer: await readFile(new URL("../../public/art/cutout.webp", import.meta.url)),
  });

  await expect(status).toHaveText("Could not load this tool. Check your connection, then choose Retry.");
  expect(blocked.length).toBeGreaterThan(0);
  await expect(studio.locator(".filename")).toHaveText("private-photo.webp");
  await expect(studio.locator("progress")).toBeHidden();
  await expect(retry).toBeVisible();
  await expect(retry).toBeEnabled();
  const text = await studio.innerText();
  for (const raw of [origin, "http", ".js", "dynamically imported", ...blocked])
    expect(text).not.toContain(raw);
  expect(await page.evaluate(() => window.attempts)).toBe(0);

  // Retry reuses the same private file once the connection is back.
  offline = false;
  await retry.click();
  await expect.poll(() => page.evaluate(() => window.attempts)).toBe(1);
  await expect(status).toContainText("in your browser");
  await expect(studio.locator(".filename")).toHaveText("private-photo.webp");
  expect(other).toEqual([]);
});
