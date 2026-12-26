// Usage: node scripts/qa/flux-browser.mjs --base http://127.0.0.1:60948
// Run against an existing dev:flux relay in a heavy-job slot. Uses Chrome
// (QA_CHROME_PATH overrides it). Real inspection and save, simulated render
// and missing GPU. No inference, model transfer or live event delivery.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isMain, readArgs, refuse } from "../args.mjs";
import { newQaRun } from "../../src/telemetry/qa-run.js";

export function localOrigin(base) {
  const url = new URL(base);
  if (url.protocol !== "http:" || !["127.0.0.1", "[::1]", "localhost"].includes(url.hostname) ||
      url.href !== url.origin + "/") throw Error("Expected a loopback origin");
  return url.origin;
}

// Append to the served classic worker. Keep the real manifest, empty OPFS
// inspection and device rejection. Fake quota so a small disk can reach
// the missing-adapter check. Never acquire a real device.
function simulate(blocked) {
  Object.defineProperty(navigator, "gpu", { value: { requestAdapter: async () => null } });
  Object.defineProperty(navigator, "deviceMemory", { value: 8 });
  navigator.storage.estimate = async () => ({ quota: 32 * 1024 ** 3, usage: 0 });
  const original = self.onmessage;
  self.onmessage = async event => {
    const { action, width, height } = event.data;
    if (action !== "generate" || blocked) return original(event);
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#124678";
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = "#fedcba";
    ctx.fillRect(width / 2, 0, width / 2, height);
    const blob = await canvas.convertToBlob({ type: "image/png" });
    postMessage({ blob, width, height, stored: true, ready: true });
  };
}

const marker = "fluxprivate6821";
const prompt = "A cobalt teapot marked " + marker + " in afternoon light";

export function requestKind(request, origin) {
  const url = new URL(request.url());
  const payload = [url.href, JSON.stringify(request.headers()), request.postData() ?? ""].join("\n");
  if (request.postDataBuffer()?.includes(Buffer.from("89504e470d0a1a0a", "hex")) ||
      /fluxprivate6821|iVBORw0KGgo|blob:|tooldrawer-image\.png/i.test(payload) ||
      payload.includes(Buffer.from(prompt).toString("base64").slice(0, 32))) return "private";
  if (url.origin !== origin) return "external";
  if (request.method() === "POST" && url.pathname === "/api/events") return "events";
  if (request.method() !== "GET" || request.headers().range) return "unexpected";
  if (url.pathname === "/flux/engine.js") return "engine";
  if (/^\/flux\/(manifest\.json|device\.js)$/.test(url.pathname)) return "metadata";
  if (url.pathname.startsWith("/flux/") || /model[s]?\/|\.(onnx|bin|safetensors)$/i.test(url.pathname))
    return "model";
  return "site";
}

async function verifyPNG(page, picture, download) {
  assert.equal(download.suggestedFilename(), "tooldrawer-image.png");
  const bytes = await readFile(await download.path());
  assert.equal(bytes.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  const preview = await picture.evaluate(async img => {
    await img.decode();
    const response = await fetch(img.src);
    return Array.from(new Uint8Array(await response.arrayBuffer()));
  });
  assert.ok(bytes.equals(Buffer.from(preview)), "Saved PNG differs from preview");
  const decoded = await page.evaluate(async data => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(data)], { type: "image/png" }));
    const { width, height } = bitmap;
    const ctx = new OffscreenCanvas(width, height).getContext("2d");
    ctx.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = ctx.getImageData(0, 0, width, height).data;
    const colors = [[18, 70, 120, 255], [254, 220, 186, 255]];
    return [width, height, pixels.every((v, i) => v === colors[Number(i % (4 * width) >= 2 * width)][i % 4])];
  }, Array.from(bytes));
  assert.deepEqual(decoded, [512, 512, true]);
  return bytes.length;
}

