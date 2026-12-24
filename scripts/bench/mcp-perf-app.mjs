// Browser half of the MCP performance harness. Loads the real MCP Apps HTML resource into an
// iframe inside a simulated host (same JSON-RPC handshake the embedded QA spec uses), delivers
// each tool's real tools/call result as a host would, and measures boot cost.
import { chromium } from "playwright";
import { existsSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { loadWorker, rpcRequest, ENV, ENDPOINTS, median } from "./mcp-perf-server.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const HOST = "https://host.test/";
const ART = /^\/art\/(?:(?:grid\/)?[a-z0-9-]+\.webp|flat\/[a-z0-9-]+\.svg)$/;
const EXAMPLES = /^\/examples\/(?:speech\/v1\/|voices\/(?:names\/)?)?[a-z0-9_-]+\.[a-z0-9]+$/;
const SETTLE_MS = 120; // quiet window after the ready signal, to catch late work

export async function launch() {
  const args = ["--mute-audio", "--use-fake-device-for-media-stream", "--disable-background-timer-throttling"];
  try { return await chromium.launch({ channel: "chrome", args }); } catch { return await chromium.launch({ args }); }
}

async function rpc(worker, path, method, params) {
  const r = await worker.fetch(rpcRequest(path, method, params), ENV, { waitUntil() {} });
  return (await r.json()).result;
}

// One case per (endpoint, tool call). `default` has no tool result at all.
export async function buildAppCases(worker) {
  const cases = [];
  for (const path of ENDPOINTS) {
    const { resources: [{ uri }] } = await rpc(worker, path, "resources/list", {});
    const { contents: [{ text: html }] } = await rpc(worker, path, "resources/read", { uri });
    const app = path === "/mcp" ? "app" : "directory";
    const { tools } = await rpc(worker, path, "tools/list", {});
    cases.push({ app, path, id: "default", html, htmlBytes: Buffer.byteLength(html) });
    for (const tool of tools) {
      if (tool.name === "find_tool") continue;
      const props = tool.inputSchema?.properties || {};
      const required = tool.inputSchema?.required || [];
      let args = {};
      if (tool.name === "open_tool") args = { tool_id: "home" };
      else if (required.includes("text")) args = { text: "The red kite flew home. Everyone waved." };
      const result = await rpc(worker, path, "tools/call", { name: tool.name, arguments: args });
      if (!result || result.isError) continue;
      cases.push({ app, path, id: tool.name, html, htmlBytes: Buffer.byteLength(html), args, result, tab: result.structuredContent?.tab, hasText: "text" in props });
    }
  }
  return cases;
}

// Runs inside every frame before page scripts: record long tasks and paint timings.
function initScript() {
  if (window === window.top) return;
  window.__perf = { long: [], fcp: null };
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) window.__perf.long.push({ start: e.startTime, duration: e.duration });
    }).observe({ type: "longtask", buffered: true });
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) if (e.name === "first-contentful-paint") window.__perf.fcp = e.startTime;
    }).observe({ type: "paint", buffered: true });
  } catch {}
}

