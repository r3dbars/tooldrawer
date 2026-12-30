// Two real tabs share the registration. Only the model cache keys are needed:
// Data Saver prevents a warmup, and the test never asks for inference.
import { once } from "node:events";
import { createServer, request } from "node:http";
import { test, expect } from "@playwright/test";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { FIND_MOMENTS_ASSETS, FIND_MOMENTS_CACHE } from "../../src/tools/find-moments/assets.js";

const seed = page => page.evaluate(async ({ name, urls }) => {
  const cache = await caches.open(name);
  for (const url of urls) await cache.put(url, new Response("synthetic"));
}, { name: FIND_MOMENTS_CACHE, urls: FIND_MOMENTS_ASSETS.map(asset => asset.url) });

test("@find-moments @site a tab opened offline repairs a damaged tool page on reconnect", async ({ browser, baseURL }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  const context = await browser.newContext({ serviceWorkers: "allow" });
  try {
    await context.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
    const first = await context.newPage();
    await first.goto(qaRunUrl(baseURL + "/health"));
    await seed(first);
    await first.goto(qaRunUrl(baseURL + "/find-moments"));
    await expect.poll(() => first.evaluate(async () => !!navigator.serviceWorker.controller &&
      !!(await caches.match("/td-offline-complete")))).toBe(true);
    const savedPage = tab => tab.evaluate(async () => (await caches.match("/transcribe"))?.text());
    const original = await savedPage(first);
    expect(original).toContain("Speech to Text");
    await first.close();

    await context.setOffline(true);
    const page = await context.newPage();
    expect((await page.goto(qaRunUrl(baseURL + "/find-moments"))).fromServiceWorker()).toBe(true);
    await expect(page.locator(".model-note")).toContainText("Ready on this device");
    await page.evaluate(async () => {
      const shell = await caches.open((await caches.keys()).find(name => name.startsWith("td-offline-shell-")));
      const { headers } = await shell.match("/transcribe");
      await shell.put("/transcribe", new Response("damaged", { headers }));
    });
    // Let the initial one-second save timer fire without a connection.
    await page.waitForTimeout(2000);
    expect(await savedPage(page)).toBe("damaged");
    await context.setOffline(false);
    await page.waitForFunction(() => navigator.onLine);
    await expect.poll(async () => await savedPage(page) === original).toBe(true);
    await context.setOffline(true);
    expect((await page.goto(qaRunUrl(baseURL + "/transcribe"))).fromServiceWorker()).toBe(true);
    await expect(page.locator("#toolSwitchName")).toHaveText("Speech to Text");
  } finally {
    await context.close();
  }
});

