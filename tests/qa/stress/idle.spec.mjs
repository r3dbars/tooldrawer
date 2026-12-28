import { test, expect } from "../fixture.mjs";
import { websiteApps } from "../../../src/website.js";
import { TOOL_REGISTRY } from "../../../src/tools/registry.js";
import files from "../../../src/tools/model-files.json" with { type: "json" };
import video from "../../../src/tools/edit-video/origins.json" with { type: "json" };
import { webUpscaler } from "../../../src/tools/real-upscale.js";

// Only the tools that prepare on entry should start fetching a model. Match
// the pinned asset on the mirror or the upstream host, not just any request.
function asksFor(pin) {
  const hashes = new Set(Object.values(pin.files).map(file => file.sha256));
  return url => url.includes("/" + (pin.npm || pin.revision) + "/") ||
    hashes.has(new URL(url).pathname.split("/").pop().split(".")[0]);
}
const prepares = {
  transcribe: asksFor(files["moonshine-tiny-ONNX"]),
  "clean-audio": asksFor(files.rnnoise),
  cutout: asksFor(files["ormbg-ONNX"]),
  upscale: url => url.startsWith(webUpscaler.object) || url === webUpscaler.url,
};
const speech = asksFor(video["cohere-transcribe-2.0-nano-ONNX"]);

// Each test gets a fresh browser context, including HTTP and Cache Storage.
for (const { id, path, label } of TOOL_REGISTRY) {
  if (path === "/voice") continue; // Voice preparation is covered in narration.spec.mjs.
  const prepare = prepares[id];
  const onUpload = id === "add-captions" || id === "edit-video";
  for (const manual of prepare || onUpload ? [false, true] : [false]) {
    const action = manual ? "respects a saved manual download preference"
      : prepare ? "starts its own model download on entry" : "opens cold and stays idle without downloading models";
    test(`${label} ${action}`, async ({ page, context }) => {
      if (manual) await page.addInitScript(key => localStorage.setItem("td-manual-model-" + key, "1"), id);
      const downloads = [];
      // Catch worker requests and failed attempts before any weights transfer.
      await context.route(url =>
        /(^|\.)(models\.tooldrawer\.app|huggingface\.co|hf\.co)$/i.test(url.hostname) ||
        (url.hostname === "cdn.jsdelivr.net" && url.pathname.startsWith("/npm/@shiguredo/")) ||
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
      if (prepare && !manual) {
        await expect.poll(() => downloads.some(prepare), { message: `Expected a model request on ${path}` }).toBe(true);
        return;
      }
      // Observe delayed warm-up after mount without interacting with the drawer.
      await page.waitForTimeout(3000);
      expect(downloads, `Idle model requests on ${path}`).toEqual([]);
      if (onUpload) {
        await page.locator("main:visible input[type=file]").setInputFiles("public/examples/story.mp4");
        await expect.poll(() => downloads.some(speech), { message: `Expected speech analysis after upload on ${path}` }).toBe(true);
      }
    });
  }
}
