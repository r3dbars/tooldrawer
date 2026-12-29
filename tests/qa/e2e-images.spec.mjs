import { test, expect, rpc, localMedia, holdable } from "./fixture.mjs";
import { intercepted, withoutAuditMark } from "./capture-metrics.mjs";
import { validEvent } from "../../src/worker/event-schema.js";
import { BASIC_FIELD_SET, basicEvent } from "../../src/telemetry/basic.js";
import { CONTROL_SET } from "../../src/telemetry/controls/index.js";
import { writeImageReceipt } from "./image-receipt.mjs";
import { readFile } from "node:fs/promises";

// End to end for the image tools, Cutout and Upscale. Each runs on the website
// and in a simulated chat card with synthetic pictures drawn here, presses every
// control in its catalog, checks the saved file itself and the reports the
// page sent. Nothing reaches a collector: reports are fulfilled locally and
// card reports are replayed through the real Worker in memory.

// E2E_PROD=1 runs the same flows against production with the audit probe
// label, so reports are kept out of adoption views. Card tickets come from the
// real /mcp, and reports go to the real collectors.
const PROD = process.env.E2E_PROD === "1";
const PROD_BASE = "https://tooldrawer.app";
const AUDIT = { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": process.env.QA_RUN };
if (PROD) test.use({ baseURL: PROD_BASE });

const captured = [];
test.afterEach(async ({}, info) => {
  if (PROD) await writeImageReceipt(process.env.E2E_OUT, info, captured.splice(0));
});

// Never sent: the file name or the extension.
const CANARY = "canary-private-7731";

// ---- Synthetic pictures, drawn in the browser. No people, no real photos.
async function picture(page, kind, w, h, type = "image/png") {
  const base64 = await page.evaluate(async ({ kind, w, h, type }) => {
    const c = new OffscreenCanvas(w, h), g = c.getContext("2d");
    const oval = (x, y, rx, ry, color) => {
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
      g.fill();
    };
    if (kind === "subject") {
      // One bright object, centered on a soft studio backdrop.
      const bg = g.createLinearGradient(0, 0, 0, h);
      bg.addColorStop(0, "#dfe6ea");
      bg.addColorStop(1, "#c9d3d9");
      g.fillStyle = bg;
      g.fillRect(0, 0, w, h);
      oval(w / 2 + 6, h * 0.8, w * 0.2, h * 0.04, "rgba(0,0,0,.18)");
      const body = g.createRadialGradient(w / 2 - w * 0.06, h / 2 - h * 0.08, 4, w / 2, h / 2, Math.min(w, h) * 0.3);
      body.addColorStop(0, "#ffb36b");
      body.addColorStop(1, "#d4511f");
      g.fillStyle = body;
      g.beginPath();
      g.arc(w / 2, h / 2, Math.min(w, h) * 0.28, 0, Math.PI * 2);
      g.fill();
      oval(w / 2, h / 2 - Math.min(w, h) * 0.3, Math.min(w, h) * 0.05, Math.min(w, h) * 0.07, "#3d7a2a");
    } else if (kind === "toy") {
      // A teddy-like outline of circles with clear edges.
      g.fillStyle = "#f4efe6";
      g.fillRect(0, 0, w, h);
      for (const [x, y, r, color] of [[0.35, 0.28, 0.1, "#8a5a32"], [0.65, 0.28, 0.1, "#8a5a32"],
        [0.5, 0.45, 0.22, "#a8713f"], [0.5, 0.52, 0.09, "#e8c9a0"], [0.42, 0.4, 0.03, "#1d1209"], [0.58, 0.4, 0.03, "#1d1209"]])
        oval(x * w, y * h, r * Math.min(w, h), r * Math.min(w, h), color);
    }
    const blob = await c.convertToBlob({ type });
    return btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), (b) => String.fromCharCode(b)).join(""));
  }, { kind, w, h, type });
  return { name: CANARY + "-" + kind + (type === "image/jpeg" ? ".jpg" : ".png"), mimeType: type, buffer: Buffer.from(base64, "base64") };
}

// Decode a PNG in the browser to RGBA.
async function pixels(page, bytes) {
  const { width, height, data } = await page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(await (await fetch("data:image/png;base64," + base64)).blob());
    const { width, height } = bitmap;
    const g = new OffscreenCanvas(width, height).getContext("2d");
    g.drawImage(bitmap, 0, 0);
    const rgba = g.getImageData(0, 0, width, height).data;
    let s = "";
    for (let i = 0; i < rgba.length; i += 32768) s += String.fromCharCode(...rgba.subarray(i, i + 32768));
    return { width, height, data: btoa(s) };
  }, bytes.toString("base64"));
  const rgba = Buffer.from(data, "base64");
  const at = (x, y) => {
    const i = (Math.round(y) * width + Math.round(x)) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
  };
  return { width, height, rgba, at };
}
function pngSize(bytes) {
  expect(bytes.subarray(0, 8).toString("hex"), "PNG signature").toBe("89504e470d0a1a0a");
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}
// ---- Surfaces. Each gives a panel locator, a way to save, and the events sent.

