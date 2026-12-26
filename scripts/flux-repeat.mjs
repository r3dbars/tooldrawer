// Usage: node scripts/flux-repeat.mjs --base http://127.0.0.1:60948 --profile /absolute/qa-profile
// Run in a heavy-job slot against an existing dev:flux relay. Use a dedicated,
// closed Chrome profile with the model already saved at this origin. Keep the
// window visible. QA_CHROME_PATH overrides Chrome. No model transfer. Emits
// JSON lines to stdout. First means a new worker with local files. Device
// loss is injected with GPUDevice.destroy(). Downloads are temporary.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { isMain, readArgs, refuse } from "./args.mjs";
import { parsePng, sha256Hex } from "./fixtures/encoders.mjs";
import { localOrigin } from "./qa/flux-browser.mjs";
import { newQaRun } from "../src/telemetry/qa-run.js";

export function verifySaved(bytes, previewHash, size = 512) {
  const { width, height, channels, pixels } = parsePng(bytes);
  assert.deepEqual([width, height], [size, size]);
  assert.ok(channels === 3 || channels === 4);
  let varied = false;
  for (let i = 0; i < pixels.length; i += channels) {
    if (channels === 4 && pixels[i + 3] !== 255) throw Error("Unexpected transparency");
    if (pixels[i] !== pixels[0] || pixels[i + 1] !== pixels[1] || pixels[i + 2] !== pixels[2]) varied = true;
  }
  assert.ok(varied, "Solid PNG");
  const hash = sha256Hex(bytes);
  assert.ok(hash === previewHash, "Save differs from preview");
  return { width, height, bytes: bytes.length, hash };
}

// Observe the real worker protocol without copying prompts or image data.
export function observe() {
  const send = Worker.prototype.postMessage, terminate = Worker.prototype.terminate;
  const jobs = window.repeatJobs = [];
  const active = new WeakMap();
  Worker.prototype.terminate = function () {
    const job = active.get(this);
    if (job) job.terminated = performance.now();
    return terminate.call(this);
  };
  Worker.prototype.postMessage = function (data, ...args) {
    if (data?.action === "generate") {
      if (data.allowDownload) throw Error("Saved model required");
      const job = { start: performance.now() };
      jobs.push(job);
      if (!active.has(this)) this.addEventListener("message", ({ data: result }) => {
        const current = active.get(this);
        const now = performance.now();
        if (result.released) current.idleMs = now - current.end;
        if (result.status?.startsWith("Reading your description")) current.reading = now;
        if (result.blob || result.error) Object.assign(current, {
          end: now, ok: !!result.blob, reused: result.reused, resident: result.resident,
          lost: result.injectedLoss === true,
        });
      });
      active.set(this, job);
      if (window.injectLoss) data = { ...data, injectLoss: true };
    }
    return send.call(this, data, ...args);
  };
}

// Appended to the classic worker so the device belongs to the actual job.
// Annotate the engine's own failure only after the lost promise resolves.
export function inject(getDevice) {
  let armed = false, lost = false;
  self.addEventListener("message", event => { armed = event.data.injectLoss === true; });
  const send = self.postMessage.bind(self);
  self.postMessage = (message, ...args) => {
    if (armed && message.status === "Preparing image…") {
      armed = false;
      const device = getDevice();
      device.lost.then(() => { lost = true; });
      device.destroy();
    }
    return send(lost && message.error ? { ...message, injectedLoss: true } : message, ...args);
  };
}

export function checkJob(stage, job) {
  assert.ok(Number.isFinite(job.reading), "Prompt processing never started");
  if (stage === "cancel") {
    assert.ok(job.terminated >= job.reading && job.end === undefined, "Cancel missed the active worker");
    return { workerMs: job.terminated - job.start };
  }
  assert.equal(job.ok, stage !== "loss");
  if (stage === "loss") assert.equal(job.lost, true);
  else {
    assert.equal(job.reused, stage === "warm");
    assert.equal(job.resident, true);
  }
  return { workerMs: job.end - job.start, setupMs: job.reading - job.start,
    reused: job.reused, resident: job.resident, lost: job.lost };
}

async function savePNG(page, picture) {
  const preview = await picture.evaluate(async img => {
    await img.decode();
    const bytes = await (await fetch(img.src)).arrayBuffer();
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      n => n.toString(16).padStart(2, "0")).join("");
  });
  const [download] = await Promise.all([page.waitForEvent("download"),
    page.getByRole("button", { name: "Save PNG", exact: true }).click()]);
  assert.equal(download.suggestedFilename(), "tooldrawer-image.png");
  return verifySaved(await readFile(await download.path()), preview);
}

