// A tool that is ready on this device opens and works after the browser was closed, with no
// connection. This is the only browser test with the service worker on: the others turn it off,
// because page.route() does not see what a page asks through one. So this one sets no routes, and
// also holds the checks of an ordinary online visit with the worker on.
import { createReadStream, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { once } from "node:events";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, expect, test } from "@playwright/test";
import { qaRunUrl } from "../../scripts/loop/qa-run.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import * as current from "../../src/worker/html.generated.js";
import { secondBuild } from "./helpers/offline-build.mjs";
import { savedModels } from "./helpers/media-inference.mjs";
import { momentsFromList } from "../../scripts/parity/moments-list.mjs";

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

async function clearCache(page) {
  await page.getByRole("button", { name: "How it works" }).click();
  await page.locator("#clearCacheBtn").click();
  await expect.poll(() => page.evaluate(async () => [await caches.keys(), (await navigator.serviceWorker.getRegistrations()).length]),
    { timeout: 20_000 }).toEqual([[], 0]);
}

const run = async (page, as) => {
  const panel = page.locator('main[data-panel="find-moments"]'), button = panel.getByRole("button", { name: "Save list", exact: true });
  await panel.locator("input[type=file]").first().setInputFiles({ name: as + ".mp4", mimeType: "video/mp4", buffer: readFileSync("public/examples/story.mp4") });
  await expect(panel.locator(".filename")).toContainText(as, { timeout: 60_000 });
  await expect(panel.getByRole("button", { name: "Cancel", exact: true })).toBeHidden({ timeout: 120_000 });
  await expect(button).toBeEnabled({ timeout: 120_000 });
  const pending = page.waitForEvent("download");
  await button.click();
  const file = await pending;
  expect(file.suggestedFilename()).toContain(as);
  return momentsFromList(readFileSync(await file.path()));
};

// A browser profile of its own, and the pinned model on a local server.
async function setUp({ channel, launchOptions }) {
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
    context = await chromium.launchPersistentContext(profile, { ...launchOptions, channel, headless: true, acceptDownloads: true, serviceWorkers: "allow" });
    return context.pages()[0] ?? context.newPage();
  };
  return {
    start,
    async restartOffline() {
      await context.close();
      context = null;
      for (const name of ["Cache", "Code Cache"]) rmSync(join(profile, "Default", name), { recursive: true, force: true });
      const page = await start();
      await context.setOffline(true);
      return page;
    },
    context: () => context,
    // Put the model where a finished download leaves it.
    seed: page => page.evaluate(async ({ from, saved }) => {
      const cache = await caches.open("td-find-moments-v1");
      for (const [address, path] of saved) {
        const response = await fetch(from + path);
        if (!response.ok) throw Error("Could not seed the pinned local model");
        await cache.put(address, response);
      }
    }, { from: "http://127.0.0.1:" + server.address().port, saved: [...files].map(([address, f]) => [address, "/" + f.pin.sha256]) }),
    async end() {
      await context?.close();
      server.closeAllConnections();
      server.close();
      rmSync(profile, { recursive: true, force: true });
    },
  };
}

// The model note and even a successful export can precede registration. The
// worker finishes the shell before saving code reported by the tool's worker.
// Check exact versions in their own stores so an older release cannot satisfy us.
async function kept(page, { APP_BUILD: build, VIDEO_LIBRARIES: libraries, JS_VERSION: js } = current) {
  await expect.poll(() => page.evaluate(async ({ build, libraries, js }) => {
    const workers = navigator.serviceWorker, site = await workers.getRegistration("/");
    if (!workers.controller || site?.active !== workers.controller || site.active.state !== "activated" ||
        site.installing || site.waiting) return "waiting for control";
    const names = await caches.keys();
    for (const name of names.filter(n => n.startsWith("td-offline-shell-"))) {
      const shell = await caches.open(name), mark = await (await shell.match("/td-offline-complete"))?.json();
      if (mark?.build !== build || mark.libraries !== libraries) continue;
      const script = "/tools.js?v=" + js;
      const html = await (await shell.match("/find-moments"))?.text();
      if (!html?.includes('src="' + script + '"') || !await shell.match(script)) return "missing page or " + script;
      const code = "td-offline-code-v1";
      for (const file of ["moments-worker.js?v=" + build, ...["ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs",
        "ort-wasm-simd-threaded.wasm"].map(path => path + "?v=" + libraries)]) {
        const hit = await caches.match("/edit-video-runtime/" + file, { cacheName: code });
        if (!hit?.headers.has("x-td-sha256")) return "missing " + file;
      }
      return "ready";
    }
    return "missing completed shell " + build;
  }, { build, libraries, js }), { timeout: 60_000 }).toBe("ready");
}

