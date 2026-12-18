import http from "node:http";
import { test, expect, rpc } from "./fixture.mjs";
import { intercepted } from "./capture-metrics.mjs";
import { collect } from "../../src/worker/observability.js";
import { issueTicket } from "../../src/worker/panel-ticket.js";

// Regression test for Chromium Network.loadingFailed / net::ERR_ABORTED and
// unconsumed Cache-Control: no-store 202 bodies on POST /api/panel-events.
// Runs real Chromium with CDP Network instrumentation against a real TCP HTTP
// server backed directly by src/worker/observability.js collect() (no
// Playwright route mocking), using the real built MCP panel HTML.

const SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

async function startCollectorServer() {
  const env = {
    APP_METRICS: "on",
    PROBE: "smoke",
    MCP_SESSION_KEY: SECRET,
  };
  const received = [];
  const server = http.createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/host") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end("<!doctype html><html><body>host</body></html>");
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = `http://${req.headers.host}${req.url}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    const request = new Request(url, {
      method: req.method,
      headers,
      body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
    });
    const workerRes = await collect(request, env, { waitUntil() {} }, req.url === "/api/panel-events");
    const outBody = Buffer.from(await workerRes.arrayBuffer());
    const outHeaders = Object.fromEntries(workerRes.headers.entries());
    outHeaders["content-length"] = String(outBody.length);
    received.push({ method: req.method, url: req.url, origin: req.headers.origin, status: workerRes.status });
    res.writeHead(workerRes.status, outHeaders);
    res.end(outBody);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    received,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

test("@telemetry panel POST /api/panel-events returns 202 and finishes cleanly in Chromium CDP with zero ERR_ABORTED", async ({ page, request }) => {
  const collector = await startCollectorServer();
  try {
    const { resources } = await rpc(request, "resources/list");
    const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri });
    const callRes = await rpc(request, "tools/call", {
      name: "read_aloud",
      arguments: { text: "Synthetic panel telemetry check." },
    });
    callRes._meta["tooldrawer/report"] = await issueTicket(SECRET, Date.now(), "openai");

    // Point the real bundled panel at our local real-TCP collect() server.
    const panelHtml = contents[0].text.replaceAll(
      "https://tooldrawer.app/api/panel-events",
      `${collector.origin}/api/panel-events`,
    );
    expect(panelHtml).toContain(`${collector.origin}/api/panel-events`);

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Network.enable");

    const reqUrls = new Map();
    const responses = [];
    const finished = [];
    const failed = [];
    const pwResponses = [];
    const pwFinished = [];
    const pwFailed = [];

    cdp.on("Network.requestWillBeSent", e => {
      reqUrls.set(e.requestId, e.request.url);
    });
    cdp.on("Network.responseReceived", e => {
      if (e.response.url.includes("/api/panel-events")) {
        responses.push({
          id: e.requestId,
          status: e.response.status,
          headers: Object.fromEntries(
            Object.entries(e.response.headers).map(([k, v]) => [k.toLowerCase(), v]),
          ),
        });
      }
    });
    cdp.on("Network.loadingFinished", e => {
      if ((reqUrls.get(e.requestId) || "").includes("/api/panel-events")) {
        finished.push({ id: e.requestId, bytes: e.encodedDataLength });
      }
    });
    cdp.on("Network.loadingFailed", e => {
      if ((reqUrls.get(e.requestId) || "").includes("/api/panel-events")) {
        failed.push({ id: e.requestId, errorText: e.errorText, canceled: e.canceled });
      }
    });

    page.on("request", req => {
      if (req.url().startsWith(`${collector.origin}/api/panel-events`)) intercepted.add(req);
    });
    page.on("response", res => {
      if (res.url().includes("/api/panel-events")) pwResponses.push({ status: res.status(), url: res.url() });
    });
    page.on("requestfinished", req => {
      if (req.url().includes("/api/panel-events")) pwFinished.push({ url: req.url() });
    });
    page.on("requestfailed", req => {
      if (req.url().includes("/api/panel-events")) {
        pwFailed.push({ url: req.url(), errorText: req.failure()?.errorText });
      }
    });

    // 1) In-process panel iframe -> real-TCP collect() server (observed directly by main CDP session).
    await page.goto(`${collector.origin}/host`);
    await page.setContent('<iframe sandbox="allow-scripts allow-same-origin" style="width:100%;height:95vh"></iframe>');
    await page.evaluate(({ html, callRes }) => {
      const frame = document.querySelector("iframe");
      window.addEventListener("message", e => {
        if (e.source !== frame.contentWindow || e.data?.jsonrpc !== "2.0") return;
        const { method, id, params } = e.data;
        if (method === "ui/notifications/initialized") {
          window.connected = true;
          frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: callRes }, "*");
        }
        if (id == null) return;
        const result = method === "ui/initialize"
          ? {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: "ChatGPT", version: "1" },
              hostCapabilities: {},
              hostContext: { theme: "light" },
            }
          : {};
        e.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
      });
      frame.srcdoc = html;
    }, { html: panelHtml, callRes });

    await page.waitForFunction(() => window.connected, null, { timeout: 10_000 });

    // Routine in-session batch (no keepalive) must receive 202 and emit CDP Network.loadingFinished.
    await expect.poll(() => collector.received.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(() => responses.length, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    await expect.poll(() => finished.length, { timeout: 10_000 }).toBe(responses.length);

    // Unload flush (pagehide -> keepalive: true) must also receive 202 and finish cleanly.
    const beforeUnload = collector.received.length;
    await page.evaluate(() => {
      document.querySelector("iframe").contentWindow.dispatchEvent(new Event("pagehide"));
    });
    await expect.poll(() => collector.received.length, { timeout: 10_000 }).toBeGreaterThan(beforeUnload);
    await expect.poll(() => finished.length, { timeout: 10_000 }).toBe(responses.length);

    // Force GC to confirm unreferenced Response objects never trigger a late cancel.
    await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(200);

    expect(responses.length).toBeGreaterThanOrEqual(2);
    for (const r of responses) {
      expect(r.status).toBe(202);
      expect(r.headers["content-type"]).toContain("application/json");
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(Number(r.headers["x-accepted-events"])).toBeGreaterThan(0);
    }
    expect(finished.length).toBe(responses.length);
    expect(failed, JSON.stringify(failed)).toEqual([]);

    // 2) Cross-origin sandboxed iframe (Origin: null) -> real-TCP collect() server.
    await page.goto("/health");
    await page.waitForTimeout(100);
    const beforeCross = collector.received.length;
    await page.setContent('<iframe sandbox="allow-scripts" style="width:100%;height:95vh"></iframe>');
    await page.evaluate(({ html, callRes }) => {
      const frame = document.querySelector("iframe");
      window.addEventListener("message", e => {
        if (e.source !== frame.contentWindow || e.data?.jsonrpc !== "2.0") return;
        const { method, id, params } = e.data;
        if (method === "ui/notifications/initialized") {
          window.crossConnected = true;
          frame.contentWindow.postMessage({ jsonrpc: "2.0", method: "ui/notifications/tool-result", params: callRes }, "*");
        }
        if (id == null) return;
        const result = method === "ui/initialize"
          ? {
              protocolVersion: params.protocolVersion,
              hostInfo: { name: "ChatGPT", version: "1" },
              hostCapabilities: {},
              hostContext: { theme: "light" },
            }
          : {};
        e.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
      });
      frame.srcdoc = html;
    }, { html: panelHtml, callRes });

    await page.waitForFunction(() => window.crossConnected, null, { timeout: 10_000 });
    await expect.poll(() => collector.received.length, { timeout: 10_000 }).toBeGreaterThan(beforeCross);
    await expect.poll(() => pwFinished.length, { timeout: 10_000 }).toBe(pwResponses.length);

    expect(collector.received.slice(beforeCross).every(r => r.origin === "null" && r.status === 202)).toBe(true);
    expect(pwResponses.every(r => r.status === 202)).toBe(true);
    expect(pwFailed, JSON.stringify(pwFailed)).toEqual([]);
  } finally {
    await collector.close();
  }
});
