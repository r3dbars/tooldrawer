import { test, expect } from "../fixture.mjs";
import models from "../../../src/tools/model-files.json" with { type: "json" };

test("Clear cache removes local models and voices while preserving unrelated data", async ({ page }) => {
  await page.goto("/voice");
  await page.getByRole("button", { name: "How it works" }).click();
  const clear = page.getByRole("button", { name: "Clear cache" });
  await expect(clear).toBeVisible();

  const entries = [
    ["transformers-cache", "/models/model.onnx", "synthetic model"],
    ["kokoro-voices", "/voices/af_bella.bin", "synthetic voice"],
    ["unrelated-app-v1", "/offline/note.txt", "keep this note"],
  ];
  await page.evaluate(async entries => {
    for (const [name, path, body] of entries) {
      const cache = await caches.open(name);
      await cache.put(path, new Response(body));
    }
  }, entries);

  const readEntries = () => page.evaluate(entries => Promise.all(
    entries.map(async ([cacheName, path]) => {
      const response = await caches.match(path, { cacheName });
      return response ? response.text() : null;
    }),
  ), entries);

  expect(await readEntries()).toEqual(entries.map(([, , body]) => body));
  await clear.click();
  await expect(clear).toBeEnabled();
  expect(await readEntries()).toEqual([null, null, "keep this note"]);
});

test("@voice clearing cached GPU weights respects the saved choice on the next Play", async ({ page }) => {
  await page.addInitScript(() => {
    // Test the cache decision without needing WebGPU hardware or a real download.
    Object.defineProperties(navigator, {
      gpu: { value: { requestAdapter: async () => ({}) } },
      deviceMemory: { value: 8 },
      maxTouchPoints: { value: 0 },
      connection: { value: {} },
    });
    const original = CacheStorage.prototype.delete;
    CacheStorage.prototype.delete = async function(name) {
      await new Promise(resolve => window.finishDeletion = resolve);
      return original.call(this, name);
    };
    window.Worker = class extends Worker {
      constructor(...args) {
        if (args[1]?.name === "ToolDrawer inference") {
          window.started = true;
          super(URL.createObjectURL(new Blob(["postMessage({started:true})"], { type: "text/javascript" })));
        } else super(...args);
      }
      postMessage(input) { window.usedGpu = input.gpu; }
    };
  });
  await page.goto("/health");
  // Every file of the GPU voice, so the page loads the saved copy as it opens.
  await page.evaluate(async names => {
    const cache = await caches.open("transformers-cache");
    for (const name of names) await cache.put("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/" + name, new Response("mock"));
  }, Object.keys(models["Kokoro-82M-v1.0-ONNX"].files).filter(name => name !== "onnx/model_quantized.onnx"));
  await page.goto("/voice?text=Read%20my%20script.");
  const model = page.locator("#v-model");
  await expect(page.locator("#v-options")).toHaveJSProperty("hidden", false);
  await expect(model).toHaveValue("fast");
  await expect.poll(() => page.evaluate(() => window.usedGpu)).toBe(true);
  await page.evaluate(() => { window.started = false; window.usedGpu = undefined; navigator.connection.saveData = true; localStorage.setItem("tooldrawer:voice-model", "small"); });
  await page.getByRole("button", { name: "How it works" }).click();
  await page.getByRole("button", { name: "Clear cache" }).click();
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => window.finishDeletion);
  await page.locator("#v-playBtn").click();
  expect(await page.evaluate(() => !!window.started)).toBe(false);
  await page.evaluate(() => window.finishDeletion());
  await expect(model).toHaveValue("small");
  await expect.poll(() => page.evaluate(() => window.usedGpu)).toBe(false);
  await page.locator("#v-cancel").click();
  expect(await page.evaluate(() => localStorage.getItem("tooldrawer:voice-model"))).toBe("small");
});
