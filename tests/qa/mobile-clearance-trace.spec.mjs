import { test, expect, rpc, download } from "./fixture.mjs";

// Simulated iOS 27 Safari floating bottom liquid-glass pill occlusion (~96px).
const SIMULATED_PILL_HEIGHT = 96;

async function makeSyntheticPng(page, w = 64, h = 48) {
  const b64 = await page.evaluate(async ({ w, h }) => {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    const g = c.getContext("2d");
    g.fillStyle = "#f4efe6";
    g.fillRect(0, 0, w, h);
    g.fillStyle = "#1d1209";
    g.beginPath();
    g.arc(w / 2, h / 2, Math.min(w, h) * 0.3, 0, Math.PI * 2);
    g.fill();
    const blob = await new Promise((r) => c.toBlob(r, "image/png"));
    return btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), (b) => String.fromCharCode(b)).join(""));
  }, { w, h });
  return { name: "synthetic-circle.png", mimeType: "image/png", buffer: Buffer.from(b64, "base64") };
}

test.describe("@mobile @site iOS Safari floating bottom capsule clearance", () => {
  for (const [label, viewport] of [
    ["320x568", { width: 320, height: 568 }],
    ["390x844", { width: 390, height: 844 }],
    ["844x390-landscape", { width: 844, height: 390 }],
  ]) {
    test(`standalone tool footers clear simulated floating bottom capsule at ${label}`, async ({ browser, baseURL }) => {
      const ctx = await browser.newContext({ baseURL, viewport, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      const page = await ctx.newPage();
      try {
        for (const path of ["/voice", "/cutout", "/transcribe", "/trace"]) {
          await page.goto(path, { waitUntil: "networkidle" });
          const main = page.getByRole("main");
          await expect(main).toBeVisible();

          // On /voice, the primary Play control stays visible at rest, and at 390x844
          // the footer sits cleanly above the floating bottom pill zone even at scrollTop = 0.
          if (path === "/voice") {
            const playBox = await page.locator("#v-playBtn").boundingBox();
            expect(playBox.y + playBox.height, `${path} Play visible at ${label}`).toBeLessThanOrEqual(viewport.height + 1);
            if (viewport.width === 390 && viewport.height === 844) {
              const atRest = await page.evaluate(() => {
                const footer = document.getElementById("standaloneBar");
                const rect = footer.getBoundingClientRect();
                return { scrollY: window.scrollY, bottom: Math.round(rect.bottom) };
              });
              expect(atRest.scrollY).toBe(0);
              // Leave >= 148px at 390x844 (~94px+ even inside Safari's ~790px inner viewport after status bar).
              expect(viewport.height - atRest.bottom, "/voice footer clears floating pill at rest on 390x844").toBeGreaterThanOrEqual(148);
            }
          }

          // Scroll to the bottom and verify the footer clears the floating pill.
          const metrics = await page.evaluate(() => {
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
            const bodyStyle = getComputedStyle(document.body);
            const htmlStyle = getComputedStyle(document.documentElement);
            const footer = document.getElementById("standaloneBar");
            const rect = footer.getBoundingClientRect();
            const controls = [...footer.querySelectorAll("a, button, summary")].filter((el) => {
              const details = el.closest("details");
              if (details && !details.open && el.tagName !== "SUMMARY") return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && el.checkVisibility?.() !== false;
            });
            const hits = controls.map((el) => {
              const r = el.getBoundingClientRect();
              const x = r.left + r.width / 2;
              const y = r.top + r.height / 2;
              const top = document.elementFromPoint(x, y);
              return {
                text: el.textContent.trim(),
                bottom: Math.round(r.bottom),
                hit: el.contains(top) || top === el,
              };
            });
            return {
              overflow: document.documentElement.scrollWidth - window.innerWidth,
              padBottom: parseFloat(bodyStyle.paddingBottom),
              scrollPadBottom: parseFloat(htmlStyle.scrollPaddingBottom),
              footerBottom: Math.round(rect.bottom),
              clearance: Math.round(window.innerHeight - rect.bottom),
              hits,
            };
          });

          expect(metrics.overflow, `${path} no horizontal overflow at ${label}`).toBeLessThanOrEqual(1);
          expect(metrics.padBottom, `${path} body padding-bottom at ${label}`).toBeGreaterThanOrEqual(116);
          expect(metrics.scrollPadBottom, `${path} html scroll-padding-bottom at ${label}`).toBeGreaterThanOrEqual(116);
          expect(metrics.clearance, `${path} footer clears simulated bottom pill at ${label}`).toBeGreaterThanOrEqual(
            SIMULATED_PILL_HEIGHT,
          );
          expect(metrics.hits.length, `${path} has interactive footer controls`).toBeGreaterThan(0);
          for (const h of metrics.hits) {
            expect(h.hit, `${path} footer control "${h.text}" is hittable at ${label}`).toBe(true);
            expect(viewport.height - h.bottom, `${path} footer control "${h.text}" above pill at ${label}`).toBeGreaterThanOrEqual(
              SIMULATED_PILL_HEIGHT,
            );
          }
        }
      } finally {
        await ctx.close();
      }
    });
  }

  test("homepage, directory, docs, install and legal footers clear simulated floating bottom capsule on mobile", async ({ browser, baseURL }) => {
    for (const viewport of [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 844, height: 390 },
    ]) {
      const ctx = await browser.newContext({ baseURL, viewport, isMobile: true, hasTouch: true, reducedMotion: "reduce" });
      const page = await ctx.newPage();
      try {
        for (const [path, footerSel, contentSel] of [
          ["/", "footer.foot", "footer.foot .foot-base"],
          ["/tools", "footer", "footer a"],
          ["/docs", "footer.foot", "footer.foot .foot-links"],
          ["/install", "footer.foot", "footer.foot p:last-child a"],
          ["/privacy", "footer.foot", "footer.foot .foot-links"],
          ["/terms", "footer.foot", "footer.foot .foot-links"],
          ["/support", "footer.foot", "footer.foot .foot-links"],
        ]) {
          await page.goto(path, { waitUntil: "networkidle" });
          const res = await page.evaluate(
            ({ footerSel, contentSel }) => {
              window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
              const htmlStyle = getComputedStyle(document.documentElement);
              const footer = document.querySelector(footerSel);
              const content = document.querySelector(contentSel);
              const cRect = content.getBoundingClientRect();
              return {
                overflow: document.documentElement.scrollWidth - window.innerWidth,
                scrollPadBottom: parseFloat(htmlStyle.scrollPaddingBottom),
                clearance: Math.round(window.innerHeight - cRect.bottom),
                footerPresent: !!footer,
              };
            },
            { footerSel, contentSel },
          );
          expect(res.footerPresent, `${path} footer present`).toBe(true);
          expect(res.overflow, `${path} no horizontal overflow at ${viewport.width}x${viewport.height}`).toBeLessThanOrEqual(1);
          expect(res.scrollPadBottom, `${path} scroll-padding-bottom at ${viewport.width}x${viewport.height}`).toBeGreaterThanOrEqual(
            viewport.height <= 520 ? 96 : 108,
          );
          expect(res.clearance, `${path} bottom footer content clears pill at ${viewport.width}x${viewport.height}`).toBeGreaterThanOrEqual(
            SIMULATED_PILL_HEIGHT,
          );
          if (path === "/install" && viewport.width <= 390) {
            expect(res.clearance, `/install footer link clears 112px+ at ${viewport.width}x${viewport.height}`).toBeGreaterThanOrEqual(112);
          }
          if (path === "/") {
            const overlap = await page.evaluate(() => {
              const a = document.querySelector('footer.foot a[href^="mailto:"]').getBoundingClientRect();
              const b = document.querySelector("footer.foot .totop").getBoundingClientRect();
              return !(a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top);
            });
            expect(overlap, `homepage footer Contact and Back to top do not overlap at ${viewport.width}`).toBe(false);
          }
        }
      } finally {
        await ctx.close();
      }
    }
  });

  test("desktop standalone and embedded chat panels preserve compact bottom spacing", async ({ browser, request, baseURL }) => {
    // 1. Desktop standalone stays compact (32px bottom padding, no mobile inflation).
    const desktopCtx = await browser.newContext({
      baseURL,
      viewport: { width: 1280, height: 800 },
      isMobile: false,
      hasTouch: false,
      reducedMotion: "reduce",
    });
    const desktopPage = await desktopCtx.newPage();
    try {
      await desktopPage.goto("/voice", { waitUntil: "networkidle" });
      const desktopPad = await desktopPage.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom));
      expect(desktopPad, "desktop /voice keeps compact 32px bottom padding").toBe(32);

      await desktopPage.goto("/cutout", { waitUntil: "networkidle" });
      const cutoutPad = await desktopPage.evaluate(() => parseFloat(getComputedStyle(document.body).paddingBottom));
      expect(cutoutPad, "desktop /cutout keeps compact 32px bottom padding").toBe(32);

      await desktopPage.goto("/install", { waitUntil: "networkidle" });
      const installPad = await desktopPage.evaluate(() => parseFloat(getComputedStyle(document.querySelector("footer.foot")).paddingBottom));
      expect(installPad, "desktop /install keeps compact 48px footer bottom padding").toBe(48);
    } finally {
      await desktopCtx.close();
    }

    // 2. Embedded chat panel keeps compact height and 0px body bottom padding when safeAreaInsets.bottom = 0.
    const { resources } = await rpc(request, "resources/list");
    const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
    const embCtx = await browser.newContext({
      baseURL,
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      reducedMotion: "reduce",
    });
    const embPage = await embCtx.newPage();
    try {
      await embPage.goto("/health");
      await embPage.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
        <style>body{margin:0}iframe{display:block;width:100%;height:700px;border:0}</style><iframe></iframe>`);
      await embPage.evaluate((html) => {
        const frame = document.querySelector("iframe");
        window.addEventListener("message", (event) => {
          if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
          const { method, params, id } = event.data;
          if (method === "ui/notifications/initialized") window.initialized = true;
          if (id == null) return;
          const result =
            method === "ui/initialize"
              ? {
                  protocolVersion: params.protocolVersion,
                  hostInfo: { name: "ChatGPT", version: "1" },
                  hostCapabilities: {},
                  hostContext: { platform: "mobile", displayMode: "inline", theme: "light", safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 } },
                }
              : {};
          event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
        });
        frame.srcdoc = html;
      }, contents[0].text);
      await embPage.waitForFunction(() => window.initialized === true, null, { timeout: 10_000 });
      const frame = embPage.frameLocator("iframe");
      const embeddedMetrics = await frame.locator("body").evaluate((body) => ({
        isStandalone: body.classList.contains("standalone"),
        padBottom: parseFloat(getComputedStyle(body).paddingBottom),
        footerHidden: document.getElementById("standaloneBar")?.hidden ?? true,
        appHeight: Math.round(document.getElementById("app").getBoundingClientRect().height),
      }));
      expect(embeddedMetrics.isStandalone).toBe(false);
      expect(embeddedMetrics.padBottom, "embedded panel keeps 0px bottom padding").toBe(0);
      expect(embeddedMetrics.footerHidden).toBe(true);
      expect(embeddedMetrics.appHeight, "embedded card height stays compact").toBeLessThan(640);
    } finally {
      await embCtx.close();
    }
  });
});

test.describe("@trace @error trace TypeError edge cases in browser", () => {
  test("trace handles null 2D canvas context gracefully without uncaught TypeError", async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e));
    await page.addInitScript(() => {
      const orig = HTMLCanvasElement.prototype.getContext;
      let calls = 0;
      HTMLCanvasElement.prototype.getContext = function (type, opts) {
        if (type === "2d" && this.classList.contains("photo-preview")) {
          calls++;
          if (calls >= 1) return null;
        }
        return orig.call(this, type, opts);
      };
    });
    await page.goto("/trace", { waitUntil: "networkidle" });
    const panel = page.locator('main[data-panel="trace"]');
    await expect(panel).toBeVisible();
    const img = await makeSyntheticPng(page);
    await panel.locator('input[type="file"]').setInputFiles(img);
    await expect(panel.locator(".readout")).toContainText(/Could not allocate image memory/i, { timeout: 10_000 });
    expect(pageErrors).toEqual([]);
  });

  test("trace handles malformed worker output and offline PDF export while keeping PNG export working", async ({ page }) => {
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e));
    await page.addInitScript(() => {
      window.__traceWorkerMode = "bad";
      const OrigWorker = window.Worker;
      window.Worker = class extends OrigWorker {
        constructor(url, opts) {
          super(url, opts);
          const self = this;
          this.postMessage = (msg) => {
            if (msg?.type === "trace" && !msg?.prepare) {
              const mode = window.__traceWorkerMode;
              queueMicrotask(() => {
                if (mode === "bad") {
                  self.onmessage?.({ data: { result: null } });
                } else {
                  const n = msg.input.width * msg.input.height;
                  const out = new Float32Array(n);
                  for (let i = 0; i < n; i++) out[i] = i % 7 === 0 ? 0.9 : 0.1;
                  self.onmessage?.({ data: { result: out } });
                }
              });
            }
          };
        }
      };
    });
    await page.route("**/pdf-lib*", (route) => route.abort("failed"));

    await page.goto("/trace", { waitUntil: "networkidle" });
    const panel = page.locator('main[data-panel="trace"]');
    const img = await makeSyntheticPng(page);

    // 1. Malformed worker output produces clean user error (no TypeError).
    await panel.locator('input[type="file"]').setInputFiles(img);
    await expect(panel.locator(".readout")).toContainText(/Could not generate an outline/i, { timeout: 10_000 });

    // 2. Retry with valid worker output succeeds; sliders work; blocked PDF shows clean error; PNG still exports.
    await page.evaluate(() => (window.__traceWorkerMode = "ok"));
    await panel.getByRole("button", { name: "Retry", exact: true }).click();
    const savePng = panel.getByRole("button", { name: "Save PNG", exact: true });
    await expect(savePng).toBeVisible({ timeout: 10_000 });

    const [detail, ink] = await panel.getByRole("slider").all();
    await detail.fill("80");
    await detail.dispatchEvent("input");
    await ink.fill("60");
    await ink.dispatchEvent("input");

    await panel.getByRole("button", { name: "Save PDF", exact: true }).click();
    await expect(panel.locator(".readout")).toContainText(/Could not load PDF export/i, { timeout: 10_000 });

    // Result survives failed PDF export and PNG still downloads validly.
    const pngBytes = await download(page, savePng, /outline\.png$/);
    expect(pngBytes.subarray(0, 8).toString("hex")).toBe("89504e470d0a1a0a");

    // Start over cleans up cleanly.
    await panel.getByRole("button", { name: "Start over", exact: true }).click();
    await expect(panel.locator(".pick")).toBeVisible();
    expect(pageErrors).toEqual([]);
  });
});