// The Worker in memory, with synthetic credentials. Only offers a call and
// replays captured card reports through the real collector.
async function memoryWorker() {
  const { default: worker } = await import("../../src/worker/index.js");
  const { randomUUID } = await import("node:crypto");
  const env = { RELEASE_SHA: "a".repeat(40), APP_METRICS: "on", MCP_POSTHOG: "on",
    MCP_SESSION_KEY: "ab".repeat(32), POSTHOG_REGION: "us", POSTHOG_PROJECT_TOKEN: "synthetic",
    EVENT_LIMIT: { limit: async () => ({ success: true }) },
    PANEL_ORIGINS: "https://tooldrawer-app.web-sandbox.oaiusercontent.com",
    SENTRY_DSN: "https://" + "a".repeat(32) + "@o1.ingest.sentry.io/1" };
  const rows = [], errors = [];
  async function post(path, body, headers = {}) {
    const jobs = [], previous = globalThis.fetch;
    try {
      globalThis.fetch = async (url, opts) => {
        if (url === "https://o1.ingest.sentry.io/api/1/envelope/") {
          errors.push(JSON.parse(opts.body.split("\n")[2]));
          return new Response();
        }
        if (url !== "https://us.i.posthog.com/batch/") throw Error("Unexpected sink");
        for (const event of JSON.parse(opts.body).batch) rows.push(event);
        return new Response();
      };
      const res = await worker.fetch(new Request("https://tooldrawer.app" + path, {
        method: "POST", headers: { "content-type": "application/json", origin: env.PANEL_ORIGINS, "user-agent": "OpenAI", ...headers },
        body: JSON.stringify(body) }), env, { waitUntil: (task) => jobs.push(task) });
      await Promise.all(jobs);
      return res;
    } finally { globalThis.fetch = previous; }
  }
  return {
    rows, errors,
    async offer(name, args = {}) {
      const res = await post("/mcp", { jsonrpc: "2.0", id: randomUUID(), method: "tools/call", params: { name, arguments: args } });
      const { result } = await res.json();
      expect(result?._meta?.["tooldrawer/report"], "the Worker signs a reporting ticket").toBeTruthy();
      return result;
    },
    // Replays card reports through the collector each used: ticketed or plain.
    async ingest(reports, headers = {}) {
      for (const { ticket, events } of reports) {
        const res = ticket
          ? await post("/api/panel-events", { ticket, events }, { "content-type": "text/plain" })
          : await post("/api/events", events, headers);
        expect(res.status, JSON.stringify(events)).toBe(202);
        expect(Number(res.headers.get("x-accepted-events")), JSON.stringify(events)).toBe(events.length);
      }
    },
  };
}

// Production /mcp with the audit label: a real signed ticket, no replay.
async function productionWorker(request) {
  let n = 0;
  return {
    rows: [],
    async offer(name, args = {}) {
      const res = await request.post(PROD_BASE + "/mcp", { headers: { ...AUDIT, "User-Agent": "ChatGPT-audit" },
        data: { jsonrpc: "2.0", id: ++n, method: "tools/call", params: { name, arguments: args } } });
      expect(res.ok()).toBe(true);
      const { result } = await res.json();
      expect(result?._meta?.["tooldrawer/report"], "production signs a reporting ticket").toBeTruthy();
      return result;
    },
    async ingest() {},
  };
}

// Record every report body the page sends, basic and detailed, and fulfil it locally.
async function record(page) {
  const reports = [];
  // A keepalive report sent while a page unloads skips request routing, so in
  // production it would arrive without the audit label. Send reports as plain
  // requests there; one lost at unload is better than one mislabelled.
  // Cloudflare's own page analytics beacon is not ToolDrawer telemetry. Keep
  // audit visits out of it too.
  if (PROD) await page.route(/\/cdn-cgi\/rum/, (route) => {
    intercepted.add(route.request());
    return route.abort();
  });
  if (PROD) await page.addInitScript(() => {
    const send = self.fetch;
    self.fetch = function (input, init) {
      if (init?.keepalive && /\/api\/(panel-)?events$/.test(String(input))) init = { ...init, keepalive: false };
      return send.call(this, input, init);
    };
  });
  await page.route(/\/api\/(panel-)?events$/, async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      const raw = req.postData() || "";
      const body = JSON.parse(raw);
      // In production the relayed reply marks later events as audit. Check the
      // mark and read the events without it, as the collector does; the raw
      // body still goes out with it.
      const report = { raw, ticket: body.ticket, events: (body.events ?? body).map((e) => withoutAuditMark(e, PROD)) };
      reports.push(report);
      if (PROD) {
        captured.push(report);
        report.pending = true;
        // Deliver for real, labelled as an audit probe, and keep the verdict.
        try {
          // The simulated card is a ChatGPT one: send its sandbox origin, which the
          // card collector accepts with a ticket.
          const card = /\/api\/panel-events$/.test(req.url()) ? { origin: "https://tooldrawer-app.web-sandbox.oaiusercontent.com" } : {};
          const res = await route.fetch({ headers: { ...req.headers(), ...card, "x-tooldrawer-probe": "audit", "x-tooldrawer-qa-run": process.env.QA_RUN } });
          report.status = res.status();
          report.accepted = Number(res.headers()["x-accepted-events"] ?? 0);
          return await route.fulfill({ response: res });
        } catch {
          return route.abort().catch(() => {});
        } finally {
          report.pending = false;
        }
      }
    }
    return route.fulfill({ status: 202, headers: { "access-control-allow-origin": "*" } });
  });
  // A batch refused before ingest (429 or 503) is sent once more by the page.
  // Count the retry, not the refusal.
  const kept = (list) => list.filter((r) => r.status !== 429 && r.status !== 503).flatMap((r) => r.events);
  // No new report for `ms`, longer than the page's 450 ms batching delay, and
  // every relayed report answered. A negative check waits here too.
  const quiet = async (ms = 1000) => {
    let count = -1, since = 0;
    await expect.poll(() => {
      if (reports.length !== count) [count, since] = [reports.length, Date.now()];
      return Date.now() - since >= ms && !reports.some((r) => r.pending);
    }, { message: "reports still arriving", timeout: 60_000, intervals: [100] }).toBe(true);
  };
  return {
    reports,
    events: () => kept(reports),
    mark: () => reports.length,
    since: (n) => kept(reports.slice(n)),
    // Wait until the events since mark `n` hold `predicate`, then until reports stop.
    settle: async (predicate, message, n = 0) => {
      await expect.poll(() => predicate(kept(reports.slice(n))), { message, timeout: 60_000 }).toBe(true);
      await quiet();
    },
    quiet,
  };
}

