// Usage: node scripts/flux-wire-qa.mjs --base http://127.0.0.1:60948 --run
// Use a heavy-job slot and an existing cache-only dev:flux relay. Without
// --run only print the plan. With it, open visible Chrome (QA_CHROME_PATH
// optional), cancel after 16 blocks, resume, save, reload and generate again.
// One model pass, two GPU renders, 90 minutes. Require 24 GiB free. Temporary
// profile and downloads are deleted. JSON lines on stdout. Events stay local.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, statfs } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMain, readArgs, refuse } from "./args.mjs";
import { verifySaved } from "./flux-repeat.mjs";
import { localOrigin } from "./qa/flux-browser.mjs";
import { newQaRun } from "../src/telemetry/qa-run.js";

const pause = 16;
const marker = "fluxprivate6821";
const timeout = 90 * 60000;

export function classify(request, origin) {
  const url = new URL(request.url());
  const payload = [url.href, JSON.stringify(request.headers()), request.postData() ?? ""].join("\n");
  if (url.origin !== origin || request.headers().range || request.redirectedFrom() ||
      payload.toLowerCase().includes(marker) || /iVBORw0KGgo|blob:|tooldrawer-image\.png/i.test(payload))
    return "block";
  if (request.method() === "POST" && url.pathname === "/api/events") return "event";
  if (request.method() !== "GET") return "block";
  if (!url.pathname.startsWith("/flux/") || /^\/flux\/[\w.-]+\.(js|json)$/.test(url.pathname)) return "site";
  return "model";
}

// Request.sizes reports the encoded response body without HTTP headers.
// Count completed requests only. Missing measurements invalidate the run.
export function meter(parts, total) {
  const seen = new Set();
  let encodedBytes = 0, completed = 0;
  return {
    start(key) {
      assert.ok(!seen.has(key) && seen.size < parts, "Repeated or excess model request");
      seen.add(key);
    },
    finish(bytes) {
      assert.ok(Number.isSafeInteger(bytes) && bytes > 0 && completed < seen.size, "Missing body size");
      encodedBytes += bytes;
      assert.ok(encodedBytes <= total + parts * 65536, "Transfer limit exceeded");
      completed++;
    },
    snapshot(expected) {
      assert.ok(completed === expected && seen.size === expected, "Incomplete transfer");
      return { parts: completed, encodedBytes };
    },
  };
}

// Read independently of the worker receipts and served manifest. Only one
// 4 MiB slice at a time crosses the digest boundary. No bytes leave Chrome.
export async function checkStorage({ revision, files, partial }, storage = navigator.storage) {
  const root = await storage.getDirectory();
  const dir = await root.getDirectoryHandle("klein-" + revision);
  let verifiedBytes = 0, parts = 0;
  for (const pin of Object.values(files)) {
    const file = await (await dir.getFileHandle(pin.sha256)).getFile();
    if (file.size > pin.bytes || (!partial && file.size !== pin.bytes)) throw Error("Wrong file size");
    for (let at = 0, i = 0; at < file.size; at += 4194304, i++) {
      const bytes = await file.slice(at, Math.min(pin.bytes, at + 4194304)).arrayBuffer();
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
      if (btoa(String.fromCharCode(...digest)) !== pin.parts[i]) throw Error("Wrong saved block");
      verifiedBytes += bytes.byteLength;
      parts++;
    }
  }
  return { verifiedBytes, parts };
}

async function save(page) {
  const hash = await page.getByAltText("Generated preview").evaluate(async img => {
    await img.decode();
    const bytes = await (await fetch(img.src)).arrayBuffer();
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      n => n.toString(16).padStart(2, "0")).join("");
  });
  const [download] = await Promise.all([page.waitForEvent("download"),
    page.getByRole("button", { name: "Save PNG", exact: true }).click()]);
  assert.equal(download.suggestedFilename(), "tooldrawer-image.png");
  return verifySaved(await readFile(await download.path()), hash);
}

