// A tool that is ready on this device opens and works after the browser was closed, with no
// connection. This is the only browser test with the service worker on: the others turn it off,
// because page.route() does not see what a page asks through one. So this one sets no routes.
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { savedModels } from "./helpers/media-inference.mjs";

// A trace would keep a copy of every model.
test.use({ trace: "off" });

const offlineCopy = page => page.evaluate(async () => {
  const out = { finished: 0, urls: [] };
  for (const name of (await caches.keys()).filter(n => n.startsWith("td-offline-"))) for (const { url } of await (await caches.open(name)).keys()) {
    if (url.endsWith("/td-offline-complete")) out.finished++;
    else out.urls.push(url);
  }
  return out;
});

test("@find-moments @site a ready tool opens and saves after a browser restart with no connection", async ({ baseURL, channel, launchOptions }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  const files = await savedModels("find-moments"), byPath = new Map([...files.values()].map(f => ["/" + f.pin.sha256, f]));
  const server = createServer((req, res) => {
    const file = byPath.get(req.url);
    if (!file) return res.writeHead(404).end();
    res.writeHead(200, { "content-length": file.pin.bytes, "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" });
    createReadStream(file.path).pipe(res);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const profile = mkdtempSync(join(tmpdir(), "td-offline-"));
  let context;
  const start = async () => {
    await context?.close();
    context = await chromium.launchPersistentContext(profile, { ...launchOptions, channel, headless: true, acceptDownloads: true, baseURL, serviceWorkers: "allow" });
    return context.pages()[0] ?? context.newPage();
  };
  const url = qaRunUrl(new URL("/find-moments", baseURL));
  const run = async (page, as) => {
    const panel = page.locator('main[data-panel="find-moments"]'), button = panel.getByRole("button", { name: "Save JSON", exact: true });
    await panel.locator("input[type=file]").first().setInputFiles({ name: as + ".mp4", mimeType: "video/mp4", buffer: readFileSync("public/examples/story.mp4") });
    await expect(panel.locator(".filename")).toContainText(as, { timeout: 60_000 });
    await expect(panel.getByRole("button", { name: "Cancel", exact: true })).toBeHidden({ timeout: 120_000 });
    await expect(button).toBeEnabled({ timeout: 120_000 });
    const pending = page.waitForEvent("download");
    await button.click();
    const file = await pending;
    expect(file.suggestedFilename()).toContain(as);
    return JSON.parse(readFileSync(await file.path())).moments;
  };
  try {
    let page = await start();
    // Looking around keeps nothing.
    await page.goto(url);
    await expect(page.locator(".model-note")).toContainText("on first use");
    await page.waitForTimeout(1500);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    expect((await offlineCopy(page)).urls).toEqual([]);

    await page.evaluate(async ({ from, saved }) => {
      const cache = await caches.open("td-find-moments-v1");
      for (const [address, path] of saved) await cache.put(address, await fetch(from + path));
    }, { from: "http://127.0.0.1:" + server.address().port, saved: [...files].map(([address, f]) => [address, "/" + f.pin.sha256]) });
    await page.reload();
    const online = await run(page, "harborprivate");
    expect(online.length).toBeGreaterThan(0);
    await expect.poll(async () => { const c = await offlineCopy(page); return c.finished === 1 && c.urls.some(u => /moments-worker\.js\?v=/.test(u)) && c.urls.some(u => /simd-threaded\.wasm\?v=/.test(u)); }, { timeout: 60_000 }).toBe(true);
    const { urls } = await offlineCopy(page);
    for (const address of urls) {
      expect(address).not.toMatch(/\/api\/|\/examples\/|harborprivate|td_probe|td_qa_run/);
      expect(new URL(address).search).toMatch(/^(?:\?v=[0-9a-f]+)?$/);
    }

    // Closed, opened again without a connection and without the browser's own HTTP cache.
    await context.close();
    context = null;
    for (const name of ["Cache", "Code Cache"]) rmSync(join(profile, "Default", name), { recursive: true, force: true });
    expect(existsSync(join(profile, "Default", "Service Worker"))).toBe(true);
    page = await start();
    await context.setOffline(true);
    const response = await page.goto(url);
    expect(response.fromServiceWorker()).toBe(true);
    expect(await page.evaluate(() => [navigator.onLine, crossOriginIsolated])).toEqual([false, true]);
    expect(await run(page, "again")).toEqual(online);
    await page.reload();
    expect(await run(page, "reloaded")).toEqual(online);

    // Clear cache removes the pages too.
    await page.getByRole("button", { name: "How it works" }).click();
    await page.locator("#clearCacheBtn").click();
    await expect.poll(() => page.evaluate(async () => [(await caches.keys()).length, (await navigator.serviceWorker.getRegistrations()).length]), { timeout: 20_000 }).toEqual([0, 0]);
  } finally {
    await context?.close();
    server.closeAllConnections();
    server.close();
    rmSync(profile, { recursive: true, force: true });
  }
});