async function website(page, id) {
  await holdable(page);
  const log = await record(page);
  const open = async () => {
    await page.goto("/" + id);
    const root = page.locator('main[data-panel="' + id + '"]');
    await expect(root).toBeVisible();
    return root;
  };
  const save = async (button, suffix) => {
    const pending = page.waitForEvent("download", { timeout: 120_000 });
    await button.click();
    const file = await pending;
    expect(file.suggestedFilename().toLowerCase()).toMatch(suffix);
    const bytes = await readFile(await file.path());
    expect(bytes.length).toBeGreaterThan(0);
    await test.info().attach("web-" + file.suggestedFilename(), { body: bytes });
    return bytes;
  };
  return { log, open, save, surface: "web", scope: page };
}

async function card(page, request, id, mcpName) {
  const worker = PROD ? await productionWorker(request) : await memoryWorker();
  await holdable(page);
  const headers = { "User-Agent": "ChatGPT-local-QA", ...(PROD ? AUDIT : {}) };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  await page.goto("/health");
  // Serve artwork and samples locally; let model downloads through.
  if (!PROD) await page.route("**/*", (route) => localMedia(route, { examples: true }) ?? route.fallback());
  const log = await record(page);
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate((html) => {
    const frame = document.querySelector("iframe");
    Object.assign(window, { methods: [], saves: [], sent: [], opened: [] });
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      // A run outcome (labels only) is kept apart from what the person shared.
      if (method === "ui/update-model-context") (params?._meta?.["tooldrawer/run-outcome"] ? (window.outcomes ||= []) : window.sent).push(params);
      if (method === "ui/open-link") window.opened.push(params.url);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "ChatGPT", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {}, openLinks: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 10_000 });
  const app = page.frameLocator("iframe");
  const deliver = async (name = mcpName, args) => {
    const result = await worker.offer(name, args);
    await page.evaluate((params) => document.querySelector("iframe").contentWindow.postMessage({
      jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);
  };
  let last;
  const open = async () => {
    // A host can replay the same result; the card ignores an unchanged one.
    // Open home in between, as a person asking for another tool would.
    if (last === mcpName) await deliver("open_tool", { tool_id: "home" });
    await deliver();
    last = mcpName;
    const root = app.locator('main[data-panel="' + id + '"]');
    await expect(root).toBeVisible();
    // A new result for an open tool keeps the person's last result on screen.
    await expect(root.locator(".pick").or(btn(root, "Start over")).filter({ visible: true }).first()).toBeVisible();
    if (await btn(root, "Start over").isVisible()) await btn(root, "Start over").click();
    await expect(root.locator(".pick")).toBeVisible();
    return root;
  };
  const save = async (button, suffix) => {
    const before = await page.evaluate(() => window.saves.length);
    await button.click();
    await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.saves.length), { timeout: 60_000 }).toBe(before + 1);
    const file = await page.evaluate((n) => window.saves[n], before);
    expect(file.uri.toLowerCase()).toMatch(suffix);
    const bytes = file.blob ? Buffer.from(file.blob, "base64") : Buffer.from(file.text);
    await test.info().attach("card-" + file.uri.split("/").pop(), { body: bytes });
    return bytes;
  };
  // Detailed reports: opt in from the home library's Device & privacy.
  const optIn = async () => {
    await deliver("open_tool", { tool_id: "home" });
    last = "open_tool";
    await expect(app.locator('main[data-panel="home"]')).toBeVisible();
    await app.getByText("Device & privacy").click();
    await app.getByRole("checkbox", { name: /Share tool use/ }).check();
  };
  return { log, open, save, app, worker, optIn, surface: "panel", scope: app };
}

// ---- Shared drawer steps.
async function ready(root, timeout = 180_000) {
  // The website can hide the native progress bar while inference is still running.
  await expect(saveKey(root)).toBeEnabled({ timeout });
  await expect(root.locator(".readout")).toHaveText("", { timeout: 10_000 });
}
const btn = (root, name) => root.getByRole("button", { name, exact: true });
// Image Upscaler saves a JPG as a JPG.
const saveKey = root => root.getByRole("button", { name: /^Save (transparent )?(PNG|JPG)$/ });

