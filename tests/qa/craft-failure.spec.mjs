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
    if (request.method() === "GET" && url.href === origin + "/favicon.png?v=7") return route.continue();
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

// Opening a model tool prepares its runtime library and any cached weights.
// When the library cannot load, that preparation stays silent: no page error,
// no message and no Retry. Running the tool asks for the library again.
test("@craft @cutout @error a warm-up that cannot load its library stays quiet and the job loads it again", async ({ page, context }) => {
  const library = [], weights = [];
  // The CPU pipeline. cutout-gpu.spec.mjs blocks the GPU's runtime.
  await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { configurable: true, value: undefined }));
  await context.route(/^https:\/\/(?:cdn|fastly)\.jsdelivr\.net\/npm\/@huggingface\/transformers@/, route => {
    library.push(route.request().url());
    return route.abort("internetdisconnected");
  });
  await context.route(/^https:\/\/(?:models\.tooldrawer\.app|huggingface\.co|hf\.co)\//, route => {
    weights.push(route.request().url());
    return route.abort();
  });
  await page.goto("/cutout");
  const studio = page.locator('main[data-panel="cutout"] .studio');
  const status = studio.getByRole("status");
  const retry = studio.getByRole("button", { name: "Retry", exact: true });
  // The warm-up asks each code host once, by itself, shortly after the panel opens.
  await expect.poll(() => library.length).toBe(2);
  await expect(studio.locator(".intake .example")).toBeVisible();
  await expect(retry).toBeHidden();
  await expect(studio).not.toContainText("Could not load");

  await studio.locator(".intake .example").click();
  await expect(status).toHaveText("Could not load this tool. Check your connection, then choose Retry.");
  await expect(retry).toBeVisible();
  expect(library.length, "the job requests the library again").toBeGreaterThan(2);
  expect(weights).toEqual([]);
});

test("@craft @cutout @error an example that cannot be fetched is not blamed on the tool", async ({ page, context }) => {
  await context.route(/\/art\/drawer\.webp/, route => route.abort("internetdisconnected"));
  await page.goto("/cutout");
  const studio = page.locator('main[data-panel="cutout"] .studio');
  await studio.locator(".intake .example").click();
  await expect(studio.getByRole("status")).toHaveText("Could not open the example. Check your connection, then choose Retry.");
  await expect(studio.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
});
