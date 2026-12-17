import { test, expect } from "../fixture.mjs";

test("Clear cache removes local models and voices while preserving unrelated data", async ({ page }) => {
  await page.goto("/voice");
  await page.locator("#standaloneBar summary").click();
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
  await page.evaluate(async () => {
    const cache = await caches.open("transformers-cache");
    await cache.put("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/onnx/model.onnx", new Response("mock"));
  });
  await page.goto("/voice?text=Read%20my%20script.");
  const model = page.locator("#v-model");
  await expect(page.locator("#v-options")).toHaveJSProperty("hidden", false);
  await expect(model).toHaveValue("fast");
  await expect.poll(() => page.evaluate(() => window.usedGpu)).toBe(true);
  await page.evaluate(() => { window.started = false; window.usedGpu = undefined; navigator.connection.saveData = true; localStorage.setItem("tooldrawer:voice-model", "small"); });
  await page.locator("#standaloneBar summary").click();
  await page.getByRole("button", { name: "Clear cache" }).click();
  await page.waitForFunction(() => window.finishDeletion);
  await page.locator("#v-playBtn").click();
  expect(await page.evaluate(() => !!window.started)).toBe(false);
  await page.evaluate(() => window.finishDeletion());
  await expect(model).toHaveValue("small");
  await expect.poll(() => page.evaluate(() => window.usedGpu)).toBe(false);
  await page.locator("#v-cancel").click();
  expect(await page.evaluate(() => localStorage.getItem("tooldrawer:voice-model"))).toBe("small");
});

test("OCR reuses the language across reloads and Clear cache preserves unrelated IndexedDB keys", async ({ page }) => {
  let downloads = 0;
  page.context().on("request", r => {
    if (new URL(r.url()).pathname.endsWith("/eng.traineddata.gz")) downloads++;
  });
  async function scan() {
    await page.goto("/extract");
    const tool = page.locator("main:visible .studio");
    await tool.getByRole("button", { name: "Try a sample" }).click();
    await expect(tool.getByLabel("Extracted text")).toHaveValue(/lemon dressing/i, { timeout: 90000 });
  }
  await scan();
  expect(downloads).toBeGreaterThan(0);
  const cold = downloads;
  await scan();
  expect(downloads).toBe(cold);
  const entries = seed => page.evaluate(seed => new Promise((resolve, reject) => {
    const req = indexedDB.open("keyval-store");
    req.onerror = () => reject(req.error);
    req.onsuccess = () => {
      const db = req.result;
      const tx = db.transaction("keyval", "readwrite");
      const store = tx.objectStore("keyval");
      if (seed) store.put("untouched", "another-app");
      const keys = store.getAllKeys();
      tx.oncomplete = () => resolve(keys.result);
      tx.onabort = () => reject(tx.error);
      db.close();
    };
  }), seed);
  expect(await entries(true)).toContainEqual(expect.stringMatching(/^tooldrawer-ocr-/));
  await page.goto("/voice");
  await page.locator("#standaloneBar summary").click();
  const clear = page.getByRole("button", { name: "Clear cache" });
  await clear.click();
  await expect(clear).toBeEnabled();
  expect(await entries(false)).toEqual(["another-app"]);
  await scan();
  expect(downloads).toBeGreaterThan(cold);
});
