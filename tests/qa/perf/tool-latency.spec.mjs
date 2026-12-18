// Opt-in latency pass for the file and workflow tools. Run with
//   QA_TOOL_LATENCY=1 npx playwright test --config=tests/qa/perf/latency.config.mjs tool-latency
// QA_LATENCY_EMBEDDED=1 opens each tool in a simulated chat host and adds a return visit.
// QA_LATENCY_TOOLS=a,b limits the tools, including ones the default pass skips.
// QA_LATENCY_THINK=ms waits between opening a tool and choosing the sample,
// like a person finding a file.
// Remote libraries and weights are replayed from dist/perf-net so network
// speed does not mask local work. Results go to dist/perf-tools/<label>.json.
import { test, expect, rpc, localMedia } from "../fixture.mjs";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { DRAWERS } from "../../../src/tools/drawers.js";

const enabled = process.env.QA_TOOL_LATENCY === "1";
const skip = new Set(["audiobook", "listening-queue", "caption", "clip", "bleep", "speaker-turns"]);
const only = process.env.QA_LATENCY_TOOLS?.split(",").filter(Boolean);
const ids = DRAWERS.map(d => d.id).filter(id => only ? only.includes(id) : !skip.has(id));
const think = Number(process.env.QA_LATENCY_THINK || 0);
const repeats = Number(process.env.QA_LATENCY_REPEATS || 1);
const label = process.env.QA_LATENCY_LABEL || "run";
const store = "dist/perf-net/";
const out = "dist/perf-tools/";

const key = url => createHash("sha256").update(url).digest("hex");
let loopback;
async function replay(route) {
  const request = route.request();
  const url = request.url();
  if (request.method() !== "GET" || /^https?:\/\/127\.0\.0\.1/.test(url)) return route.fallback();
  if (/^https:\/\/tooldrawer\.app\//.test(url)) return route.fallback();
  const name = key(url);
  if (process.env.QA_LATENCY_DEBUG) console.log("route", url);
  if (!existsSync(store + name + ".bin")) {
    // Keep library redirects, which set module base URLs. Follow signed weight redirects.
    const response = await fetch(url, { redirect: /jsdelivr/.test(url) ? "manual" : "follow" });
    const location = response.headers.get("location");
    if (!response.ok && !location) return route.fallback();
    const body = Buffer.from(await response.arrayBuffer());
    writeFileSync(store + name + ".bin", location ? Buffer.alloc(0) : body);
    writeFileSync(store + name + ".json", JSON.stringify({ url, type: response.headers.get("content-type"),
      status: response.status, location: location && new URL(location, url).href }));
  }
  const { type, status, location } = JSON.parse(readFileSync(store + name + ".json", "utf8"));
  const headers = { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin",
    "content-type": type || "application/octet-stream" };
  if (location) return route.fulfill({ status, headers: { ...headers, location } });
  const size = statSync(store + name + ".bin").size;
  // Large weights go through a loopback server rather than the debugger pipe.
  // Scripts stay at their original URL so relative imports keep working.
  if (size > 8e6 && !/javascript|wasm/.test(type || ""))
    return route.fulfill({ status: 302, headers: { ...headers, location: loopback + "/" + name } });
  return route.fulfill({ status: 200, headers, body: readFileSync(store + name + ".bin") });
}

// Follow-up actions that run the tool's model after the sample opens.
const click = name => async panel => panel.getByRole("button", { name, exact: true }).first().click();
const search = term => [async panel => {
  await panel.locator(".wf-input").fill(term);
  await panel.getByRole("button", { name: "Search", exact: true }).click();
}, click("Related wording")];
const steps = {
  erase: [async (panel, page) => {
    const box = await panel.locator("canvas.brush").boundingBox();
    await page.mouse.move(box.x + box.width * 0.4, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 6 });
    await page.mouse.up();
    await panel.getByRole("button", { name: "Erase", exact: true }).click();
  }],
  compare: [click("Compare versions")],
  "client-check": [click("Check names")],
  "fit-thread": [click("Find excerpts")],
  cluster: [click("Group notes")],
  "find-source": search("installation"),
  "find-screenshot": search("lemon"),
  "compare-estimates": [click("Related wording")],
  grab: [click("Select here")],
  handwriting: [click("Read line")],
  whiteboard: [click("Straighten")],
  "support-ticket": [click("Build report")],
};
// Time in the tool's own frame, from the button click to the next frame in
// which the work is finished. Playwright's retrying assertions poll too coarsely.
async function arm(frame) {
  await frame.evaluate(() => {
    window.__clicked = null;
    document.addEventListener("click", e => {
      if (e.target.closest?.("button")) window.__clicked ??= performance.now();
    }, { capture: true });
  });
}
async function settled(frame, id, output) {
  const handle = await frame.waitForFunction(([id, output]) => {
    const panel = document.querySelector('[data-panel="' + id + '"]');
    const busy = !panel?.querySelector("progress")?.hidden;
    if (busy || window.__clicked == null || (output && !panel.querySelector(".output")?.childElementCount)) return false;
    return performance.now() - window.__clicked;
  }, [id, output], { polling: "raf", timeout: 300_000 });
  return Math.round(await handle.jsonValue());
}
async function runSteps(id, panel, page, frame) {
  const timed = [];
  for (const step of steps[id] || []) {
    await arm(frame);
    await step(panel, page);
    timed.push(await settled(frame, id, false));
  }
  return timed;
}
const median = list => list.length ? [...list].sort((a, b) => a - b)[list.length >> 1] : undefined;

