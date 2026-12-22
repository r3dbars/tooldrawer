// Failures that used to vanish or look like a stall, injected in real Chrome:
// a prewarm whose cached model cannot start, a model cache write over quota,
// a card the host app closes mid-run, and a lost WebGPU device. Every report
// is captured locally and checked with the real collector validation.
import { test, expect, rpc } from "./fixture.mjs";
import { stripUnsafeFields, validEvent } from "../../src/worker/observability.js";
import { issueTicket } from "../../src/worker/panel-ticket.js";
import { intercepted } from "./capture-metrics.mjs";
import { createRuntime } from "../../src/tools/engine-runtime.js";
import { webUpscaler } from "../../src/tools/real-upscale.js";

const UPSCALE = webUpscaler.url;

async function capture(page) {
  const events = [], posts = [];
  await page.route(/\/api\/(panel-)?events$/, async route => {
    const req = route.request();
    if (req.method() === "POST") {
      intercepted.add(req);
      const body = JSON.parse(req.postData());
      posts.push({ url: req.url(), ticket: body.ticket, events: body.events ?? body });
      events.push(...[].concat(body.events ?? body));
    }
    await route.fulfill({ status: 202, headers: { "access-control-allow-origin": "*" }, contentType: "application/json", body: "{}" });
  });
  return { events, posts };
}
const named = (events, ev, tool) => events.filter(e => e.event === ev && (!tool || e.tool === tool));
function accepted(events) {
  for (const e of events) {
    const copy = stripUnsafeFields(JSON.parse(JSON.stringify(e)));
    expect(copy, "nothing stripped").toEqual(e);
    expect(validEvent(copy), JSON.stringify(e)).toBe(true);
  }
}

test("@telemetry @upscale a prewarm whose cached model cannot start is reported at its stage, and the job fails fast with the same cause", async ({ page }) => {
  const { events } = await capture(page);
  // On the CPU path. A GPU that cannot start falls back to it (upscale-gpu.spec.mjs).
  await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "gpu", { configurable: true, get: () => undefined }));
  await page.goto("/health");
  // The saved model is good, and this browser's runtime cannot start it. (A
  // damaged copy never reaches a session: model-recovery.spec.mjs.)
  await page.evaluate(async url => {
    const cache = await caches.open("tooldrawer-compact-v1");
    await cache.put(url, await fetch(url));
  }, UPSCALE);
  await page.context().route(/onnxruntime-web@[\d.]+\/dist\/ort\.wasm\.min\.mjs$/, route => route.fulfill({
    contentType: "text/javascript", headers: { "access-control-allow-origin": "*" },
    body: `export const env = { wasm: {} };
      export const InferenceSession = { create: async () => { throw Error("Can't create a session. ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc"); } };`,
  }));
  await page.goto("/upscale");
  // Choosing a photo gets a saved model ready (early-load.spec.mjs).
  const picker = page.waitForEvent("filechooser");
  await page.locator('main[data-panel="upscale"] .pick').click();
  await picker;
  await expect.poll(() => named(events, "model_load", "upscale").map(e => e.action), { timeout: 60_000 }).toContain("failed");
  const load = named(events, "model_load", "upscale");
  expect(load.map(e => e.action)).toEqual(["start", "fetch_start", "failed"]);
  expect(load[2]).toMatchObject({ model_id: "upscale", backend: "wasm", runtime: "ort-1-23-2" });
  const prewarm = named(events, "error", "upscale");
  expect(prewarm).toHaveLength(1);
  expect(prewarm[0]).toMatchObject({ action: "model_session", fallback: true, model_id: "upscale", load: load[0].load });
  expect(prewarm[0].err_code).not.toBe("unknown");
  // Before: the prepared worker kept the broken session and a job waited out
  // the 120-second stall timer. Now the job starts a fresh worker and fails
  // at once at the named stage.
  const began = Date.now();
  await page.getByRole("button", { name: "Try a sample" }).click();
  await expect.poll(() => named(events, "run_finished", "upscale").map(e => e.action), { timeout: 60_000 }).toEqual(["failed"]);
  expect(Date.now() - began).toBeLessThan(60_000);
  const job = named(events, "error", "upscale").filter(e => !e.fallback);
  expect(job.map(e => [e.action, e.err_code])).toEqual([["model_session", prewarm[0].err_code]]);
  expect(named(events, "error").some(e => e.err_code === "stalled")).toBe(false);
  accepted(events);
});

test("@telemetry @upscale a model cache write over quota is a model_cache recovery and the run still finishes", async ({ page, baseURL }) => {
  const { events } = await capture(page);
  await page.goto("/health");
  // A full disk for this origin: every Cache Storage write fails with QuotaExceededError.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Storage.overrideQuotaForOrigin", { origin: new URL(baseURL).origin, quotaSize: 1 });
  expect(await page.evaluate(async () => {
    try { await (await caches.open("probe")).put("/probe", new Response("x".repeat(4096))); return "stored"; } catch (e) { return e.name; }
  })).toBe("QuotaExceededError");
  await page.goto("/upscale");
  await page.getByRole("button", { name: "Try a sample" }).click();
  // The upscaler finishes its first step (the enlarged picture) as step_complete.
  await expect.poll(() => named(events, "run_finished", "upscale").map(e => e.action), { timeout: 120_000 }).toEqual(["step_complete"]);
  const cache = named(events, "error", "upscale").filter(e => e.action === "model_cache");
  expect(cache).toHaveLength(1);
  expect(cache[0]).toMatchObject({ err_code: "quota_exceeded", err_name: "QuotaExceededError", fallback: true, model_id: "upscale" });
  expect(named(events, "model_load", "upscale").map(e => e.action)).toContain("cache_miss");
  accepted(events);
});