if (!PROD) test("@upscale @mcp a silent upscaler runtime host still yields a saved 4× card image", async ({ page, request }) => {
  test.setTimeout(120_000);
  const asked = [];
  await page.route(/^https:\/\/(cdn|fastly)\.jsdelivr\.net\/npm\/onnxruntime-web@[^/]+\/dist\/ort\.wasm\.min\.mjs$/, route => {
    const host = new URL(route.request().url()).hostname;
    asked.push(host);
    if (host === "fastly.jsdelivr.net") return route.fallback();
    // Hold the primary request open. A prompt rejection already took the fallback path.
  });
  const surf = await card(page, request, "upscale", "upscale");
  const root = await surf.open();
  await btn(root, "Try a sample").click();
  await ready(root, 90_000);
  expect(asked).toContain("cdn.jsdelivr.net");
  expect(asked).toContain("fastly.jsdelivr.net");
  const saved = await surf.save(btn(root, "Save PNG"), /\.png$/);
  expect(pngSize(saved)).toEqual({ width: 1024, height: 684 });
  await surf.log.settle(events => events.some(e => e.event === "export" && e.action === "host_confirmed"), "saved after a stall");
});

// Sample, start over, choose through the picker, cancel and retry. Leaves the
// chosen files loaded and the first result showing.
async function intake(page, root, files) {
  await btn(root, "Try a sample").click();
  await ready(root);
  await btn(root, "Start over").click();
  await expect(root.locator(".pick")).toBeVisible();
  const chooser = page.waitForEvent("filechooser");
  await root.locator(".pick").click();
  // Hold the next decode so the run is still busy when Cancel is pressed.
  await root.evaluate(() => (window.__decodeDelay = 2500));
  await (await chooser).setFiles(files);
  // The run is still opening: stop it, then retry the same files.
  await btn(root, "Cancel").click({ timeout: 5000 });
  await expect(root.locator(".readout")).toContainText("Stopped");
  await btn(root, "Retry").click();
  await ready(root);
}

// A slider moved by keys: one change per key, then blur.
async function nudge(slider, keys) {
  await slider.focus();
  for (const key of keys) await slider.press(key);
  await slider.blur();
}

// ---- Each tool: press every control and check the saved files.
const TOOLS = {
  cutout: {
    mcp: "cutout",
    controls: ["vision.cutout_background", "vision.cutout_compare", "vision.cutout_save_color",
      "vision.cutout_save_transparent", "vision.cutout_upscale"],
    models: ["segment"],
    files: (page) => Promise.all([picture(page, "subject", 360, 270)]),
    async run({ page, root, save, scope, surface }) {
      const slider = root.getByRole("slider", { name: "Reveal original photo" });
      await nudge(slider, ["ArrowRight", "ArrowRight", "ArrowRight"]);
      // A drag too: pointer down then a committed change.
      const box = await slider.boundingBox();
      await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 4 });
      await page.mouse.up();
      await nudge(slider, ["Home"]);
      const clear = await save(btn(root, "Save transparent PNG"), /subject-cutout\.png$/);
      const cut = await pixels(page, clear);
      expect([cut.width, cut.height]).toEqual([360, 270]);
      expect(cut.at(4, 4)[3], "transparent corner").toBe(0);
      expect(cut.at(cut.width - 5, cut.height - 5)[3], "transparent corner").toBe(0);
      expect(cut.at(180, 135)[3], "opaque subject").toBeGreaterThan(240);
      let clearCount = 0, solid = 0;
      for (let i = 3; i < cut.rgba.length; i += 4) { if (!cut.rgba[i]) clearCount++; else if (cut.rgba[i] > 240) solid++; }
      expect(clearCount / (cut.width * cut.height), "alpha mask removes the backdrop").toBeGreaterThan(0.4);
      expect(solid / (cut.width * cut.height), "alpha mask keeps the subject").toBeGreaterThan(0.1);
      for (const [name, color, file] of [["White", 255, /subject-cutout-white\.png$/], ["Dark", 0x22, /subject-cutout-dark\.png$/]]) {
        await btn(root, name).click();
        const flat = await pixels(page, await save(btn(root, "Save with " + name.toLowerCase() + " background"), file));
        expect([flat.width, flat.height]).toEqual([360, 270]);
        expect(flat.at(4, 4), name + " corner").toEqual([color, color, color, 255]);
        expect(flat.at(180, 135)[0], "subject stays").toBeGreaterThan(150);
      }
      await btn(root, "Transparent").click();
      // Hand the transparent cutout to the upscaler in the same view.
      await btn(root, "Upscale transparent PNG").click();
      const upscale = scope.locator('main[data-panel="upscale"]');
      await expect(upscale).toBeVisible();
      await ready(upscale);
      const big = await pixels(page, await save(btn(upscale, "Save PNG"), /subject-cutout-upscaled\.png$/));
      expect([big.width, big.height]).toEqual([1440, 1080]);
      expect(big.at(6, 6)[3], "alpha survives the handoff").toBe(0);
      expect(big.at(big.width / 2, big.height / 2)[3]).toBeGreaterThan(240);
      // A card keeps the upscaler's result. A later handoff into it asks for
      // Start over first, so clear it as a person would.
      await btn(upscale, "Start over").click();
    },
  },
  upscale: {
    mcp: "upscale",
    controls: ["photos.upscale_export_width", "photos.upscale_save_png", "photos.upscale_zoom"],
    panelControls: ["photos.upscale_detail", "photos.upscale_show_enhanced", "photos.upscale_show_original"],
    models: [],
    files: (page) => Promise.all([picture(page, "toy", 160, 120)]),
    async run({ page, root, save, surface }) {
      if (surface === "web") {
        await expect(root.getByRole("slider", { name: "Detail" })).toHaveCount(0);
        await expect(root.getByText(/Lower Detail/)).toHaveCount(0);
        const compare = root.getByRole("slider", { name: "Compare original and enhanced" });
        await compare.press("End");
        await expect(compare).toHaveAttribute("aria-valuenow", "100");
        await compare.press("Home");
        await expect(compare).toHaveAttribute("aria-valuenow", "0");
        await btn(root, "Zoom in").click();
        await expect(root.getByLabel("Zoom level")).toHaveText("2×");
      } else {
        const detail = root.getByRole("slider", { name: "Detail" });
        await expect(detail).toHaveValue("100");
        await nudge(detail, ["ArrowLeft", "ArrowLeft"]);
        const box = await detail.boundingBox();
        await page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
        await expect(root.getByText(/Lower Detail if letters change/)).toBeVisible();
        await btn(root, "Original").click();
        await expect(btn(root, "Original")).toHaveAttribute("aria-pressed", "true");
        await btn(root, "Enhanced").click();
        await expect(btn(root, "Enhanced")).toHaveAttribute("aria-pressed", "true");
        await btn(root, "View at 100%").click();
      }
      await btn(root, "Fit image").click();
      const full = await save(btn(root, "Save PNG"), /toy-upscaled\.png$/);
      expect(pngSize(full)).toEqual({ width: 640, height: 480 });
      const width = root.getByRole("spinbutton", { name: /Export width/ });
      await width.fill("0");
      await expect(btn(root, "Save PNG")).toBeDisabled();
      await width.fill("240");
      await width.blur();
      await expect(btn(root, "Save PNG")).toBeEnabled();
      await expect(root).toContainText("× 180 px");
      const small = await save(btn(root, "Save PNG"), /toy-upscaled-240\.png$/);
      expect(pngSize(small)).toEqual({ width: 240, height: 180 });
      const big = await pixels(page, full);
      expect(big.at(big.width / 2, big.height / 2)[3]).toBe(255);
    },
  },
};