test("@find-moments @site a ready tool opens and saves after a browser restart with no connection", async ({ baseURL, channel, launchOptions }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  const browser = await setUp({ channel, launchOptions }), { start } = browser, url = qaRunUrl(new URL("/find-moments", baseURL));
  try {
    let page = await start();
    // Looking around keeps nothing.
    await page.goto(url);
    await expect(page.locator(".model-note")).toContainText("MB download");
    await page.waitForTimeout(1500);
    expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);
    expect((await offlineCopy(page)).urls).toEqual([]);

    await browser.seed(page);
    await page.reload();
    const online = await run(page, "harborprivate");
    expect(online.length).toBeGreaterThan(0);
    await kept(page);
    const { urls, finished } = await offlineCopy(page);
    expect(finished).toBe(1);
    for (const address of urls) {
      expect(address).not.toMatch(/\/api\/|\/examples\/|harborprivate|td_probe|td_qa_run/);
      expect(new URL(address).search).toMatch(/^(?:\?v=[0-9a-f]+)?$/);
    }

    // Closed, opened again without a connection and without the browser's own HTTP cache.
    page = await browser.restartOffline();
    const response = await page.goto(url);
    expect(response.fromServiceWorker()).toBe(true);
    expect(await page.evaluate(() => [navigator.onLine, crossOriginIsolated])).toEqual([false, true]);
    expect(await run(page, "again")).toEqual(online);
    await page.reload();
    expect(await run(page, "reloaded")).toEqual(online);

    // Clear cache removes the pages too.
    await clearCache(page);
  } finally {
    await browser.end();
  }
});