// Host side. Returns once the tool panel is visible, or null on timeout.
async function hostRun({ html, tab, args, result, settle }) {
  const frame = document.createElement("iframe");
  frame.style.cssText = "display:block;width:390px;height:844px;border:0";
  const log = { initialized: null, methods: [] };
  let sent = false;
  const reply = (source, id, res) => source.postMessage({ jsonrpc: "2.0", id, result: res }, "*");
  window.addEventListener("message", event => {
    if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
    const { method, params, id } = event.data;
    log.methods.push(method);
    if (method === "ui/notifications/initialized" && !sent) {
      sent = true;
      log.initialized = performance.now() - t0;
      if (result) {
        const w = frame.contentWindow;
        w.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-input", params: { arguments: args || {} } }, "*");
        w.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*");
        log.delivered = performance.now() - t0;
      }
    }
    if (id == null) return;
    reply(event.source, id, method === "ui/initialize" ? {
      protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
      hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
    } : {});
  });
  const t0 = performance.now();
  frame.srcdoc = html;
  document.body.append(frame);
  const visible = el => {
    if (!el || el.hidden) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
  };
  // Ready = host handshake done, the result (if any) delivered and given two frames to
  // apply, and the tool's own panel is the only visible one, with rendered content.
  let framesSince = 0, textAt = null;
  const needle = (args?.text || "").slice(0, 12);
  const ready = () => {
    const doc = frame.contentDocument;
    if (!doc || doc.readyState === "loading" || !doc.body || log.initialized == null) return false;
    const shown = [...doc.querySelectorAll("main[data-panel]:not([hidden])")];
    const panel = tab ? doc.querySelector(`main[data-panel="${tab}"]`) : shown[0];
    if (needle && textAt == null && panel) {
      const fields = [...panel.querySelectorAll("textarea,input")].some(e => e.value.includes(needle));
      if (fields || panel.textContent.includes(needle)) textAt = performance.now() - t0;
    }
    if (result && log.delivered == null) return false;
    return visible(panel) && panel.children.length > 0 && shown.length === 1 && shown[0] === panel && framesSince >= (result ? 2 : 0);
  };
  const readyAt = await new Promise(resolve => {
    const deadline = t0 + 20000;
    const tick = now => {
      if (log.delivered != null) framesSince++;
      if (ready()) return resolve(now - t0);
      if (now > deadline) return resolve(null);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const doc = frame.contentDocument;
  const info = readyAt == null ? { visiblePanels: [...(doc?.querySelectorAll("main[data-panel]:not([hidden])") || [])].map(p => p.dataset.panel) } : {};
  await new Promise(r => setTimeout(r, settle));
  const perf = frame.contentWindow.__perf || { long: [], fcp: null };
  const nav = frame.contentWindow.performance.getEntriesByType("navigation")[0];
  return {
    readyMs: readyAt, initializedMs: log.initialized, deliveredMs: log.delivered ?? null, textMs: textAt,
    resultToReadyMs: readyAt != null && log.delivered != null ? readyAt - log.delivered : null, fcpMs: perf.fcp,
    domContentLoadedMs: nav ? nav.domContentLoadedEventEnd : null,
    longTaskMs: perf.long.reduce((a, e) => a + e.duration, 0), longTasks: perf.long.length,
    blockingMs: perf.long.reduce((a, e) => a + Math.max(0, e.duration - 50), 0),
    longTaskMax: perf.long.reduce((a, e) => Math.max(a, e.duration), 0),
    ...info,
  };
}

export async function runOnce(browser, c, rate, { settle = SETTLE_MS } = {}) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, serviceWorkers: "block" });
  const page = await context.newPage();
  const net = { reqs: 0, bytes: 0, blocked: 0, origins: {} };
  try {
    await page.addInitScript(initScript);
    await page.route("**/*", route => {
      const url = new URL(route.request().url());
      if (url.href === HOST) return route.fulfill({ contentType: "text/html", body: "<!doctype html><meta name=viewport content='width=device-width,initial-scale=1'><body style='margin:0'>" });
      if (url.origin === "https://tooldrawer.app" && (ART.test(url.pathname) || EXAMPLES.test(url.pathname))) {
        const path = ROOT + "public" + url.pathname;
        if (existsSync(path)) {
          net.reqs++; net.bytes += statSync(path).size; net.origins[url.origin] = (net.origins[url.origin] || 0) + 1;
          return route.fulfill({ path, headers: { "access-control-allow-origin": "*", "cross-origin-resource-policy": "cross-origin" } });
        }
      }
      // Model weights, CDN libraries and vendors are blocked: boot cost only, no downloads.
      net.reqs++; net.blocked++; net.origins[url.origin] = (net.origins[url.origin] || 0) + 1;
      return route.abort();
    });
    await page.goto(HOST);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    if (rate > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate });
    const out = await page.evaluate(hostRun, { html: c.html, tab: c.tab, args: c.args, result: c.result, settle });
    await cdp.send("HeapProfiler.enable");
    await cdp.send("HeapProfiler.collectGarbage");
    const { metrics } = await cdp.send("Performance.getMetrics");
    const m = Object.fromEntries(metrics.map(x => [x.name, x.value]));
    return { ...out, heapMB: m.JSHeapUsedSize / 1048576, heapTotalMB: m.JSHeapTotalSize / 1048576, nodes: m.Nodes, reqs: net.reqs, reqBytes: net.bytes, blocked: net.blocked, origins: net.origins };
  } finally {
    await context.close();
  }
}

const FIELDS = ["fcpMs", "readyMs", "resultToReadyMs", "textMs", "initializedMs", "domContentLoadedMs", "longTaskMs", "blockingMs", "longTasks", "heapMB", "nodes", "reqs", "reqBytes", "blocked"];

export function summarize(runs) {
  const out = { runs: runs.length };
  for (const f of FIELDS) {
    const xs = runs.map(r => r[f]).filter(x => typeof x === "number" && Number.isFinite(x));
    out[f] = xs.length ? Math.round(median(xs) * 100) / 100 : null;
  }
  const failed = runs.filter(r => r.readyMs == null).length;
  if (failed) out.notReady = failed;
  out.origins = runs[0]?.origins;
  return out;
}

export async function measureApps(cases, { runs = 3, rates = [1, 4], log = () => {} } = {}) {
  const browser = await launch();
  const out = {};
  try {
    // Warm the browser once (first renderer start is not part of any case).
    await runOnce(browser, cases[0], 1, { settle: 50 });
    for (const rate of rates) {
      for (const c of cases) {
        const samples = [];
        for (let i = 0; i < runs; i++) samples.push(await runOnce(browser, c, rate));
        const key = `${c.app}|${c.id}`;
        (out[key] ||= { htmlBytes: c.htmlBytes, tab: c.tab ?? null })[rate + "x"] = summarize(samples);
        log(`${key} ${rate}x`, out[key][rate + "x"]);
      }
    }
  } finally {
    await browser.close();
  }
  return out;
}

export { loadWorker };