// A minimal simulated chat host, as in embedded.spec.mjs, that accepts downloads.
async function connect(page, request) {
  const { resources } = await rpc(request, "resources/list", {});
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
  await page.goto("/health");
  await page.route("**/*", route => localMedia(route, { examples: true }) ?? route.fallback());
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    window.downloads = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") {
        window.received = performance.timeOrigin + performance.now();
        window.downloads.push(params.contents);
      }
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 8000 });
}

test.describe("tool latency", () => {
  test.skip(!enabled, "Set QA_TOOL_LATENCY=1");
  test.describe.configure({ mode: "default" });
  const results = {};
  let server;
  test.beforeAll(async () => {
    mkdirSync(store, { recursive: true });
    mkdirSync(out, { recursive: true });
    server = createServer((req, res) => {
      const path = store + req.url.slice(1) + ".bin";
      if (!/^\/[0-9a-f]{64}$/.test(req.url) || !existsSync(path)) return res.writeHead(404).end();
      const { type } = JSON.parse(readFileSync(store + req.url.slice(1) + ".json", "utf8"));
      res.writeHead(200, { "content-length": statSync(path).size, "content-type": type || "application/octet-stream",
        "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" });
      createReadStream(path).pipe(res);
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    loopback = "http://127.0.0.1:" + server.address().port;
  });
  test.afterAll(async () => {
    server?.close();
    const file = out + label + ".json";
    const previous = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    writeFileSync(file, JSON.stringify({ ...previous, ...results }, null, 2));
  });

  for (const id of ids)
    test("latency " + id, async ({ page, request }) => {
      test.setTimeout(400_000);
      await page.context().route(/^https:\/\//, replay);
      if (process.env.QA_LATENCY_DEBUG) {
        page.on("requestfailed", r => console.log("failed", r.url(), r.failure()?.errorText));
        page.on("console", m => console.log("console", m.text()));
        page.on("worker", w => w.on("console", m => console.log("worker", m.text())));
      }
      await page.setViewportSize({ width: 390, height: 844 });
      const embedded = process.env.QA_LATENCY_EMBEDDED === "1";
      const root = embedded ? page.frameLocator("iframe") : page;
      const panel = root.locator('[data-panel="' + id + '"]');
      const sample = panel.getByText("Try a sample", { exact: true });
      const frame = () => embedded ? page.frames().find(f => f.parentFrame()) : page.mainFrame();
      const row = { result: [], warm: [] };
      const open = async () => {
        if (!embedded) {
          const nav = Date.now();
          await page.goto("/" + id);
          await sample.waitFor();
          return Date.now() - nav;
        }
        await connect(page, request);
        const result = await rpc(request, "tools/call", { name: id.replaceAll("-", "_"), arguments: {} });
        // From the host delivering the result to a usable picker in the panel.
        await frame().evaluate(() => { window.__opened = new Promise(resolve => {
          addEventListener("message", e => {
            if (e.data?.method !== "ui/notifications/tool-result") return;
            const t = performance.now();
            const poll = () => {
              const pick = document.querySelector("main:not([hidden]) .studio .pick");
              if (pick?.offsetParent && !pick.closest("[inert]")) resolve(performance.now() - t);
              else requestAnimationFrame(poll);
            };
            poll();
          });
        }); });
        await page.evaluate(params => document.querySelector("iframe").contentWindow.postMessage({
          jsonrpc: "2.0", method: "ui/notifications/tool-result", params }, "*"), result);
        await sample.waitFor();
        return Math.round(await frame().evaluate(() => window.__opened));
      };
      const exported = async (click) => {
        if (!embedded) {
          const pending = page.waitForEvent("download", { timeout: 120_000 });
          const t = Date.now();
          await click();
          const file = await pending.catch(() => null);
          return file && { ms: Date.now() - t, name: file.suggestedFilename(), bytes: await readFile(await file.path()) };
        }
        const before = await page.evaluate(() => window.downloads.length);
        await click();
        // The consent click is the person's time, not the tool's. Time from
        // that click to the host receiving the file, on the shared epoch clock.
        await frame().evaluate(() => document.addEventListener("click", () => {
          window.__consent = performance.timeOrigin + performance.now();
        }, { capture: true, once: true }));
        await root.getByRole("button", { name: "Save via chat app" }).click();
        await page.waitForFunction(n => window.downloads.length > n, before, { timeout: 120_000 });
        const resource = await page.evaluate(() => window.downloads.at(-1)[0].resource);
        const ms = await page.evaluate(() => window.received) - await frame().evaluate(() => window.__consent);
        return { ms: Math.round(ms), name: resource.uri.split("/").pop(),
          bytes: Buffer.from(resource.blob ?? resource.text ?? "", resource.blob ? "base64" : "utf8") };
      };
      const runSample = async () => {
        await arm(frame());
        await sample.click();
        return settled(frame(), id, true);
      };
      row.open = await open();
      if (think) await page.waitForTimeout(think);
      row.result.push(await runSample());
      if (steps[id]) row.steps = await runSteps(id, panel, page, frame());
      row.note = (await panel.locator(".readout .note").textContent()) || undefined;
      row.output = createHash("sha256").update(await panel.locator(".output").innerText()).digest("hex").slice(0, 16);
      const save = panel.getByRole("button", { name: /^Save/ }).first();
      if (await save.isVisible().catch(() => false) && await save.isEnabled()) {
        const file = await exported(() => save.click()).catch(() => null);
        if (file) {
          row.export = file.ms;
          row.exportName = file.name;
          row.exportHash = createHash("sha256").update(file.bytes).digest("hex").slice(0, 16);
          row.exportBytes = file.bytes.length;
        }
      }
      const again = panel.getByRole("button", { name: "Start over" });
      for (let r = 0; r < repeats; r++) {
        if (!await again.isVisible().catch(() => false)) break;
        await again.click();
        await sample.waitFor();
        if (think) await page.waitForTimeout(think);
        row.warm.push(await runSample());
        if (steps[id]) (row.warmSteps ??= []).push(await runSteps(id, panel, page, frame()));
        (row.warmOutputs ??= []).push(createHash("sha256").update(await panel.locator(".output").innerText()).digest("hex").slice(0, 16));
      }
      row.warmMedian = median(row.warm);
      // A returning visit: a new panel in the same browser profile, with the
      // model files already in the HTTP cache and Cache Storage.
      if (embedded) {
        row.reopen = await open();
        if (think) await page.waitForTimeout(think);
        row.return = await runSample();
        if (steps[id]) row.returnSteps = await runSteps(id, panel, page, frame());
        row.returnOutput = createHash("sha256").update(await panel.locator(".output").innerText()).digest("hex").slice(0, 16);
        if (row.exportHash) {
          const file = await exported(() => save.click()).catch(() => null);
          row.returnExportHash = file && createHash("sha256").update(file.bytes).digest("hex").slice(0, 16);
        }
      }
      if (row.warmSteps) row.warmStepsMedian = row.warmSteps[0].map((_, i) => median(row.warmSteps.map(s => s[i])));
      results[id] = row;
      console.log(id, JSON.stringify(row));
    });
});