async function benchmark(page, origin, report) {
  page.setDefaultTimeout(30000);
  await page.addInitScript(observe);
  const timeout = 600000;
  const button = name => page.getByRole("button", { name, exact: true });
  const generate = button("Generate image").and(page.locator(":enabled"));
  const unavailable = page.getByRole("button", {
    name: /^(Download|Resume download|Check model)/,
  }).and(page.locator(":enabled"));
  async function ready() {
    await generate.or(unavailable).first().waitFor({ timeout });
    assert.ok(await generate.isVisible(), "Expected a verified model in this QA profile");
  }
  const picture = page.getByAltText("Generated preview");
  const field = page.getByRole("textbox", { name: "Describe your image" });
  const jobs = () => page.evaluate(() => window.repeatJobs);
  const opened = performance.now();
  await page.goto(origin + "/generate-image?td_probe=audit");
  await ready();
  report({ stage: "inspect", chrome: page.context().browser()?.version(), ms: performance.now() - opened });
  let previous;
  for (const stage of ["first", "warm", "expired", "cancel", "loss", "retry"]) {
    if (stage === "expired") {
      await page.waitForFunction(() => window.repeatJobs[1].idleMs != null, null, { timeout: 120000 });
      const { idleMs, terminated } = (await jobs())[1];
      assert.ok(Number.isFinite(terminated), "Expired worker still attached");
      assert.ok(idleMs >= 59000, "Unexpected early release");
      report({ stage: "release", idleMs });
    }
    const index = (await jobs()).length;
    await field.fill("A cobalt teapot on a wooden bench in afternoon light");
    await page.evaluate(loss => { window.injectLoss = loss; }, stage === "loss");
    const start = performance.now();
    await generate.click();
    let cancelMs;
    if (stage === "cancel") {
      await page.waitForFunction(i => window.repeatJobs[i]?.reading != null, index, { timeout });
      const stop = performance.now();
      await button("Cancel").click();
      await ready();
      cancelMs = performance.now() - stop;
    } else {
      await page.waitForFunction(i => window.repeatJobs[i]?.end != null, index, { timeout });
    }
    const log = await jobs();
    assert.equal(log.length, index + 1);
    const metrics = checkJob(stage, log[index]);
    if (stage === "loss") await button("Check model").waitFor();
    await picture.waitFor();
    await picture.evaluate(img => img.decode());
    const elapsedMs = performance.now() - start;
    const png = await savePNG(page, picture);
    if (stage === "cancel" || stage === "loss") assert.equal(png.hash, previous);
    else {
      assert.notEqual(png.hash, previous, "Previous PNG still displayed");
      previous = png.hash;
    }
    report({ stage, elapsedMs, cancelMs, ...metrics, png });
    if (stage === "loss") {
      await button("Check model").click();
      await ready();
    }
  }
}

if (isMain(import.meta)) {
  const { base, profile } = readArgs(null, import.meta, {
    base: { type: "string" }, profile: { type: "string" },
  });
  let origin;
  try { origin = localOrigin(base); }
  catch { refuse("Expected a loopback origin.", import.meta); }
  if (!profile || !isAbsolute(profile)) refuse("Specify an absolute QA profile path.", import.meta);
  const { chromium } = await import("@playwright/test");
  const executablePath = process.env.QA_CHROME_PATH || undefined;
  const run = newQaRun();
  const context = await chromium.launchPersistentContext(profile, {
    executablePath, channel: executablePath ? undefined : "chrome", headless: false,
    serviceWorkers: "block", acceptDownloads: true,
    extraHTTPHeaders: { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run },
  });
  try {
    let blocked = 0;
    await context.routeWebSocket("**/*", socket => { blocked++; return socket.close(); });
    await context.route("**/*", async route => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin === origin && url.pathname === "/api/events") return route.fulfill({ status: 204 });
      if (url.origin !== origin || req.method() !== "GET" || req.headers().range ||
          (url.pathname.startsWith("/flux/") && !/^\/flux\/\w+\.(js|json)$/.test(url.pathname))) {
        blocked++;
        return route.abort();
      }
      const response = await route.fetch({ maxRedirects: 0 });
      if (response.status() >= 300 && response.status() < 400) {
        blocked++;
        return route.abort();
      }
      if (url.pathname !== "/flux/engine.js") return route.fulfill({ response });
      const body = await response.text() + "\n;(" + inject.toString() + ")(() => resident.d);";
      return route.fulfill({ response, body });
    });
    const page = await context.newPage();
    await page.bringToFront();
    await benchmark(page, origin, row => console.log(JSON.stringify({ qa_run: run, ...row })));
    assert.equal(blocked, 0, "Unexpected network activity");
  } finally {
    await context.close();
  }
}