async function exercise(context, origin, manifest, plan, report) {
  const page = await context.newPage();
  await page.bringToFront();
  const button = name => page.getByRole("button", { name, exact: true }).and(page.locator(":enabled"));
  const wire = meter(plan.parts, plan.total);
  const model = new WeakSet(), pending = [];
  let stage = "inspect", count = 0, events = 0;
  let firstRequest, lastResponse;
  const failure = Promise.withResolvers(), barrier = Promise.withResolvers();
  const release = Promise.withResolvers(), prefixComplete = Promise.withResolvers();
  const fail = () => failure.reject(Error("Network or worker failure"));
  await context.routeWebSocket("**/*", socket => { fail(); return socket.close(); });
  await context.route("**/*", async route => {
    const request = route.request();
    try {
      const kind = classify(request, origin);
      if (kind === "event") {
        events++;
        return await route.fulfill({ status: 204 });
      }
      if (kind === "block") throw Error();
      if (kind === "model") {
        if (stage === "cold" && count === pause) {
          // Hold the next GET before it reaches the relay. Cancel through
          // the panel, leaving no half-transferred body to estimate.
          barrier.resolve();
          await release.promise;
          return await route.abort().catch(() => {});
        }
        if (stage !== "cold" && stage !== "resume") throw Error();
        firstRequest ??= performance.now();
        wire.start(request.url());
        model.add(request);
        count++;
      }
      await route.continue();
    } catch {
      fail();
      await route.abort().catch(() => {});
    }
  });
  context.on("requestfailed", req => { if (model.has(req)) fail(); });
  context.on("requestfinished", req => {
    if (!model.has(req)) return;
    lastResponse = performance.now();
    pending.push((async () => {
      const res = await req.response();
      assert.ok(res?.ok());
      wire.finish((await req.sizes()).responseBodySize);
    })().catch(fail));
    if (pending.length === pause) prefixComplete.resolve();
  });
  page.on("close", fail);
  await page.exposeFunction("wireFailure", fail);
  await page.addInitScript(() => {
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (data, ...args) {
      if (data?.action === "generate") {
        this.addEventListener("error", () => window.wireFailure());
        this.addEventListener("message", event => {
          if (event.data?.error) window.wireFailure();
        });
      }
      return send.call(this, data, ...args);
    };
  });
  const run = async () => {
    await page.goto(origin + "/generate-image?td_probe=audit");
    const field = page.getByRole("textbox", { name: "Describe your image" });
    const start = async name => {
      await button(name).waitFor({ timeout: 120000 });
      await field.fill("A cobalt teapot on a wooden table marked " + marker);
      await button(name).click();
    };
    await button(/^Download .*generate$/i).waitFor({ timeout: 120000 });
    const first = performance.now();
    stage = "cold";
    await start(/^Download .*generate$/i);
    await Promise.all([barrier.promise, prefixComplete.promise]);
    const coldMs = performance.now() - first;
    await Promise.all(pending);
    await button("Cancel").click();
    release.resolve();
    const resume = /^Resume download.*generate$/i;
    await button(resume).waitFor({ timeout: 120000 });
    const prefix = await page.evaluate(checkStorage, { ...manifest, partial: true });
    assert.equal(prefix.parts, pause);
    const cold = wire.snapshot(pause);
    const coldTransferMs = lastResponse - firstRequest;
    report({ stage, ...cold, ...prefix, ms: coldMs, transferMs: coldTransferMs });
    firstRequest = undefined;

    for (stage of ["resume", "repeat"]) {
      const begin = performance.now();
      if (stage === "repeat") await page.reload();
      await start(stage === "resume" ? resume : "Generate image");
      await page.getByAltText("Generated preview").waitFor({ timeout });
      const previewMs = performance.now() - begin;
      const png = await save(page);
      await Promise.all(pending);
      const measured = wire.snapshot(plan.parts);
      if (stage === "resume") {
        const saved = await page.evaluate(checkStorage, { ...manifest, partial: false });
        assert.equal(saved.verifiedBytes, plan.total);
        assert.equal(saved.parts, plan.parts);
        const transferMs = lastResponse - firstRequest;
        report({ stage, previewMs, png, events, transferMs, encodedBytes: measured.encodedBytes - cold.encodedBytes,
          verifiedBytes: saved.verifiedBytes - prefix.verifiedBytes,
          combined: { ...measured, ...saved, transferMs: coldTransferMs + transferMs, savedBytes: saved.verifiedBytes - measured.encodedBytes } });
      } else report({ stage, previewMs, png, events, encodedBytes: 0, parts: 0 });
    }
  };
  try { await Promise.race([failure.promise, run()]); }
  catch { throw Error(stage); }
  finally { release.resolve(); }
}

async function launch(origin, manifest, plan) {
  const disk = await statfs(tmpdir());
  if (disk.bavail * disk.bsize < 24 * 1024 ** 3) throw Error("disk");
  const { chromium } = await import("@playwright/test");
  const profile = await mkdtemp(join(tmpdir(), "flux-wire-"));
  const run = newQaRun(), executablePath = process.env.QA_CHROME_PATH || undefined;
  try {
    const context = await chromium.launchPersistentContext(profile, {
      executablePath, channel: executablePath ? undefined : "chrome", headless: false,
      serviceWorkers: "block", acceptDownloads: true,
      extraHTTPHeaders: { "X-ToolDrawer-Probe": "audit", "X-ToolDrawer-QA-Run": run },
    });
    const timer = setTimeout(() => context.close().catch(() => {}), timeout);
    try {
      await exercise(context, origin, manifest, plan,
        row => console.log(JSON.stringify({ qa_run: run, ...row })));
    } finally {
      clearTimeout(timer);
      await context.close();
    }
  } finally {
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  }
}

if (isMain(import.meta)) {
  const { base, run } = readArgs(null, import.meta, { base: { type: "string" }, run: { type: "boolean" } });
  let origin;
  try { if (base || run) origin = localOrigin(base); }
  catch { refuse("Specify the loopback relay origin.", import.meta); }
  const manifest = JSON.parse(await readFile(new URL("../public/flux/manifest.json", import.meta.url)));
  const pins = Object.values(manifest.files);
  const plan = { total: pins.reduce((n, pin) => n + pin.bytes, 0),
    parts: pins.reduce((n, pin) => n + pin.parts.length, 0), pause };
  console.log(JSON.stringify({ stage: "plan", ...plan }));
  if (run) {
    try { await launch(origin, manifest, plan); }
    catch (error) {
      // Playwright errors can contain field values and URLs.
      const stage = ["disk", "inspect", "cold", "resume", "repeat"].includes(error.message)
        ? error.message : "browser";
      console.error(JSON.stringify({ failed: stage }));
      process.exitCode = 1;
    }
  }
}
