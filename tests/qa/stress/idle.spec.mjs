import { test, expect } from "../fixture.mjs";
import { websiteApps } from "../../../src/website.js";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";

// Each test gets a fresh browser context, including HTTP and Cache Storage.
for (const { path, label } of TOOL_REGISTRY) {
  if (path === "/voice") continue; // Voice preparation is covered in narration.spec.mjs.
  test(`${label} opens cold and stays idle without downloading models`, async ({ page, context }) => {
    const downloads = [];
    // Catch worker requests and failed attempts before any weights transfer.
    await context.route(url =>
      /(^|\.)(models\.tooldrawer\.app|huggingface\.co|hf\.co)$/i.test(url.hostname) ||
      /\.(onnx(?:_data)?|bin|tflite|safetensors|gguf|traineddata(?:\.gz)?)$/i.test(url.pathname),
    route => {
      const request = route.request();
      if (request.method() !== "GET") return route.continue();
      downloads.push(request.url());
      return route.abort();
    });

    expect((await page.goto(path)).ok()).toBe(true);
    await expect(page.locator("#toolSwitchName")).toHaveText(websiteApps[path.slice(1)] || label);
    await expect(page.locator("main:visible")).toHaveCount(1);
    // Observe delayed warm-up after mount without interacting with the drawer.
    await page.waitForTimeout(3000);
    expect(downloads, `Idle model requests on ${path}`).toEqual([]);
  });
}
