import { test, expect } from "../fixture.mjs";

test("@voice CPU playback when CacheStorage.open rejects", async ({ page }) => {
  await checkPlayback(page, "open");
});

test("@voice CPU playback when reading caches throws", async ({ page }) => {
  await checkPlayback(page, "getter");
});

test("@voice direct playback when both workers and cache access are blocked", async ({ page }) => {
  await checkPlayback(page, "direct");
});

async function checkPlayback(page, mode) {
  const downloads = [];
  page.on("request", req => {
    const url = new URL(req.url());
    if (url.hostname === "models.tooldrawer.app" || url.hostname === "huggingface.co")
      downloads.push(url);
  });
  await page.addInitScript(mode => {
    function blockStorage(mode) {
      const denied = key => () => { throw new DOMException(key + " blocked", "SecurityError"); };
      for (const key of ["localStorage", "indexedDB"]) {
        Object.defineProperty(self, key, { get: denied(key) });
      }
      if (mode !== "open") Object.defineProperty(self, "caches", { configurable: true, get: denied("caches") });
      else CacheStorage.prototype.open = async () => denied("caches.open")();
      Object.defineProperty(navigator, "storage", { get: denied("navigator.storage") });
    }
    blockStorage(mode);
    window.Worker = class extends Worker {
      constructor(...args) {
        if (mode === "direct" && args[1]?.name === "ToolDrawer inference")
          throw new DOMException("Workers unavailable", "SecurityError");
        super(...args);
        this.addEventListener("message", ({ data }) => {
          if (data?.error) window.workerError = data.error;
        });
      }
    };
    Object.defineProperty(navigator, "gpu", { value: undefined });

    // Init scripts only run in frames. Apply the same denial inside the inference worker.
    const createURL = URL.createObjectURL;
    URL.createObjectURL = function (blob) {
      if (blob.type === "text/javascript") {
        blob = new Blob([`(${blockStorage})("${mode}");\n`, blob], { type: blob.type });
      }
      return createURL.call(URL, blob);
    };
  }, mode);

  await page.goto("/voice?text=The%20train%20arrives%20at%20noon.");
  await expect(page.locator("#v-model")).toHaveValue("small");
  await page.locator("#v-playBtn").click();
  await page.waitForFunction(() => {
    const error = document.querySelector("#v-err");
    if (!error.hidden) throw Error(window.workerError || error.innerText);
    return player.currentSrc.startsWith("blob:") && !player.paused && player.currentTime > 0.08;
  }, null, { timeout: 120_000 });
  await expect(page.locator("#statusText")).toContainText("Ready on this device");
  if (mode === "direct") {
    expect(downloads[0]?.hostname).toBe("models.tooldrawer.app");
    expect(downloads.some(url => url.pathname.includes("/resolve/main/"))).toBe(false);
  }
  await page.waitForFunction(() => player.ended);
  await expect(page.locator("#v-err")).toBeHidden();
  expect(await page.evaluate(() => mediaLog.filter(entry => entry.event === "error"))).toEqual([]);
}
