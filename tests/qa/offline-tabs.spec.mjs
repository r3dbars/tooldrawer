// Two real tabs share the registration. Only the model cache keys are needed:
// Data Saver prevents a warmup, and the test never asks for inference.
import { test, expect } from "@playwright/test";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { FIND_MOMENTS_ASSETS, FIND_MOMENTS_CACHE } from "../../src/tools/find-moments/assets.js";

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
    const seed = () => first.evaluate(async ({ name, urls }) => {
      const cache = await caches.open(name);
      for (const url of urls) await cache.put(url, new Response("synthetic"));
    }, { name: FIND_MOMENTS_CACHE, urls: FIND_MOMENTS_ASSETS.map(asset => asset.url) });
    const ready = page => page.evaluate(async () => !!navigator.serviceWorker.controller &&
      window.registrations > 0 && !!(await caches.match("/td-offline-complete")));
    const left = () => second.evaluate(async () => [await caches.keys(), (await navigator.serviceWorker.getRegistrations()).length]);

    await first.goto(qaRunUrl(baseURL + "/health"));
    await seed();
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
      await expect(second.locator(".model-note")).toContainText("on first use");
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
    await seed();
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