async function scenario(browser, origin, run, blocked) {
  const context = await browser.newContext({
    serviceWorkers: "block", acceptDownloads: true,
    extraHTTPHeaders: { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run },
  });
  const failures = [], downloads = [];
  let probes = 0, events = 0, bytes = 0, manifests = 0;
  try {
    await context.routeWebSocket("**/*", socket => {
      failures.push("websocket");
      return socket.close();
    });
    await context.route("**/*", async route => {
      const kind = requestKind(route.request(), origin);
      if (kind === "events") {
        events++;
        return route.fulfill({ status: 204 });
      }
      if (!["site", "engine", "metadata"].includes(kind)) {
        failures.push(kind);
        return route.abort();
      }
      // route.continue follows redirects outside the interception boundary.
      const response = await route.fetch({ maxRedirects: 0, timeout: 15000 });
      if (response.status() >= 300 && response.status() < 400) {
        failures.push("redirect");
        return route.abort();
      }
      if (route.request().url() === origin + "/flux/manifest.json" && response.ok()) manifests++;
      if (route.request().url() === origin + "/flux/device.js") {
        probes++;
        // Exercise the beta panel with a deterministic preflight, independent of the host.
        const body = blocked
          ? 'self.probeFluxDevice = async () => ({ok:false,message:"Use a browser with hardware WebGPU enabled."})'
          : 'self.probeFluxDevice = async () => ({ok:true})';
        return route.fulfill({ response, body });
      }
      if (kind !== "engine") return route.fulfill({ response });
      const body = await response.text() + "\n;(" + simulate.toString() + ")(" + blocked + ");";
      return route.fulfill({ response, body });
    });
    const page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on("pageerror", () => failures.push("page error"));
    page.on("download", file => downloads.push(file));
    await page.addInitScript(expected => {
      window.fluxJobs = [];
      const send = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (job, ...rest) {
        if (job?.action) window.fluxJobs.push([
          job.action, job.allowDownload, job.prompt === expected, job.width, job.height,
        ]);
        return send.call(this, job, ...rest);
      };
    }, prompt);
    const response = await page.goto(origin + "/generate-image?td_probe=audit");
    assert.equal(response.status(), 200, "Use the gated dev:flux relay");
    const field = page.getByRole("textbox", { name: "Describe your image" });
    const start = page.getByRole("button", { name: /download.*16 GB.*generate/i });
    const picture = page.getByAltText("Generated preview");
    const save = page.getByRole("button", { name: "Save PNG", exact: true });
    const jobs = () => page.evaluate(() => window.fluxJobs);
    const rejected = page.getByText(/Use a browser with hardware WebGPU enabled/i);
    await start.or(rejected).first().waitFor();
    await field.fill(prompt);
    await page.waitForLoadState("networkidle");
    const inspect = ["inspect", false, false, undefined, undefined];
    assert.deepEqual(await jobs(), [inspect]);
    assert.equal(manifests, 1, "Expected real model inspection");
    assert.deepEqual(failures, []);
    assert.equal(downloads.length, 0);
    assert.equal(await save.isVisible(), false);
    if (!probes || !blocked) await start.click();
    if (blocked) {
      await page.getByText(/Use a browser with hardware WebGPU enabled/i).waitFor();
      await page.getByRole("button", { name: "Check model", exact: true }).waitFor();
      assert.equal(await field.inputValue() === prompt, true);
      assert.equal(await picture.isVisible(), false);
      assert.equal(await save.isVisible(), false);
    } else {
      await picture.waitFor();
      await save.waitFor();
      assert.equal(downloads.length, 0);
      const [download] = await Promise.all([page.waitForEvent("download"), save.click()]);
      bytes = await verifyPNG(page, picture, download);
    }
    assert.deepEqual(await jobs(), probes && blocked ? [inspect] : [inspect, ["generate", true, true, 512, 512]]);
    assert.equal(await page.evaluate(key => [location.href, JSON.stringify(localStorage),
      JSON.stringify(sessionStorage)].some(value => value.includes(key)), marker), false);
    await page.goto("about:blank");
  } finally {
    await context.close();
  }
  assert.deepEqual(failures, []);
  assert.equal(downloads.length, blocked ? 0 : 1);
  return { scenario: blocked ? "missing GPU" : "synthetic PNG", bytes, interceptedEvents: events };
}

if (isMain(import.meta)) {
  const { base } = readArgs(null, import.meta, { base: { type: "string" } });
  let origin;
  try { origin = localOrigin(base); }
  catch { refuse("Give --base an HTTP loopback origin.", import.meta); }
  const { chromium } = await import("@playwright/test");
  const executablePath = process.env.QA_CHROME_PATH || undefined;
  const browser = await chromium.launch({ executablePath, channel: executablePath ? undefined : "chrome" });
  try {
    const run = newQaRun();
    for (const blocked of [false, true])
      console.log({ qa_run: run, inference: false, ...await scenario(browser, origin, run, blocked) });
  } finally {
    await browser.close();
  }
}