test("@telemetry @embedded @transcribe a card the host closes mid-run sends run_closed at once, with no run note in web storage", async ({ page, request }) => {
  const { resources } = await rpc(request, "resources/list");
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  const result = await rpc(request, "tools/call", { name: "transcribe_audio", arguments: {} });
  result._meta = { ...result._meta, "tooldrawer/report": await issueTicket("ab".repeat(32), Date.now(), "openai") };
  await page.goto("/health");
  const { posts } = await capture(page);
  // Model downloads never answer, so the run stays mid-load.
  await page.route(/huggingface\.co|jsdelivr\.net|models\.tooldrawer\.app/, () => {});
  await page.setContent('<iframe style="width:100%;height:95vh;border:0"></iframe>');
  await page.evaluate(({ html, result }) => {
    const frame = document.querySelector("iframe");
    const send = message => frame.contentWindow.postMessage({ jsonrpc: "2.0", ...message }, "*");
    window.closeCard = () => send({ id: "close", method: "ui/resource-teardown", params: {} });
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      if (method === "ui/notifications/initialized") send({ method: "ui/notifications/tool-result", params: result });
      else if (method && id != null) send({ id, result: method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "ChatGPT", version: "1" }, hostCapabilities: {}, hostContext: {},
      } : {} });
      else if (!method && id === "close") window.cardClosed = true;
    });
    frame.srcdoc = html;
  }, { html: contents[0].text, result });
  const app = page.frameLocator("iframe");
  await app.locator("#tx-sampleBtn").click();
  const events = () => posts.flatMap(p => p.events);
  await expect.poll(() => named(events(), "run_started", "transcribe").length, { timeout: 30_000 }).toBe(1);
  const run = named(events(), "run_started", "transcribe")[0].run;
  const before = posts.length;
  await page.evaluate(() => window.closeCard());
  await page.waitForFunction(() => window.cardClosed, null, { timeout: 10_000 });
  await expect.poll(() => posts.slice(before).flatMap(p => p.events).filter(e => e.event === "run_closed").length).toBe(1);
  const closed = posts.slice(before).flatMap(p => p.events).find(e => e.event === "run_closed");
  expect(closed).toMatchObject({ run, tool: "transcribe", surface: "panel", basic: true, hidden: false });
  expect(["work", "load"]).toContain(closed.action);
  expect(posts.slice(before).every(p => p.ticket)).toBe(true);
  // Card reporting writes nothing to web storage: no run note survives for a later load.
  expect(await app.locator("html").evaluate(() => {
    try { return [...Object.keys(sessionStorage), ...Object.keys(localStorage)].filter(k => k.startsWith("td-")); } catch { return []; }
  })).toEqual([]);
  accepted(events());
});

test("@telemetry @webgpu a WebGPU device lost during inference fails the job at once at model_infer", async ({ page }) => {
  await page.goto("/health");
  test.skip(!(await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter()))), "This Chrome has no WebGPU adapter");
  // The shared engine's real runtime source in a real worker, with a stand-in
  // library that asks the real GPU for a device and then runs forever.
  const outcome = await page.evaluate(async source => {
    const lib = `({ env: {}, KokoroTTS: { async from_pretrained(id, options) {
      const adapter = await navigator.gpu.requestAdapter();
      self.qaDevice = await adapter.requestDevice();
      options.progress_callback({ status: "done", file: "onnx/model.onnx" });
      return { generate: () => new Promise(() => {}) };
    } } })`;
    const program = `const run = (${source.replace(/await import\((?:[^()]|\([^()]*\))*\)/g, "(" + lib + ")")})({"Kokoro-82M-v1.0-ONNX": {files: {"voices/af_heart.bin": {parts: [""]}}}}, null, (a) => a, null, {});
      self.onmessage = ({ data }) => {
        if (data === "lose") return self.qaDevice.destroy();
        run({ kind: "voice", gpu: true, input: { text: "Hello.", voice: "af_heart" } }, () => {}, () => true, () => {})
          .then(() => postMessage({ settled: "resolved" }), e => postMessage({ settled: "rejected", code: e.code, stage: e.stage }));
        const wait = () => self.qaDevice ? postMessage({ running: true }) : setTimeout(wait, 20);
        wait();
      };`;
    const worker = new Worker(URL.createObjectURL(new Blob([program], { type: "text/javascript" })), { type: "module" });
    return new Promise(resolve => {
      worker.onmessage = ({ data }) => {
        if (data.running) setTimeout(() => { window.lostAt = performance.now(); worker.postMessage("lose"); }, 200);
        else resolve({ ...data, ms: Math.round(performance.now() - window.lostAt) });
      };
      worker.postMessage("go");
    });
  }, createRuntime.toString());
  expect(outcome).toMatchObject({ settled: "rejected", code: "webgpu_device_lost", stage: "model_infer" });
  expect(outcome.ms).toBeLessThan(5_000);
});