// ---- Report checks.
function leaks(raws) {
  const text = raws.join("\n").toLowerCase();
  expect(text).not.toContain(CANARY);
  expect(text).not.toContain(".png");
}
function checkBasic(events, surface) {
  expect(events.length).toBeGreaterThan(0);
  for (const e of events) {
    expect(e.basic, JSON.stringify(e)).toBe(true);
    expect(e.surface).toBe(surface);
    expect(basicEvent(e.event, e.action), e.event + "/" + e.action).toBe(true);
    for (const key of Object.keys(e)) expect(BASIC_FIELD_SET.has(key), e.event + "." + key).toBe(true);
    expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
  }
}
// Every run that started finished, and the job itself ended ready.
function runs(events, id) {
  const started = events.filter((e) => e.event === "run_started" && e.tool === id);
  const finished = events.filter((e) => e.event === "run_finished" && e.tool === id);
  expect(started.length, id + " runs").toBeGreaterThan(0);
  for (const s of started) {
    const ends = finished.filter((f) => f.run === s.run);
    expect(ends, "one end for run " + s.action).toHaveLength(1);
  }
  return { started, finished };
}
function ttfv(events, id) {
  const values = events.filter((e) => e.event === "ttfv" && e.tool === id);
  expect(values.length, id + " ttfv").toBeGreaterThan(0);
  for (const v of values) {
    expect(v.ttfv_ms).toBeGreaterThan(0);
    expect(v.ttfv_ms).toBeLessThan(300_000);
    expect(v.ttfv_stage).toBe(v.action);
    expect(["first_result", "export_ready"]).toContain(v.ttfv_stage);
  }
  return values;
}

async function flow(page, surf, id, root, files) {
  const tool = TOOLS[id];
  await intake(page, root, files);
  return tool.run({ page, root, save: surf.save, files, surface: surf.surface, scope: surf.scope });
}

// Every report reached a collector and every event in it was accepted: the
// real Worker in memory locally, the production collector with E2E_PROD=1.
// Production runs append event IDs to E2E_OUT for the PostHog check.
async function delivered(surf, from, label) {
  const sent = surf.log.reports.slice(from);
  const reports = sent.filter((r) => r.status !== 429 && r.status !== 503);
  const events = reports.flatMap((r) => r.events);
  if (PROD) {
    for (const report of sent) report.label = label;
    const refused = sent.length - reports.length;
    if (refused) test.info().annotations.push({ type: "refused", description: label + ": " + refused + " batches refused and retried" });
    // A report cut off by navigation never got an answer; PostHog settles it.
    for (const r of reports.filter((r) => r.status !== undefined)) {
      expect(r.status, label).toBe(202);
      expect(r.accepted, label + " accepted").toBe(r.events.length);
    }
    return;
  }
  const worker = surf.worker ?? await memoryWorker();
  const rows = worker.rows.length;
  await worker.ingest(reports, surf.surface === "web" ? { origin: PROD_BASE } : {});
  const stored = worker.rows.slice(rows).filter((r) => r.event.startsWith("td_"));
  expect(stored.length, label + " stored").toBe(events.length);
  // What PostHog would store: td_ names, the same IDs, and no content.
  expect(stored.map((r) => r.uuid ?? r.properties?.$insert_id).filter(Boolean).length).toBeGreaterThan(0);
  leaks([JSON.stringify(stored)]);
}