test("@find-moments @site Clear cache while the other tab is still downloading its first worker", async ({ browser, baseURL }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  const held = Promise.withResolvers(), release = Promise.withResolvers();
  // Service worker script downloads don't go through page.route().
  const site = createServer(async (req, res) => {
    const url = new URL(req.url, baseURL);
    if (url.origin !== new URL(baseURL).origin) return res.writeHead(403).end();
    if (url.pathname === "/sw.js") {
      held.resolve();
      await release.promise;
    }
    const upstream = request(url, { method: req.method, headers: req.headers },
      reply => reply.pipe(res.writeHead(reply.statusCode, reply.headers)));
    upstream.on("error", () => res.destroy());
    req.pipe(upstream);
  });
  const context = await browser.newContext({ serviceWorkers: "allow" });
  try {
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const origin = "http://127.0.0.1:" + site.address().port;
    await context.addInitScript(() => Object.defineProperty(navigator, "connection", { value: { saveData: true } }));
    const first = await context.newPage(), second = await context.newPage();
    await first.goto(qaRunUrl(origin + "/transcribe"));
    await seed(first);
    await first.getByRole("button", { name: "How it works" }).click();
    await second.goto(qaRunUrl(origin + "/find-moments"));
    await held.promise;
    const clear = first.locator("#clearCacheBtn");
    await clear.click();
    await expect(clear).toBeEnabled();
    expect(await first.evaluate(() => caches.keys())).toEqual([]);
    release.resolve();
    await expect.poll(() => second.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    await context.setOffline(true);
    await second.waitForFunction(() => !navigator.onLine);
    await context.setOffline(false);
    await second.waitForFunction(() => navigator.onLine);
    await second.waitForTimeout(3200);
    await first.close();
    await second.close();
    const fresh = await context.newPage();
    await fresh.goto(qaRunUrl(origin + "/health"));
    expect(await fresh.evaluate(async () => [await caches.keys(), (await navigator.serviceWorker.getRegistrations()).length])).toEqual([[], 0]);

    // Cancelling that install must leave the next deliberate save usable.
    await seed(fresh);
    await fresh.goto(qaRunUrl(origin + "/find-moments"));
    await expect.poll(() => fresh.evaluate(async () => !!navigator.serviceWorker.controller &&
      !!(await caches.match("/td-offline-complete")))).toBe(true);
    await context.setOffline(true);
    expect((await fresh.reload()).fromServiceWorker()).toBe(true);
  } finally {
    release.resolve();
    await context.close();
    site.closeAllConnections();
    site.close();
  }
});

for (const paused of [true, false]) test("@find-moments @site Clear cache survives the other tab coming back online " +
    (paused ? "after a paused lookup" : "without a broadcast"), async ({ browser, baseURL }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  const context = await browser.newContext({ serviceWorkers: "allow" });
  try {
    await context.addInitScript(listening => {
      if (!listening) delete window.BroadcastChannel;
      Object.defineProperty(navigator, "connection", { value: { saveData: true } });
      const workers = navigator.serviceWorker, register = workers.register;
      window.registrations = 0;
      workers.register = function (...args) {
        window.registrations++;
        return register.apply(this, args);
      };
    }, paused);
    const first = await context.newPage(), second = await context.newPage();
    const ready = page => page.evaluate(async () => !!navigator.serviceWorker.controller &&
      window.registrations > 0 && !!(await caches.match("/td-offline-complete")));
    const left = () => second.evaluate(async () => [await caches.keys(), (await navigator.serviceWorker.getRegistrations()).length]);

    await first.goto(qaRunUrl(baseURL + "/health"));
    await seed(first);
    const url = qaRunUrl(baseURL + "/find-moments");
    await Promise.all([first.goto(url), second.goto(url)]);
    for (const page of [first, second]) await expect.poll(() => ready(page)).toBe(true);
    await first.getByRole("button", { name: "How it works" }).click();
    if (paused) {
      // Hold a real positive result across Clear. Opening that name afterwards
      // would create a new, empty cache on the device.
      await second.evaluate(async bucket => {
        const has = caches.has.bind(caches), hold = Promise.withResolvers(), started = Promise.withResolvers();
        window.resumeLookup = hold.resolve;
        caches.has = async name => {
          const found = await has(name);
          if (found && name === bucket) {
            caches.has = has;
            started.resolve();
            await hold.promise;
          }
          return found;
        };
        window.dispatchEvent(new Event("focus"));
        await started.promise;
      }, FIND_MOMENTS_CACHE);
    }
    await first.locator("#clearCacheBtn").click();
    await expect.poll(left).toEqual([[], 0]);
    if (paused) {
      await second.evaluate(() => window.resumeLookup());
      await expect(second.locator(".model-note")).toContainText("MB download");
      expect(await left()).toEqual([[], 0]);
    } else {
      // Opening Voice can create an empty cache. Even a partial new model in
      // the original bucket must not let the old tab restart registration.
      await first.evaluate(async ({ bucket, url }) => {
        await caches.open("transformers-cache");
        const cache = await caches.open(bucket);
        await cache.put(url, new Response("partial"));
      }, { bucket: FIND_MOMENTS_CACHE, url: FIND_MOMENTS_ASSETS[0].url });
    }

    const cleared = await left();
    const attempts = await second.evaluate(() => window.registrations);
    await context.setOffline(true);
    await second.waitForFunction(() => !navigator.onLine);
    await context.setOffline(false);
    await second.waitForFunction(() => navigator.onLine);
    // Registration is debounced for a second after the online event.
    await second.waitForTimeout(3000);
    expect(await second.evaluate(() => window.registrations)).toBe(attempts);
    expect(await left()).toEqual(cleared);

    // A tab loaded while the registration is gone also needs to be claimed
    // when the second tab saves a model again.
    await first.reload();
    expect(await first.evaluate(() => !!navigator.serviceWorker.controller)).toBe(false);
    await seed(first);
    await second.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect.poll(() => ready(second)).toBe(true);
    expect(await second.evaluate(() => window.registrations)).toBeGreaterThan(attempts);
    await expect.poll(() => first.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    await context.setOffline(true);
    expect((await first.reload()).fromServiceWorker()).toBe(true);
  } finally {
    await context.close();
  }
});