// Start each update on a quiet page controlled by the previous worker. A retained
// shell (especially on rollback) does not mean the new worker has taken control.
test("@find-moments @site offline restart survives an interrupted update, upgrade, rollback and Clear cache", async ({ baseURL, channel, launchOptions }) => {
  test.setTimeout(300_000);
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  const dir = mkdtempSync("dist/offline-build-");
  const errors = [];
  let browser, next, release = current, interrupt = false, held;
  const site = createServer((req, res) => {
    const url = new URL(req.url, "http://" + req.headers.host);
    // During install the worker asks for an unmarked page after saving the scripts.
    if (interrupt && release === next && req.url === "/find-moments") {
      if (held) return res.destroy();
      res.writeHead(200, { "content-type": "text/html", "content-length": "1024" });
      res.write("<html>");
      held = res;
      return;
    }
    if (release === next && req.method === "GET" && !/^\/(?:art\/|fonts\/|favicon|health)/.test(url.pathname)) {
      next.serve(url, res).catch(error => { errors.push(error.message); res.destroy(); });
      return;
    }
    const ask = request(new URL(req.url, baseURL), { method: req.method, headers: req.headers }, answer => answer.pipe(res.writeHead(answer.statusCode, answer.headers)));
    ask.on("error", () => res.destroy());
    req.pipe(ask);
  });
  try {
    next = await secondBuild(dir);
    expect(next.APP_BUILD).not.toBe(current.APP_BUILD);
    expect(next.JS_VERSION).not.toBe(current.JS_VERSION);
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const origin = "http://127.0.0.1:" + site.address().port, url = qaRunUrl(origin + "/find-moments");
    browser = await setUp({ channel, launchOptions });
    let page = await browser.start();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(qaRunUrl(origin + "/health"));
    await browser.seed(page);
    await page.goto(url);
    const first = await run(page, "original");
    expect(first.length).toBeGreaterThan(0);
    await kept(page);

    const update = async target => {
      await browser.context().setOffline(false);
      await page.goto(qaRunUrl(origin + "/health"));
      release = target;
      await page.evaluate(async () => {
        const site = await navigator.serviceWorker.getRegistration("/");
        window.previous = site.active;
        await site.update();
      });
    };
    const reopen = async (expected, name) => {
      page = await browser.restartOffline();
      page.on("pageerror", error => errors.push(error.message));
      expect((await page.goto(url)).fromServiceWorker()).toBe(true);
      expect(await page.evaluate(() => [navigator.onLine, crossOriginIsolated])).toEqual([false, true]);
      await expect(page.locator('script[src^="/tools.js?"]')).toHaveAttribute("src", "/tools.js?v=" + expected.JS_VERSION);
      expect(await page.locator("html").getAttribute("data-upgraded")).toBe(expected === next ? "yes" : null);
      expect(await run(page, name)).toEqual(first);
    };

    await test.step("Interrupt the page download and reopen the original build offline", async () => {
      interrupt = true;
      await update(next);
      await expect.poll(() => !!held).toBe(true);
      expect(await page.evaluate(() => navigator.serviceWorker.getRegistration("/").then(site => site.installing?.state))).toBe("installing");
      await browser.context().setOffline(true);
      held.destroy();
      await expect.poll(() => page.evaluate(async () => {
        const site = await navigator.serviceWorker.getRegistration("/");
        return [site.installing?.state ?? null, site.waiting?.state ?? null, site.active === window.previous];
      })).toEqual([null, null, true]);
      expect((await offlineCopy(page)).finished).toBe(1);
      interrupt = false;
      await reopen(current, "interrupted");
    });

    for (const [target, name] of [[next, "upgrade"], [current, "rollback"]]) {
      await test.step("Verify the script and saved result offline after " + name, async () => {
        await update(target);
        await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== window.previous), { timeout: 30_000 }).toBe(true);
        await kept(page, target);
        expect((await offlineCopy(page)).finished).toBe(2);
        await reopen(target, name);
      });
    }

    await test.step("Clear cache and verify another offline restart cannot open the page", async () => {
      await clearCache(page);
      page = await browser.restartOffline();
      await expect(page.goto(url)).rejects.toThrow(/ERR_INTERNET_DISCONNECTED/);
    });
    expect(errors).toEqual([]);
  } finally {
    await browser?.end();
    site.closeAllConnections();
    site.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// The site behind a switch: `older` answers like a release from before there was a service worker.
// It takes the usage reports too, because a local Worker has its collector off.
test("@find-moments @site with the service worker on, online visits get the site's own files, reports arrive and a release without /sw.js still works", async ({ baseURL, channel, launchOptions }) => {
  const seen = [];
  let older = false;
  const site = createServer((req, res) => {
    const { pathname } = new URL(req.url, baseURL), entry = { method: req.method, url: req.url, pathname };
    seen.push(entry);
    if (older && pathname === "/sw.js") { entry.status = 404; return res.writeHead(404).end(); }
    if (pathname === "/api/events") {
      let body = "";
      req.setEncoding("utf8").on("data", part => { body += part; }).on("end", () => { entry.events = JSON.parse(body); res.writeHead(202).end(); });
      return;
    }
    const page = pathname === "/find-moments", { "if-none-match": known, ...headers } = req.headers;
    // Today's page is not the older release's page, and that one is changed below.
    if (page) headers["accept-encoding"] = "identity";
    if (known && !(older && page)) headers["if-none-match"] = known;
    const ask = request(new URL(req.url, baseURL), { method: req.method, headers }, async answer => {
      entry.status = answer.statusCode;
      if (!older || !page) return answer.pipe(res.writeHead(answer.statusCode, answer.headers));
      let html = "";
      for await (const part of answer.setEncoding("utf8")) html += part;
      const { "content-length": _, ...headers } = answer.headers;
      res.writeHead(answer.statusCode, headers).end(html.replace("<html", "<html data-release=older"));
    });
    ask.on("error", () => res.destroy());
    req.pipe(ask);
  });
  site.listen(0, "127.0.0.1");
  await once(site, "listening");
  const url = qaRunUrl(`http://127.0.0.1:${site.address().port}/find-moments`), browser = await setUp({ channel, launchOptions });
  const release = page => page.evaluate(() => document.documentElement.dataset.release ?? "today");
  // 304 is the site saying that the browser's own copy is still today's.
  const asked = path => seen.filter(r => r.pathname === path && (r.status === 200 || r.status === 304)).length;
  const events = () => seen.flatMap(r => r.events ?? []);
  // The whole job is reported, in words the collector takes.
  const reported = async () => {
    await expect.poll(() => events().map(e => e.event), { timeout: 30_000 }).toEqual(expect.arrayContaining(["model_load", "run_finished"]));
    // The collector takes the two audit marks off before it checks a report.
    expect(events().filter(({ probe, qa_run, ...event }) => probe !== "audit" || !qa_run || !validEvent(event))).toEqual([]);
  };
  try {
    let page = await browser.start();
    await page.goto(url);
    await browser.seed(page);
    await page.reload();
    const first = await run(page, "first");
    await kept(page);

    // An ordinary online visit through the worker, after a restart.
    page = await browser.start();
    seen.length = 0;
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(url);
    expect(await page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);
    expect(asked("/find-moments"), `the page came from the site: ${JSON.stringify(seen.map(r => [r.pathname, r.status]))}`).toBeGreaterThan(0);
    expect(await run(page, "online")).toEqual(first);
    await reported();

    // The release is taken back to one that has no service worker. The browser keeps the one
    // it has, and it must not get in the way.
    older = true;
    page = await browser.start();
    page.on("pageerror", error => errors.push(error.message));
    seen.length = 0;
    await page.goto(url);
    expect(await release(page)).toBe("older");
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/"))?.update().catch(() => {}));
    expect(seen.some(r => r.pathname === "/sw.js" && r.status === 404), "the browser asked for the missing worker").toBe(true);
    await page.reload();
    expect(await release(page)).toBe("older");
    expect(asked("/find-moments")).toBeGreaterThanOrEqual(2);
    expect(await run(page, "older")).toEqual(first);
    await reported();
    expect(errors).toEqual([]);
  } finally {
    await browser.end();
    site.closeAllConnections();
    site.close();
  }
});

// What stops or slows an install. Clear cache is what people press then. "is full" gives this
// site alone a small quota in this browser. The computer's disk is not touched.
for (const trouble of ["loses a file", "is full", "is slow", "hangs"]) {
  test(`@find-moments @site Clear cache finishes and stays clear when the offline copy ${trouble}`, async ({ baseURL, channel, launchOptions }) => {
    const held = [], late = trouble === "is slow" || trouble === "hangs";
    let asked = 0;
    const site = createServer((req, res) => {
      const pass = () => {
        const ask = request(new URL(req.url, baseURL), { method: req.method, headers: req.headers }, answer => answer.pipe(res.writeHead(answer.statusCode, answer.headers)));
        ask.on("error", () => res.destroy());
        req.pipe(ask);
      };
      if (!/^\/static\/[0-9a-f]+\/guides\//.test(req.url)) return pass();
      asked++;
      if (trouble === "loses a file") return res.writeHead(500).end();
      if (late) held.push(pass);
      else pass();
    });
    site.listen(0, "127.0.0.1");
    await once(site, "listening");
    const browser = await setUp({ channel, launchOptions }), origin = `http://127.0.0.1:${site.address().port}`;
    try {
      const page = await browser.start();
      await page.goto(qaRunUrl(origin + "/find-moments"));
      await browser.seed(page);
      if (trouble === "is full") {
        const quota = await browser.context().newCDPSession(page);
        const { usage } = await quota.send("Storage.getUsageAndQuota", { origin });
        await quota.send("Storage.overrideQuotaForOrigin", { origin, quotaSize: Math.ceil(usage) + 200_000 });
      }
      const installing = () => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration("/"))?.installing);
      // Every worker this page starts, and how each one ended.
      await page.addInitScript(() => {
        window.ended = [];
        const workers = Object.getPrototypeOf(navigator.serviceWorker), { register } = workers;
        workers.register = async function (...args) {
          const site = await register.apply(this, args), worker = site.installing;
          worker?.addEventListener("statechange", () => window.ended.push(worker.state));
          return site;
        };
      });
      await page.reload();
      if (late) {
        await expect.poll(() => held.length, { timeout: 30_000 }).toBeGreaterThan(0);
        expect(await installing()).toBe(true);
      } else {
        await expect.poll(() => page.evaluate(() => window.ended), { timeout: 30_000 }).toContain("redundant");
        if (trouble === "loses a file") expect(asked).toBeGreaterThan(0);
        expect((await offlineCopy(page)).finished).toBe(0);
        // The tool itself works as before.
        expect((await run(page, "online")).length).toBeGreaterThan(0);
      }
      await page.getByRole("button", { name: "How it works" }).click();
      await page.locator("#clearCacheBtn").click();
      if (late) {
        // The rest of the files arrive after Clear cache was pressed, or after it stopped waiting.
        if (trouble === "hangs") await expect(page.locator("#clearCacheBtn")).toBeEnabled({ timeout: 15_000 });
        else await page.waitForTimeout(1500);
        await expect.poll(() => { for (const pass of held.splice(0)) pass(); return page.evaluate(() => window.ended.at(-1)); }, { timeout: 8000 }).toMatch(/activated|redundant/);
      }
      const left = () => page.evaluate(async () => [await caches.keys(), (await navigator.serviceWorker.getRegistrations()).length]);
      await expect.poll(left, { timeout: 4000 }).toEqual([[], 0]);
      await expect(page.locator("#clearCacheBtn")).toBeEnabled({ timeout: 4000 });
      // Nothing comes back later.
      await page.waitForTimeout(4000);
      expect(await left()).toEqual([[], 0]);
    } finally {
      await browser.end();
      site.closeAllConnections();
      site.close();
    }
  });
}