const STUDIO = ["studio.sample", "studio.start_over", "studio.pick", "studio.cancel", "studio.retry"];

for (const id of Object.keys(TOOLS)) {
  const tool = TOOLS[id];

  test(`@e2e @${id} website: basic by default, every control in detailed, nothing when off`, async ({ page }) => {
    test.setTimeout(600_000);
    const surf = await website(page, id);
    const files = await tool.files(page);

    // 1. Basic diagnostics by default: no controls, only basic fields.
    let root = await surf.open();
    await flow(page, surf, id, root, files);
    await surf.log.settle((ev) => ev.some((e) => e.event === "ttfv" && e.tool === id) &&
      ev.some((e) => e.event === "export" && e.action === "browser_started"), "web basic ttfv and export");
    let events = surf.log.events();
    checkBasic(events, "web");
    expect(events.filter((e) => e.event === "control")).toEqual([]);
    expect(events.find((e) => e.event === "tool_opened" && e.tool === id)).toBeTruthy();
    const basicRuns = runs(events, id);
    expect(basicRuns.finished.map((e) => e.action)).toContain("cancelled");
    expect(basicRuns.finished.map((e) => e.action)).toContain("step_complete");
    const values = ttfv(events, id);
    expect(values.map((v) => v.input_kind)).toEqual(expect.arrayContaining(["sample", "file"]));
    const loads = events.filter((e) => e.event === "model_load");
    // Production may predate a timer: report the gap and keep going.
    const check = PROD ? expect.soft : expect;
    for (const model of tool.models) {
      const stages = loads.filter((e) => e.model_id === model).map((e) => e.action);
      check(stages, model + " load").toContain("start");
      check(stages, model + " load").toContain("ready");
      check(loads.find((e) => e.model_id === model && e.action === "ready")?.load_ms, model + " load_ms").toBeGreaterThan(0);
    }
    expect(events.filter((e) => e.event === "export").map((e) => e.action)).toContain("browser_started");
    expect(events.filter((e) => e.event === "error")).toEqual([]);
    await test.info().attach(id + "-web-basic.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
    await delivered(surf, 0, id + " web basic");

    // 2. Detailed opt-in: every control in the catalog arrives, tagged with the tool.
    await page.goto("/support#usage");
    await page.locator("#usage-choice").check();
    const mark = surf.log.mark();
    root = await surf.open();
    await flow(page, surf, id, root, files);
    await surf.log.settle((ev) => [...tool.controls, ...STUDIO].every((c) => ev.some((e) => e.event === "control" && e.action === c)),
      "every control", mark);
    events = surf.log.since(mark);
    for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
    expect(events.every((e) => !e.basic)).toBe(true);
    const controls = events.filter((e) => e.event === "control");
    const sent = new Set(controls.map((e) => e.action));
    for (const c of controls) expect(CONTROL_SET.has(c.action), c.action).toBe(true);
    for (const c of [...tool.controls, ...STUDIO]) expect(sent, c).toContain(c);
    for (const c of controls.filter((c) => tool.controls.includes(c.action))) expect(c.tool, c.action).toBe(id);
    runs(events, id);
    ttfv(events, id);
    await test.info().attach(id + "-web-detailed.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
    leaks(surf.log.reports.map((r) => r.raw));
    await delivered(surf, mark, id + " web detailed");

    // 3. Off switch: nothing more is sent.
    await page.goto("/support#usage");
    await page.locator("#usage-choice").uncheck();
    await page.locator("#basic-choice").uncheck();
    await surf.log.quiet();
    const off = surf.log.mark();
    root = await surf.open();
    await root.locator('input[type="file"]').setInputFiles(files);
    await ready(root);
    await surf.log.quiet();
    expect(surf.log.since(off)).toEqual([]);
  });

  test(`@e2e @mcp @${id} card: basic with the ticket, every control in detailed, off for the card`, async ({ page, request }) => {
    test.setTimeout(600_000);
    const surf = await card(page, request, id, tool.mcp);
    const files = await tool.files(page);

    // 1. Basic card diagnostics arrive with the signed ticket.
    let root = await surf.open();
    await flow(page, surf, id, root, files);
    await surf.log.settle((ev) => ev.some((e) => e.event === "ttfv" && e.tool === id) &&
      ev.some((e) => e.event === "export" && e.action === "host_confirmed"), "card basic ttfv and export");
    let events = surf.log.events();
    checkBasic(events, "panel");
    expect(surf.log.reports.every((r) => r.ticket)).toBe(true);
    expect(events.filter((e) => e.event === "control")).toEqual([]);
    const panel = events.filter((e) => e.event === "panel").map((e) => e.action);
    for (const action of ["mount", "handshake_ok", "mode", "ticket"]) expect(panel).toContain(action);
    expect(events.find((e) => e.event === "tool_opened" && e.tool === id)).toBeTruthy();
    runs(events, id);
    ttfv(events, id);
    for (const model of tool.models)
      (PROD ? expect.soft : expect)(events.some((e) => e.event === "model_load" && e.model_id === model && e.action === "ready"), model).toBe(true);
    expect(events.filter((e) => e.event === "export").map((e) => e.action)).toContain("host_confirmed");
    expect(events.filter((e) => e.event === "error")).toEqual([]);
    await test.info().attach(id + "-card-basic.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
    await delivered(surf, 0, id + " card basic");

    // 2. Detailed opt-in in the card: controls arrive and pass the collector.
    await surf.optIn();
    const mark = surf.log.mark();
    root = await surf.open();
    await flow(page, surf, id, root, files);
    const panelControls = [...tool.controls, ...(tool.panelControls ?? []), ...STUDIO];
    await surf.log.settle((ev) => panelControls.every((c) => ev.some((e) => e.event === "control" && e.action === c)),
      "every control", mark);
    events = surf.log.since(mark);
    expect(events.every((e) => !e.basic && e.surface === "panel")).toBe(true);
    for (const e of events) expect(validEvent(structuredClone(e)), JSON.stringify(e)).toBe(true);
    const sent = new Set(events.filter((e) => e.event === "control").map((e) => e.action));
    for (const c of panelControls) expect(sent, c).toContain(c);
    runs(events, id);
    ttfv(events, id);
    leaks(surf.log.reports.map((r) => r.raw));
    await test.info().attach(id + "-card-detailed.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
    await delivered(surf, mark, id + " card detailed");

    // 3. Card diagnostics off: this card sends nothing more, even for a new result.
    const summary = surf.app.getByText("Card diagnostics · on", { exact: true });
    await summary.click();
    await surf.app.getByRole("button", { name: "Turn off diagnostics" }).click();
    await expect(surf.app.getByText("Diagnostics off", { exact: true })).toBeVisible();
    await surf.log.quiet();
    const off = surf.log.mark();
    root = await surf.open();
    await root.locator('input[type="file"]').setInputFiles(files);
    await ready(root);
    await surf.log.quiet();
    expect(surf.log.since(off)).toEqual([]);
  });

  // Production volume stays small: the privacy signals and failures run locally only.
  test(`@e2e @${id} Global Privacy Control on the website and Do Not Track in a card send nothing`, { tag: ["@site", "@embedded"] }, async ({ page, request }) => {
    test.skip(PROD, "local only");
    test.setTimeout(300_000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "globalPrivacyControl", { value: true });
      Object.defineProperty(navigator, "doNotTrack", { value: "1" });
    });
    const web = await website(page, id);
    const files = await tool.files(page);
    let root = await web.open();
    await root.locator('input[type="file"]').setInputFiles(files);
    await ready(root);
    await web.log.quiet();
    expect(web.log.events()).toEqual([]);
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const surf = await card(page, request, id, tool.mcp);
    root = await surf.open();
    await expect(surf.app.getByText("Card diagnostics · off", { exact: true })).toBeVisible();
    await root.locator('input[type="file"]').setInputFiles(files);
    await ready(root);
    await surf.log.quiet();
    expect(surf.log.events()).toEqual([]);
  });

  test(`@e2e @${id} website: a blocked model download reports a fixed stage and code by default`, async ({ page }) => {
    test.skip(PROD, "local only");
    test.setTimeout(300_000);
    const surf = await website(page, id);
    const origin = new URL(test.info().project.use.baseURL).origin;
    // Every third-party request fails, as a network or content blocker would.
    await page.route("**/*", (route) => new URL(route.request().url()).origin === origin ? route.fallback() : route.abort("blockedbyclient"));
    const files = await tool.files(page);
    const root = await surf.open();
    await root.locator('input[type="file"]').setInputFiles(files);
    await expect.poll(() => surf.log.events().some((e) => e.event === "run_finished" && e.action !== "step_complete" && e.tool === id),
      { timeout: 150_000 }).toBe(true);
    await expect(root.locator(".readout")).not.toHaveText("");
    await surf.log.settle((ev) => ev.some((e) => e.event === "error" && e.tool === id), "error report");
    const events = surf.log.events();
    await test.info().attach(id + "-web-failure.json", { body: JSON.stringify(events, null, 1), contentType: "application/json" });
    checkBasic(events, "web");
    const errors = events.filter((e) => e.event === "error" && e.tool === id);
    // A failed background preparation can precede a separate foreground load.
    const terminal = errors.filter(e => !e.fallback);
    expect(terminal, "one terminal error per failed run").toHaveLength(1);
    const recovery = errors.filter(e => e.fallback);
    expect(recovery.length).toBeLessThanOrEqual(1);
    if (recovery.length) {
      expect(recovery[0].load).toBeTruthy();
      expect(recovery[0].load).not.toBe(terminal[0].load);
    }
    for (const e of errors) {
      expect(e.err_code, JSON.stringify(e)).toBeTruthy();
      expect(e.err_code, JSON.stringify(e)).not.toBe("unknown");
      // A download that never arrives is a model or network stage, never a generic run or UI failure.
      expect(e.action, JSON.stringify(e)).toMatch(/^(model_fetch|model_session|network|worker)$/);
    }
    expect(events.some((e) => "err_msg" in e)).toBe(false);
    const ended = events.filter((e) => e.event === "run_finished" && e.tool === id && e.action !== "step_complete");
    expect(ended.map((e) => e.action)).toContain("failed");
    expect(events.some((e) => e.event === "model_load" && e.action === "failed"), "failed load").toBe(true);
    leaks(surf.log.reports.map((r) => r.raw));
  });

  test(`@e2e @${id} @error a PNG with damaged pixels and a complete header offers no result`, { tag: ["@site", "@embedded"] }, async ({ page, request }) => {
    test.skip(PROD, "local only");
    const [whole] = await tool.files(page);
    const buffer = Buffer.from(whole.buffer);
    const at = buffer.indexOf("IDAT");
    expect(at).toBeGreaterThan(8);
    const length = buffer.readUInt32BE(at - 4);
    expect(length).toBeGreaterThan(0);
    buffer.fill(0, at + 4, at + 4 + length); // preserve the header, total length and IEND
    for (const open of [() => website(page, id), () => card(page, request, id, tool.mcp)]) {
      const surface = await open();
      const root = await surface.open();
      await root.locator('input[type="file"]').setInputFiles({ ...whole, buffer });
      await expect(root.locator(".readout")).toContainText("Could not open");
      await expect(root.getByRole("button", { name: /^Save/ })).toHaveCount(0);
      await expect(btn(root, "Choose another")).toBeHidden();
      await expect(root.locator(".pick")).toBeVisible();
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
  });

  test(`@e2e @${id} @error a blocked PNG download keeps the preview and the next save works`, { tag: "@site" }, async ({ page }) => {
    test.skip(PROD, "local only");
    const web = await website(page, id);
    const root = await web.open();
    await root.locator('input[type="file"]').setInputFiles(await tool.files(page));
    await ready(root);
    const cutout = id === "cutout";
    const save = btn(root, cutout ? "Save transparent PNG" : "Save PNG");
    const preview = root.locator(cutout ? ".checker canvas" : ".compare-side canvas").last();
    const before = await preview.evaluate(c => c.toDataURL());
    let downloads = 0;
    page.on("download", () => downloads++);
    await page.evaluate(() => {
      const create = URL.createObjectURL;
      URL.createObjectURL = blob => {
        if (blob.type !== "image/png") return create.call(URL, blob);
        URL.createObjectURL = create;
        throw new DOMException("Blocked by the browser", "SecurityError");
      };
    });
    await save.click();
    const message = root.getByText(`Could not save this ${cutout ? "PNG" : "photo"}. Try again.`, { exact: true });
    await expect(message).toBeVisible();
    expect(downloads).toBe(0);
    expect(await preview.evaluate(c => c.toDataURL()) === before, "unchanged preview").toBe(true);
    const saved = await pixels(page, await web.save(save, /\.png$/));
    expect(downloads).toBe(1);
    expect([saved.width, saved.height]).toEqual(cutout ? [360, 270] : [640, 480]);
    expect(saved.at(0, 0)[3]).toBe(cutout ? 0 : 255);
    expect(saved.at(saved.width / 2, saved.height / 2)[3]).toBeGreaterThan(240);
    await expect(message).toBeHidden();
    await web.log.settle(ev => ev.some(e => e.event === "export" && e.action === "browser_started"), "second save");
    const errors = web.log.events().filter(e => e.event === "error");
    expect(errors.map(e => [e.tool, e.action, e.err_code])).toEqual([[id, "export", "security_error"]]);
    leaks(web.log.reports.map(r => r.raw));
  });

  for (const format of ["PNG", "JPEG"]) test(`@e2e @${id} @error a ${format} that is still copying is refused, and the first screen takes the finished file`, { tag: ["@site", "@embedded"] }, async ({ page, request }) => {
    test.skip(PROD, "local only");
    test.setTimeout(300_000);
    const whole = format === "JPEG" ? await picture(page, "subject", 360, 270, "image/jpeg") : (await tool.files(page))[0];
    const half = { ...whole, buffer: whole.buffer.subarray(0, whole.buffer.length >> 1) };
    // Offer half the file, read the message, and come back with the file picker open.
    const refused = async (surf) => {
      const root = await surf.open();
      await root.locator('input[type="file"]').setInputFiles(half);
      await expect(root.locator(".readout")).toHaveText("This " + format + " is incomplete. If it is still copying or downloading, wait for it to finish, then choose it again.");
      await expect(root.getByRole("button", { name: /^Save/ })).toHaveCount(0);
      const chooser = page.waitForEvent("filechooser");
      await root.locator(".pick").click();
      return { root, chooser: await chooser };
    };
    const web = await website(page, id);
    const { root, chooser } = await refused(web);
    await chooser.setFiles(whole);
    await ready(root);
    const { width, height } = format === "JPEG" ? { width: 360, height: 270 } : pngSize(whole.buffer);
    const scale = id === "upscale" ? 4 : 1;
    const saved = await web.save(saveKey(root), id === "upscale" && format === "JPEG" ? /\.jpg$/ : /\.png$/);
    const recovered = await pixels(page, saved);
    expect([recovered.width, recovered.height]).toEqual([width * scale, height * scale]);
    if (format === "JPEG") {
      const [r, g, , a] = recovered.at(180 * scale, 177 * scale);
      expect(a, "the lower half of the orange subject is present").toBeGreaterThan(230);
      expect(r - g).toBeGreaterThan(60);
    }
    await web.log.settle((ev) => ev.some((e) => e.event === "error"), "error report");
    const errors = web.log.events().filter((e) => e.event === "error");
    expect(errors.map((e) => [e.tool, e.action, e.err_code])).toEqual([[id, "input_decode", "truncated"]]);
    leaks(web.log.reports.map((r) => r.raw));
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await refused(await card(page, request, id, tool.mcp));
  });
}
