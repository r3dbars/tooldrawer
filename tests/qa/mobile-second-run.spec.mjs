// Emulated narrow web viewports (320x568, 390x844) and simulated mobile MCP
// chat cards (320x568, 390x700 with host safe-area insets) in Chrome with touch
// enabled. Covers dynamic catalog layout, tap targets, error/cancel recovery,
// and real second inputs replacing a sample with reopened PNG verification.
//
// Scope boundary: this spec exercises emulated Chrome viewports and a simulated
// local MCP host iframe against the loopback Worker only. It is not physical
// phone QA and not signed-in chat host acceptance.
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { TOOL_REGISTRY } from "../../src/tools/registry.js";
import { websiteApps } from "../../src/website.js";
import { routeModels } from "../../scripts/bench/mcp-perf-serve.mjs";
import { test, expect, rpc, localMedia, holdable, download } from "./fixture.mjs";
import { qaRunHeaders } from "../../scripts/loop/qa-run.mjs";
import { intercepted } from "./capture-metrics.mjs";

const DAISY_PATH = fileURLToPath(new URL("../../public/examples/daisy.png", import.meta.url));
const MACAW_PATH = fileURLToPath(new URL("../../public/examples/macaw.webp", import.meta.url));

// Cached model redirects and localMedia fulfill requests before Chrome resolves
// names. A cache miss must never reach a public server.
test.use({
  extraHTTPHeaders: qaRunHeaders(),
  isMobile: true,
  launchOptions: {
    executablePath: process.env.QA_CHROME_PATH || undefined,
    args: ["--disable-webgpu", "--mute-audio", "--use-fake-device-for-media-stream", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1"],
  },
});
test.beforeEach(async ({ baseURL, modelOrigin, context }) => {
  expect(new URL(baseURL).hostname).toBe("127.0.0.1");
  expect(modelOrigin, "Run with QA_MODEL_CACHE=1 and cached models").toBeTruthy();

  // Exercise the real CPU pipeline offline with the site's bundled Transformers.js
  // and ONNX Runtime. This covers interactions and exports, not CDN version parity.
  const headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" };
  const cdn = "https://cdn.jsdelivr.net/npm/@huggingface/";
  await context.route(cdn + "transformers@4.3.2*", route => route.fulfill({
    headers, contentType: "text/javascript",
    body: `
      import { env } from "./transformers.min.js";
      export * from "./transformers.min.js";
      env.backends.onnx.wasm.wasmPaths = {
        mjs: new URL("./ort-wasm-simd-threaded.mjs", import.meta.url).href,
        wasm: new URL("./ort-wasm-simd-threaded.wasm", import.meta.url).href,
      };`,
  }));
  for (const file of ["transformers.min.js", "ort.wasm.min.mjs", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"]) {
    await context.route(cdn + file, route => route.fulfill({
      headers, path: "public/edit-video-runtime/" + file,
      contentType: file.endsWith(".wasm") ? "application/wasm" : "text/javascript",
    }));
  }
});

const WEB_NARROW_VIEWPORTS = [
  { label: "320x568", width: 320, height: 568 },
  { label: "390x844", width: 390, height: 844 },
];

const CARD_SAFE_INSETS = { top: 47, right: 0, bottom: 34, left: 0 };
const CLEAR_INSETS = { top: 0, right: 0, bottom: 0, left: 0 };

// Primary touch targets follow the 44x44 CSS px touch-target standard
// (with 0.5 px subpixel rounding tolerance, matching design/iphone.spec.mjs).
const MIN_PRIMARY_TARGET = 43.5;

function primaryActionSelector(id) {
  if (id === "voice") return ".transport button, #v-speed, #v-examples, .voices summary";
  if (id === "transcribe") return "#tx-pickBtn, #tx-recBtn, #tx-sampleBtn";
  return ".studio .intake button.pick, .studio .intake button.example";
}

async function openWebTool(page, tool) {
  await page.goto(tool.path, { waitUntil: "domcontentloaded" });
  const main = page.getByRole("main");
  await expect(main).toHaveAttribute("data-panel", tool.id);
  await expect(main.locator(":scope > *").first()).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  return main;
}

async function measureLayoutAndTargets(root, selector, { maxWidth, minTarget = MIN_PRIMARY_TARGET, insets = CLEAR_INSETS }) {
  return root.evaluate((node, opts) => {
    const issues = [];
    const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
    const mainOverflow = node.scrollWidth - node.clientWidth;
    if (docOverflow > 1) issues.push(`document horizontal overflow ${docOverflow}px`);
    if (mainOverflow > 1) issues.push(`panel horizontal overflow ${mainOverflow}px`);

    const panelRect = node.getBoundingClientRect();
    const targets = [...node.querySelectorAll(opts.selector)].filter((el) => {
      if (el.hidden || el.closest("[hidden]")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.checkVisibility?.({ visibilityProperty: true }) !== false;
    });
    if (!targets.length) issues.push("no visible controls matched " + opts.selector);

    const peers = [...document.querySelectorAll("button, a[href], input, select, textarea, summary")].filter((el) => {
      if (el.hidden || el.closest("[hidden]")) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && el.checkVisibility?.({ visibilityProperty: true }) !== false;
    });

    const measured = [];
    for (const el of targets) {
      el.scrollIntoView({ block: "center", inline: "nearest" });
      const r = el.getBoundingClientRect();
      const label = (el.getAttribute("aria-label") || el.textContent || el.id || el.className || el.tagName).trim().slice(0, 48);
      if (r.width < opts.minTarget || r.height < opts.minTarget) {
        issues.push(`${label} below tap target minimum (${r.width.toFixed(1)}x${r.height.toFixed(1)} < ${opts.minTarget})`);
      }
      if (r.left < -1 || r.right > opts.maxWidth + 1) {
        issues.push(`${label} outside viewport width [${r.left.toFixed(1)}, ${r.right.toFixed(1)}] > ${opts.maxWidth}`);
      }
      if (r.left < panelRect.left - 1 || r.right > panelRect.right + 1) {
        issues.push(`${label} outside panel bounds [${r.left.toFixed(1)}, ${r.right.toFixed(1)}]`);
      }
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const inSafe = cx >= opts.insets.left && cx < window.innerWidth - opts.insets.right &&
        cy >= opts.insets.top && cy < window.innerHeight - opts.insets.bottom;
      if (!inSafe) {
        issues.push(`${label} center (${cx.toFixed(1)}, ${cy.toFixed(1)}) outside safe inset bounds`);
      }
      const top = document.elementFromPoint(cx, cy);
      if (!top || !(el === top || el.contains(top))) {
        issues.push(`${label} obstructed at center (${cx.toFixed(1)}, ${cy.toFixed(1)})`);
      }
      for (const peer of peers) {
        if (peer === el || el.contains(peer) || peer.contains(el)) continue;
        const p = peer.getBoundingClientRect();
        const overlapX = Math.min(r.right, p.right) - Math.max(r.left, p.left);
        const overlapY = Math.min(r.bottom, p.bottom) - Math.max(r.top, p.top);
        if (overlapX > 1 && overlapY > 1) {
          const peerLabel = (peer.getAttribute("aria-label") || peer.textContent || peer.id || peer.tagName).trim().slice(0, 32);
          issues.push(`${label} overlaps ${peerLabel}`);
        }
      }
      measured.push({ label, width: Math.round(r.width * 10) / 10, height: Math.round(r.height * 10) / 10 });
    }
    return { docOverflow, mainOverflow, issues, measured };
  }, { selector, maxWidth, minTarget, insets });
}

async function verifyTapActionable(scope, selector) {
  const controls = scope.locator(selector);
  const count = await controls.count();
  expect(count, `visible controls for ${selector}`).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const item = controls.nth(i);
    if (!(await item.isVisible())) continue;
    await item.tap({ trial: true });
  }
}

function parsePngHeader(bytes) {
  expect(bytes.subarray(0, 8).toString("hex"), "PNG file signature").toBe("89504e470d0a1a0a");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

async function inspectPngPixels(page, bytes) {
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const { width, height } = bitmap;
    const g = new OffscreenCanvas(width, height).getContext("2d");
    g.drawImage(bitmap, 0, 0);
    bitmap.close();
    const data = g.getImageData(0, 0, width, height).data;
    const pixelAt = (x, y) => {
      const i = (Math.round(y) * width + Math.round(x)) * 4;
      return [data[i], data[i + 1], data[i + 2], data[i + 3]];
    };
    let clear = 0, solid = 0, outside = 0, faint = 0, full = 0, near = 0, soft = 0, pale = 0;
    for (let i = 3; i < data.length; i += 4) {
      const a = data[i];
      if (a === 0) clear++;
      else if (a >= 250) solid++;
      if (a > 0 && a < 5) faint++;
      if (a > 250 && a < 255) near++;
      if (a === 255) full++;
      if (a >= 30 && a <= 200) soft++;
      if (a > 200 && a <= 250) pale++;
      const x = (i >> 2) % width;
      if (Math.abs(x - width / 2) > height / 2 && a > 32) outside++;
    }
    return {
      width,
      height,
      total: width * height,
      clear,
      solid,
      outside,
      faint,
      full,
      near,
      soft,
      pale,
      blue: pixelAt(200, 24),
      edge: pixelAt(17, 65),
      topLeft: pixelAt(4, 4),
      bottomRight: pixelAt(width - 5, height - 5),
      center: pixelAt(width / 2, height / 2),
    };
  }, bytes.toString("base64"));
}

async function assertMacawCutoutQuality(page, png) {
  const macawHeader = parsePngHeader(png);
  expect(macawHeader).toEqual({ width: 224, height: 224 });
  const macawStats = await inspectPngPixels(page, png);
  expect(macawStats.topLeft[3], "macaw mint corner becomes transparent").toBe(0);
  expect(macawStats.center[3], "macaw subject center stays opaque").toBe(255);
  expect(macawStats.clear, "macaw transparent background").toBeGreaterThan(macawStats.total * 0.1);
  expect(macawStats.solid, "macaw opaque subject").toBeGreaterThan(macawStats.total * 0.5);
  expect(macawStats.faint, "macaw faint background artifacts").toBe(0);
  expect(macawStats.near, "macaw near-opaque artifacts").toBe(0);
  expect(macawStats.blue[3], "blue plumage stays opaque").toBe(255);
  expect(macawStats.edge[3], "feather against mint retains partial alpha").toBeGreaterThan(0);
  expect(macawStats.edge[3]).toBeLessThan(255);
}

function assertDaisyCutoutQuality(header, stats) {
  expect(header).toEqual({ width: 680, height: 440 });
  expect(stats).toMatchObject(header);
  expect(stats.clear, "transparent background pixels").toBeGreaterThan(stats.total * 0.55);
  expect(stats.solid, "opaque daisy subject pixels").toBeGreaterThan(stats.total * 0.15);
  expect(stats.outside, "stray alpha outside central daisy").toBeLessThan(stats.total * 0.001);
  expect(stats.faint, "faint background alpha artifacts (1..4)").toBe(0);
  expect(stats.near, "nearly opaque alpha artifacts (251..254)").toBe(0);
  expect(stats.full, "fully opaque daisy pixels").toBeGreaterThan(stats.total * 0.15);
  // A drawing on one flat color: smooth edges, and petals you cannot see through.
  expect(stats.soft, "smooth edge alpha pixels (30..200)").toBeGreaterThan(stats.total * 0.0005);
  expect(stats.pale, "faded petal pixels (201..250)").toBeLessThan(stats.total * 0.0005);
}

// Local-only telemetry sink for simulated cards so no audit traffic leaves loopback.
async function sinkLocalTelemetry(page) {
  await page.route(/\/api\/(panel-)?events$/, async (route) => {
    const req = route.request();
    if (req.method() === "POST") intercepted.add(req);
    return route.fulfill({ status: 202, headers: { "access-control-allow-origin": "*" }, body: "{}" });
  });
}

async function openMobileCard(page, request, { safeAreaInsets = CLEAR_INSETS, allowInference = false } = {}) {
  const headers = { "User-Agent": "ChatGPT-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  await page.goto("/health");
  await page.route("**/*", (route) => {
    const hit = localMedia(route, { examples: true });
    if (hit) return hit;
    return allowInference ? route.fallback() : route.abort();
  });
  await sinkLocalTelemetry(page);
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100dvh;border:0}</style><iframe></iframe>`);
  await page.evaluate(({ html, safeAreaInsets }) => {
    const frame = document.querySelector("iframe");
    window.cardState = { methods: [], saves: [], initialized: false };
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.cardState.methods.push(method);
      if (method === "ui/notifications/initialized") window.cardState.initialized = true;
      if (method === "ui/download-file") window.cardState.saves.push(params.contents[0].resource);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion,
        hostInfo: { name: "ChatGPT", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} },
        hostContext: { platform: "mobile", displayMode: "inline", theme: "light", safeAreaInsets },
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, safeAreaInsets });
  await page.waitForFunction(() => window.cardState.initialized === true, null, { timeout: 10_000 });
  const app = page.frameLocator("iframe");

  let lastTool = "";
  async function deliverTool(name, args = {}) {
    const result = await rpc(request, "tools/call", { name, arguments: args }, headers);
    await page.evaluate((params) => {
      document.querySelector("iframe").contentWindow.postMessage({
        jsonrpc: "2.0",
        method: "ui/notifications/tool-result",
        params,
      }, "*");
    }, result);
    return result;
  }

  async function openTool(id) {
    if (lastTool === id) await deliverTool("open_tool", { tool_id: "home" });
    await deliverTool("open_tool", { tool_id: id });
    lastTool = id;
    const main = app.locator(`main[data-panel="${id}"]`);
    await expect(main).toBeVisible({ timeout: 15_000 });
    return main;
  }

  async function saveViaHost(button, suffix) {
    const before = await page.evaluate(() => window.cardState.saves.length);
    await button.tap();
    await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).tap();
    await expect.poll(() => page.evaluate(() => window.cardState.saves.length), { timeout: 60_000 }).toBe(before + 1);
    const file = await page.evaluate((idx) => window.cardState.saves[idx], before);
    expect(file.uri.toLowerCase()).toMatch(suffix);
    const bytes = file.blob ? Buffer.from(file.blob, "base64") : Buffer.from(file.text);
    expect(bytes.length).toBeGreaterThan(0);
    await test.info().attach("card-" + file.uri.split("/").pop(), { body: bytes });
    return { file, bytes };
  }

  return { app, deliverTool, openTool, saveViaHost };
}

test.describe("@mobile emulated narrow web and simulated mobile card second-run proof", () => {
  test("@site narrow web viewports verify dynamic catalog layout, tap targets, and tool switcher", async ({ browser, baseURL, modelOrigin }) => {
    test.setTimeout(180_000);
    const catalog = TOOL_REGISTRY;
    expect(catalog.length).toBeGreaterThan(0);
    expect(catalog.map((t) => t.id).sort()).toEqual(Object.keys(websiteApps).sort());

    for (const vp of WEB_NARROW_VIEWPORTS) {
      const ctx = await browser.newContext({
        baseURL,
        extraHTTPHeaders: qaRunHeaders(),
        viewport: { width: vp.width, height: vp.height },
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
      });
      if (modelOrigin) await routeModels(ctx, modelOrigin);
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      try {
        for (const tool of catalog) {
          const main = await openWebTool(page, tool);
          const headerCheck = await measureLayoutAndTargets(page.locator("#app"), "#toolSwitch, #soundBtn", {
            maxWidth: vp.width,
            minTarget: MIN_PRIMARY_TARGET,
          });
          expect(headerCheck.issues, `${tool.id} header at ${vp.label}`).toEqual([]);

          const selector = primaryActionSelector(tool.id);
          const panelCheck = await measureLayoutAndTargets(main, selector, {
            maxWidth: vp.width,
            minTarget: MIN_PRIMARY_TARGET,
          });
          expect(panelCheck.issues, `${tool.id} intake at ${vp.label}`).toEqual([]);
          await verifyTapActionable(main, selector);
        }

        // At 320px, verify the tool switcher lists every catalog tool without overflow and switches cleanly.
        if (vp.width === 320) {
          await openWebTool(page, catalog[0]);
          await page.locator("#toolSwitch").tap();
          const dialog = page.getByRole("dialog", { name: "Tool drawer" });
          await expect(dialog).toBeVisible();
          // The dialog can open before the catalog chunk finishes loading.
          const buttons = dialog.locator("button[data-tool]");
          await expect(buttons).toHaveCount(catalog.length);
          const drawerIds = await buttons.evaluateAll((nodes) => nodes.map((n) => n.dataset.tool));
          expect(drawerIds.sort()).toEqual(catalog.map((t) => t.id).sort());
          const drawerOverflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          expect(drawerOverflow, "tool drawer overflow at 320px").toBeLessThanOrEqual(1);
          const targetTool = catalog.find((t) => t.id === "cutout") || catalog[1];
          const item = dialog.locator(`button[data-tool="${targetTool.id}"]`);
          await item.tap();
          await expect(page.getByRole("main")).toHaveAttribute("data-panel", targetTool.id);
        }
        expect(errors, `pageerror at ${vp.label}`).toEqual([]);
      } finally {
        await ctx.close();
      }
    }
  });

  test("@mcp @embedded simulated mobile card verifies dynamic catalog layout, safe insets, and tap targets", async ({ browser, baseURL, request }) => {
    test.setTimeout(180_000);
    const catalog = TOOL_REGISTRY;
    const { tools: mcpTools } = await rpc(request, "tools/list", {}, { "User-Agent": "ChatGPT-local-QA" });
    const mcpNames = new Set(mcpTools.map((t) => t.name));
    expect(mcpNames.has("open_tool"), "MCP exposes open_tool").toBe(true);
    for (const tool of catalog) {
      expect(mcpNames.has(tool.mcpToolName), `MCP tools/list exposes ${tool.mcpToolName}`).toBe(true);
    }

    for (const [label, viewport, safeAreaInsets] of [
      ["320x568-inline", { width: 320, height: 568 }, CLEAR_INSETS],
      ["390x700-safe-insets", { width: 390, height: 700 }, CARD_SAFE_INSETS],
    ]) {
      const ctx = await browser.newContext({
        baseURL,
        extraHTTPHeaders: qaRunHeaders(),
        viewport,
        isMobile: true,
        hasTouch: true,
        reducedMotion: "reduce",
      });
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", (err) => errors.push(err.message));
      try {
        const card = await openMobileCard(page, request, { safeAreaInsets, allowInference: false });
        // Check embedded home library first.
        const home = await card.openTool("home");
        const homeCheck = await home.evaluate((node, insets) => {
          const body = document.body;
          const style = getComputedStyle(body);
          return {
            standalone: body.classList.contains("standalone"),
            overflow: document.documentElement.scrollWidth - window.innerWidth,
            panelOverflow: node.scrollWidth - node.clientWidth,
            padTop: parseFloat(style.paddingTop),
            padBottom: parseFloat(style.paddingBottom),
            expectedTop: insets.top,
            expectedBottom: insets.bottom,
          };
        }, safeAreaInsets);
        expect(homeCheck.standalone, `${label} home is not standalone`).toBe(false);
        expect(homeCheck.overflow, `${label} home overflow`).toBeLessThanOrEqual(1);
        expect(homeCheck.panelOverflow, `${label} home panel overflow`).toBeLessThanOrEqual(1);
        expect(homeCheck.padTop).toBe(safeAreaInsets.top);
        expect(homeCheck.padBottom).toBe(safeAreaInsets.bottom);

        for (const tool of catalog) {
          const main = await card.openTool(tool.id);
          const selector = primaryActionSelector(tool.id);
          const panelCheck = await measureLayoutAndTargets(main, selector, {
            maxWidth: viewport.width,
            minTarget: MIN_PRIMARY_TARGET,
            insets: safeAreaInsets,
          });
          expect(panelCheck.issues, `card ${tool.id} at ${label}`).toEqual([]);
          await verifyTapActionable(main, selector);
        }
        expect(errors, `card pageerror at ${label}`).toEqual([]);
      } finally {
        await ctx.close();
      }
    }
  });

  test("@site @cutout @error @retry narrow web 320px recovery: empty file, corrupt image, failed sample fetch, and cancelled real photo retry", async ({ page }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 320, height: 568 });
    await holdable(page);
    await page.goto("/cutout", { waitUntil: "domcontentloaded" });
    const main = page.locator('main[data-panel="cutout"]');
    await expect(main).toBeVisible();
    const studio = main.locator(".studio");
    const input = studio.locator('input[type="file"]');
    const status = studio.getByRole("status");
    const btn = (name) => studio.getByRole("button", { name, exact: true });

    // 1. Empty file is rejected plainly with intake intact.
    await input.setInputFiles({ name: "empty.png", mimeType: "image/png", buffer: Buffer.alloc(0) });
    await expect(status).toContainText("This file is empty. Choose another copy.");
    await expect(studio.locator(".pick")).toBeVisible();
    const emptyLayout = await measureLayoutAndTargets(main, ".studio .intake button.pick, .studio .intake button.example", {
      maxWidth: 320,
      minTarget: MIN_PRIMARY_TARGET,
    });
    expect(emptyLayout.issues, "after empty file at 320px").toEqual([]);

    // 2. Corrupt image shows a plain message, hides Save, and offers another file.
    await input.setInputFiles({ name: "broken.png", mimeType: "image/png", buffer: Buffer.from("not a valid png") });
    await expect(status).toContainText("Could not open ");
    await expect(btn("Save transparent PNG")).toBeHidden();
    await expect(btn("Choose another")).toBeHidden();
    await expect(studio.locator(".pick")).toBeEnabled();
    const corruptText = await studio.innerText();
    expect(corruptText).not.toMatch(/https?:\/\/|\.m?js\b|stack/i);
    const corruptLayout = await measureLayoutAndTargets(main, ".studio button", {
      maxWidth: 320,
      minTarget: MIN_PRIMARY_TARGET,
    });
    expect(corruptLayout.issues, "corrupt recovery controls at 320px").toEqual([]);

    // 3. Failed sample fetch surfaces Retry and recovers cleanly when unblocked.
    let sampleAttempts = 0;
    const sampleRoute = (route) => (++sampleAttempts === 1 ? route.abort("connectionreset") : route.continue());
    await page.route("**/art/drawer.webp", sampleRoute);
    await btn("Try a sample").tap();
    await expect(btn(/ again$/)).toBeVisible({ timeout: 15_000 });
    expect(sampleAttempts).toBe(1);
    await expect(status).toHaveText(/the sample couldn’t download/i);
    await expect(btn("Save transparent PNG")).toBeHidden();
    // Nothing to start over yet. Its space stays, so Retry does not move.
    await expect(btn("Start over")).toBeHidden();
    const fetchFailLayout = await measureLayoutAndTargets(main, ".studio button", {
      maxWidth: 320,
      minTarget: MIN_PRIMARY_TARGET,
    });
    expect(fetchFailLayout.issues, "failed sample fetch controls at 320px").toEqual([]);

    await btn(/ again$/).tap();
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });
    expect(sampleAttempts).toBe(2);
    await expect(studio.locator(".filename")).toHaveText("Drawer.png");
    await page.unroute("**/art/drawer.webp", sampleRoute);

    // 4. Cancel while opening a real saved photo, then Retry the same photo and verify reopened PNG.
    await btn("Start over").tap();
    await expect(studio.locator(".pick")).toBeVisible();
    const chooser = page.waitForEvent("filechooser");
    await studio.locator(".pick").tap();
    await page.evaluate(() => { window.__decodeDelay = 2500; });
    await (await chooser).setFiles(DAISY_PATH);
    await btn("Cancel").tap({ timeout: 5000 });
    await expect(studio.locator(".readout")).toContainText("Stopped");
    await expect(btn(/ again$/)).toBeVisible();
    const cancelLayout = await measureLayoutAndTargets(main, ".studio button", {
      maxWidth: 320,
      minTarget: MIN_PRIMARY_TARGET,
    });
    expect(cancelLayout.issues, "cancel recovery controls at 320px").toEqual([]);

    await btn(/ again$/).tap();
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });
    await expect(studio.locator(".filename")).toHaveText("daisy.png");
    const saved = await download(page, btn("Save transparent PNG"), /^daisy-cutout\.png$/);
    const header = parsePngHeader(saved);
    const stats = await inspectPngPixels(page, saved);
    assertDaisyCutoutQuality(header, stats);
  });

  test("@site @cutout narrow web 320px real second inputs replace a sample and reopen verified PNG results", async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 320, height: 568 });
    await holdable(page);
    await page.goto("/cutout", { waitUntil: "domcontentloaded" });
    const main = page.locator('main[data-panel="cutout"]');
    await expect(main).toBeVisible();
    const studio = main.locator(".studio");
    const btn = (name) => studio.getByRole("button", { name, exact: true });

    // 1. Run built-in sample first (Drawer.png, 1280x854).
    await btn("Try a sample").tap();
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });
    await expect(studio.locator(".filename")).toHaveText("Drawer.png");
    const sampleLayout = await measureLayoutAndTargets(main, '.studio button, .studio input[type="range"]', {
      maxWidth: 320,
      minTarget: MIN_PRIMARY_TARGET,
    });
    expect(sampleLayout.issues, "sample result layout and tap targets at 320px").toEqual([]);
    const sampleBytes = await download(page, btn("Save transparent PNG"), /^drawer-cutout\.png$/);
    const sampleHeader = parsePngHeader(sampleBytes);
    expect(sampleHeader).toEqual({ width: 1280, height: 854 });

    // 2. Replace sample via Start over + real saved fixture daisy.png (680x440).
    await btn("Start over").tap();
    await expect(studio.locator(".pick")).toBeVisible();
    await expect(studio.locator(".filename")).toHaveText("");
    await expect(studio.locator(".output")).toBeEmpty();
    const chooser = page.waitForEvent("filechooser");
    await studio.locator(".pick").tap();
    await (await chooser).setFiles(DAISY_PATH);
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });
    await expect(studio.locator(".filename")).toHaveText("daisy.png");

    const secondLayout = await measureLayoutAndTargets(main, '.studio button, .studio input[type="range"]', {
      maxWidth: 320,
      minTarget: MIN_PRIMARY_TARGET,
    });
    expect(secondLayout.issues, "second-input result layout and tap targets at 320px").toEqual([]);

    // Reopen transparent PNG and verify real pixels replaced the sample.
    const daisyPng = await download(page, btn("Save transparent PNG"), /^daisy-cutout\.png$/);
    const daisyHeader = parsePngHeader(daisyPng);
    expect(daisyHeader).not.toEqual(sampleHeader);
    const daisyStats = await inspectPngPixels(page, daisyPng);
    assertDaisyCutoutQuality(daisyHeader, daisyStats);

    // Switch preview background to White, save flattened copy, and reopen it.
    await btn("White").tap();
    await expect(btn("White")).toHaveAttribute("aria-pressed", "true");
    const whitePng = await download(page, btn("Save with white background"), /^daisy-cutout-white\.png$/);
    const whiteHeader = parsePngHeader(whitePng);
    expect(whiteHeader).toEqual({ width: 680, height: 440 });
    const whiteStats = await inspectPngPixels(page, whitePng);
    expect(whiteStats.topLeft, "white background top-left corner").toEqual([255, 255, 255, 255]);
    expect(whiteStats.bottomRight, "white background bottom-right corner").toEqual([255, 255, 255, 255]);
    expect(whiteStats.center[3], "opaque subject in center").toBe(255);
    await btn("Transparent").tap();

    // 3. Direct second replacement without Start over: drop real saved fixture macaw.webp (224x224 WebP).
    const macawBase64 = (await readFile(MACAW_PATH)).toString("base64");
    await studio.evaluate(async (node, b64) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([arr], "macaw.webp", { type: "image/webp" }));
      node.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, macawBase64);
    await expect(studio.locator(".filename")).toHaveText("macaw.webp", { timeout: 30_000 });
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });

    const thirdLayout = await measureLayoutAndTargets(main, '.studio button, .studio input[type="range"]', {
      maxWidth: 320,
      minTarget: MIN_PRIMARY_TARGET,
    });
    expect(thirdLayout.issues, "direct replacement result layout and tap targets at 320px").toEqual([]);

    const macawPng = await download(page, btn("Save transparent PNG"), /^macaw-cutout\.png$/);
    await assertMacawCutoutQuality(page, macawPng);

    // 4. Mid-flight replacement: start sample under decode delay, immediately drop daisy.png,
    // and verify the newer input wins and the cancelled sample never overwrites it.
    await btn("Start over").tap();
    await expect(studio.locator(".pick")).toBeVisible();
    await page.evaluate(() => { window.__decodeDelay = 2500; });
    await btn("Try a sample").tap();
    await expect(btn("Cancel")).toBeVisible({ timeout: 5000 });
    await page.waitForFunction(() => window.__decodeDelay === 0);
    const daisyBase64 = (await readFile(DAISY_PATH)).toString("base64");
    await studio.evaluate(async (node, b64) => {
      const bin = atob(b64);
      const arr = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
      const dt = new DataTransfer();
      dt.items.add(new File([arr], "daisy.png", { type: "image/png" }));
      node.dispatchEvent(new DragEvent("drop", { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, daisyBase64);
    await expect(studio.locator(".filename")).toHaveText("daisy.png", { timeout: 30_000 });
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });
    const winningPng = await download(page, btn("Save transparent PNG"), /^daisy-cutout\.png$/);
    assertDaisyCutoutQuality(parsePngHeader(winningPng), await inspectPngPixels(page, winningPng));
    expect(winningPng.equals(daisyPng), "replacement matches the clean daisy export").toBe(true);
  });

  test("@mcp @embedded @cutout @error @retry simulated mobile card recovery and real second input replacing sample with reopened PNG", async ({ page, request }) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 390, height: 700 });
    const card = await openMobileCard(page, request, { safeAreaInsets: CARD_SAFE_INSETS, allowInference: true });
    await card.deliverTool("cutout", {});
    const main = card.app.locator('main[data-panel="cutout"]');
    await expect(main).toBeVisible({ timeout: 15_000 });
    const studio = main.locator(".studio");
    const btn = (name) => studio.getByRole("button", { name, exact: true });

    // 1. Run built-in sample in the simulated mobile card.
    await btn("Try a sample").tap();
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });
    await expect(studio.locator(".filename")).toHaveText("Drawer.png");
    const sampleCardLayout = await measureLayoutAndTargets(main, '.studio button, .studio input[type="range"]', {
      maxWidth: 390,
      minTarget: MIN_PRIMARY_TARGET,
      insets: CARD_SAFE_INSETS,
    });
    expect(sampleCardLayout.issues, "card sample result layout and safe-inset tap targets").toEqual([]);

    // 2. Start over, feed a corrupt file to verify in-card recovery, then replace with real daisy.png.
    await btn("Start over").tap();
    await expect(studio.locator(".pick")).toBeVisible();
    const input = studio.locator('input[type="file"]');
    await input.setInputFiles({ name: "broken-card.png", mimeType: "image/png", buffer: Buffer.from("corrupt bytes") });
    await expect(studio.getByRole("status")).toContainText("Could not open ");
    await expect(btn("Save transparent PNG")).toBeHidden();
    await expect(btn("Choose another")).toBeHidden();
    await expect(studio.locator(".pick")).toBeEnabled();
    const cardRecoveryLayout = await measureLayoutAndTargets(main, ".studio button", {
      maxWidth: 390,
      minTarget: MIN_PRIMARY_TARGET,
      insets: CARD_SAFE_INSETS,
    });
    expect(cardRecoveryLayout.issues, "card corrupt recovery controls").toEqual([]);

    // 3. Provide real saved fixture daisy.png (680x440) and reopen the host-saved PNG.
    await input.setInputFiles(DAISY_PATH);
    await expect(btn("Save transparent PNG")).toBeEnabled({ timeout: 150_000 });
    await expect(studio.locator(".readout")).toHaveText("", { timeout: 10_000 });
    await expect(studio.locator(".filename")).toHaveText("daisy.png");
    await expect(btn(/ again$/)).toBeHidden();

    const secondCardLayout = await measureLayoutAndTargets(main, '.studio button, .studio input[type="range"]', {
      maxWidth: 390,
      minTarget: MIN_PRIMARY_TARGET,
      insets: CARD_SAFE_INSETS,
    });
    expect(secondCardLayout.issues, "card second-input result layout and safe-inset tap targets").toEqual([]);

    const { bytes } = await card.saveViaHost(btn("Save transparent PNG"), /daisy-cutout\.png$/);
    const header = parsePngHeader(bytes);
    const stats = await inspectPngPixels(page, bytes);
    assertDaisyCutoutQuality(header, stats);
  });
});

for (const surface of ["web", "panel"]) {
  test(`@mobile ${surface === "panel" ? "@mcp @embedded" : "@site"} @cutout macaw cold and after daisy on ${surface}`, async ({ page, request }) => {
    const panel = surface === "panel";
    await page.setViewportSize(panel ? { width: 390, height: 700 } : { width: 320, height: 568 });
    const card = panel && await openMobileCard(page, request, { safeAreaInsets: CARD_SAFE_INSETS, allowInference: true });
    const main = panel ? await card.openTool("cutout") : await openWebTool(page, { path: "/cutout", id: "cutout" });
    const save = main.getByRole("button", { name: "Save transparent PNG" });
    const exports = [];
    for (const path of [MACAW_PATH, DAISY_PATH, MACAW_PATH]) {
      await main.locator('.studio input[type="file"]').setInputFiles(path);
      await expect(main.locator(".filename")).toHaveText(path.split("/").pop());
      // A replacement leaves the previous save button enabled inside an inert result.
      await expect(main.locator(".studio progress")).toBeHidden({ timeout: 150_000 });
      await expect(main.locator(".studio .readout .note").first()).toHaveText("");
      await expect(save).toBeEnabled({ timeout: 150_000 });
      const suffix = path === MACAW_PATH ? /macaw-cutout\.png$/ : /daisy-cutout\.png$/;
      const png = panel ? (await card.saveViaHost(save, suffix)).bytes : await download(page, save, suffix);
      if (path === MACAW_PATH) await assertMacawCutoutQuality(page, png);
      else assertDaisyCutoutQuality(parsePngHeader(png), await inspectPngPixels(page, png));
      exports.push(png);
    }
    expect(exports[0].equals(exports[2])).toBe(true);
  });
}
