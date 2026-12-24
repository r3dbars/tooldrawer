// Optional headless Chrome verification for scaling regression runs (--mode full).
// Uses ?td_probe=audit on every request and binds to the requested QA_PORT (default 9135).
import { existsSync, readFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";

const CHROME_CANDIDATES = [
  process.env.CHROME_PATH,
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
].filter(Boolean);

function findChrome() {
  return CHROME_CANDIDATES.find((p) => existsSync(p)) || null;
}

const pct = (arr, p) => {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return Number(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(3));
};

export async function measureBrowser(workDir, worker, ASSETS, { qaPort = Number(process.env.QA_PORT || 9135) } = {}) {
  const pwPath = join(workDir, "node_modules/playwright/index.mjs");
  const pwTestPath = join(workDir, "node_modules/@playwright/test/index.mjs");
  const modPath = existsSync(pwPath) ? pwPath : existsSync(pwTestPath) ? pwTestPath : null;
  if (!modPath) return { skipped: true, reason: "Playwright not installed in workspace" };

  const chromeExe = findChrome();
  const pw = await import(pathToFileURL(modPath).href);
  const chromium = pw.chromium || pw.default?.chromium;
  if (!chromium) return { skipped: true, reason: "Playwright chromium export missing" };

  const ctx = { waitUntil() {}, passThroughOnException() {} };
  const server = http.createServer(async (req, res) => {
    try {
      const addr = server.address();
      const url = `http://127.0.0.1:${addr.port}${req.url}`;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v !== undefined && k.toLowerCase() !== "accept-encoding") {
          headers.set(k, Array.isArray(v) ? v.join(", ") : v);
        }
      }
      const chunks = [];
      if (req.method !== "GET" && req.method !== "HEAD") {
        for await (const c of req) chunks.push(c);
      }
      const wReq = new Request(url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
      let wRes = await worker.fetch(wReq, { ASSETS }, ctx);
      if (wRes.status === 404 && ASSETS.fileFor(url)) {
        const f = ASSETS.fileFor(url);
        const ext = f.split(".").pop()?.toLowerCase();
        const mime = {
          js: "text/javascript",
          css: "text/css",
          svg: "image/svg+xml",
          webp: "image/webp",
          png: "image/png",
          jpg: "image/jpeg",
          woff2: "font/woff2",
          html: "text/html",
          json: "application/json",
        }[ext] || "application/octet-stream";
        wRes = new Response(readFileSync(f), { status: 200, headers: { "content-type": mime } });
      }
      res.statusCode = wRes.status;
      wRes.headers.forEach((v, k) => {
        if (k.toLowerCase() !== "content-encoding" && k.toLowerCase() !== "transfer-encoding") res.setHeader(k, v);
      });
      res.end(Buffer.from(await wRes.arrayBuffer()));
    } catch (e) {
      res.statusCode = 500;
      res.end(String(e));
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(qaPort, "127.0.0.1", resolveListen);
  });
  const boundPort = server.address().port;
  const baseUrl = `http://127.0.0.1:${boundPort}`;

  let browser;
  try {
    browser = await chromium.launch({ ...(chromeExe ? { executablePath: chromeExe } : {}), headless: true });
    const measureViewport = async (viewport) => {
      const context = await browser.newContext({ viewport });
      const page = await context.newPage();
      const consoleErrors = [];
      page.on("pageerror", (e) => consoleErrors.push(String(e)));

      // 1. Homepage /
      let homeReqs = 0;
      let homeImgReqs = 0;
      const reqCounter = (r) => { homeReqs++; if (r.resourceType() === "image") homeImgReqs++; };
      page.on("request", reqCounter);
      const tHome = performance.now();
      await page.goto(`${baseUrl}/?td_probe=audit`, { waitUntil: "load" });
      const homeLoadMs = Math.round(performance.now() - tHome);
      page.off("request", reqCounter);
      const homeDom = await page.evaluate(() => ({
        domNodes: document.querySelectorAll("*").length,
        featuredDrawerLinks: [...document.querySelectorAll("#drawer li a")].map((a) => new URL(a.href).pathname),
        viewAllHref: document.querySelector("#drawer a.catalog")?.getAttribute("href") || null,
        scrollHeight: document.documentElement.scrollHeight,
      }));

      // 2. /tools directory page
      let toolsReqs = 0;
      let toolsImgReqs = 0;
      const toolsCounter = (r) => { toolsReqs++; if (r.resourceType() === "image") toolsImgReqs++; };
      page.on("request", toolsCounter);
      const tTools = performance.now();
      await page.goto(`${baseUrl}/tools?td_probe=audit`, { waitUntil: "load" });
      const toolsLoadMs = Math.round(performance.now() - tTools);
      page.off("request", toolsCounter);
      const toolsDom = await page.evaluate(() => ({
        domNodes: document.querySelectorAll("*").length,
        cardCount: document.querySelectorAll("#tools a.tool").length,
        scrollHeight: document.documentElement.scrollHeight,
        viewportHeight: window.innerHeight,
        viewportScreens: Number((document.documentElement.scrollHeight / window.innerHeight).toFixed(1)),
        searchInputs: document.querySelectorAll('main input[type="search"]').length,
        categoryFilterButtons: document.querySelectorAll("main button[data-cat], main [data-category-filter], main #toolsCats button, main button[aria-pressed]:not(#soundSwitch)").length,
      }));

      // 3. /voice + #toolSwitch drawer open + search typing
      await page.goto(`${baseUrl}/voice?td_probe=audit`, { waitUntil: "load" });
      await page.waitForSelector("#toolSwitch");
      let drawerImgReqs = 0;
      const drawerCounter = (r) => { if (r.resourceType() === "image") drawerImgReqs++; };
      page.on("request", drawerCounter);
      const tOpen = performance.now();
      await page.click("#toolSwitch");
      await page.waitForSelector("#drawerList li");
      const drawerOpenMs = Math.round(performance.now() - tOpen);
      await page.waitForTimeout(200);
      page.off("request", drawerCounter);

      const drawerBefore = await page.evaluate(() => ({
        listItems: document.querySelectorAll("#drawerList li").length,
        catButtons: document.querySelectorAll("#drawerCats button").length,
        listScrollHeight: document.getElementById("drawerList")?.scrollHeight || 0,
      }));

      const keystrokeLatencies = [];
      const searchBox = page.locator("#drawerSearch");
      await searchBox.focus();
      for (const ch of "blur plate") {
        const dt = await page.evaluate(async (c) => {
          const inp = document.getElementById("drawerSearch");
          const t0 = performance.now();
          inp.value += c;
          inp.dispatchEvent(new Event("input", { bubbles: true }));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return performance.now() - t0;
        }, ch);
        keystrokeLatencies.push(dt);
      }
      const drawerAfter = await page.evaluate(() => ({
        listItemsAfterQuery: document.querySelectorAll("#drawerList li:not([hidden])").length,
        topResultId: document.querySelector("#drawerList button.dr-item")?.dataset?.tool || null,
        top3Ids: [...document.querySelectorAll("#drawerList button.dr-item")].slice(0, 3).map((b) => b.dataset.tool),
      }));

      await context.close();
      return {
        viewport,
        consoleErrors,
        home: { loadMs: homeLoadMs, reqs: homeReqs, imgReqs: homeImgReqs, ...homeDom },
        toolsPage: { loadMs: toolsLoadMs, reqs: toolsReqs, imgReqs: toolsImgReqs, ...toolsDom },
        switcherDrawer: {
          openMs: drawerOpenMs,
          imgReqsOnOpen: drawerImgReqs,
          ...drawerBefore,
          keystrokeP50Ms: pct(keystrokeLatencies, 50),
          keystrokeP95Ms: pct(keystrokeLatencies, 95),
          ...drawerAfter,
        },
      };
    };

    return {
      skipped: false,
      qaPort: boundPort,
      auditParam: "td_probe=audit",
      browser: chromeExe ? "Google Chrome (headless via Playwright)" : "Playwright Chromium (headless)",
      desktop1280: await measureViewport({ width: 1280, height: 800 }),
      mobile390: await measureViewport({ width: 390, height: 844 }),
    };
  } finally {
    if (browser) await browser.close();
    server.close();
  }
}
