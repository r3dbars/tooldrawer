import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { diagnostics } from "../scripts/qa/flux-device.mjs";

const serve = diagnostics();
function request(url, method = "GET", host = "127.0.0.1:1234", handler = serve) {
  const res = {
    writeHead(status, headers) { this.status = status; this.headers = headers; return this; },
    end(body) { this.body = body; },
  };
  handler({ url, method, headers: { host }, socket: { localPort: 1234 } }, res);
  return res;
}

test("only the local diagnostic page and its scripts are served", () => {
  const page = request("/");
  assert.equal(page.status, 200);
  assert.match(page.headers["Content-Security-Policy"], /default-src 'none'/);
  assert.match(page.body, /src="\/check.js"/);
  for (const response of [request("/", "POST"), request("/", "GET", "example.com:1234"),
    request("/flux/engine.js"), request("/manifest.json"), request("/?private"), request("/../package.json")])
    assert.equal(response.status, 404);
});

test("real worker checks the fresh inventory, stops before graphics and strips numeric details", async () => {
  let result;
  const storage = {
    estimate: () => ({ usage: 1, quota: 15975635268 }),
    getDirectory() { throw Error("private detail"); },
  };
  const context = { navigator: { storage, locks: { request() {} } }, crypto: globalThis.crypto,
    OffscreenCanvas: class { getContext() {} convertToBlob() {} }, AbortController, setTimeout, clearTimeout, postMessage(value) { result = value; } };
  context.self = context;
  vm.runInNewContext(request("/probe.js").body, context);
  await context.onmessage({ data: true });
  assert.equal(result.code, "desktop");
  await context.onmessage({ data: false });
  assert.equal(result.code, "quota");
  storage.estimate = () => ({ usage: 0, quota: 20000000000 });
  await context.onmessage({ data: false });
  assert.equal(result.code, "opfs");
  assert.doesNotMatch(result.message, /private/);
  assert.deepEqual(Object.keys(result), ["code", "message"]);
});

test("explicit start, family-only reports, timeout cleanup and safe retry", () => {
  for (const [userAgent, os, browser] of [
    ["Windows NT 10.0 Chrome/123 Edg/123", "Windows", "Edge"],
    ["Windows NT 10.0 Chrome/123", "Windows", "Chromium"],
    ["Macintosh Version/20 Safari/123", "macOS", "Safari"],
    ["Macintosh Firefox/120", "macOS", "Firefox"],
    ["Macintosh Version/20 Safari/123 touch", "mobile", "Safari"],
  ]) {
    const button = {}, report = {}, status = {};
    let active, timeout;
    class Worker {
      constructor(path) { assert.equal(path, "/probe.js"); active = this; }
      postMessage(value) { this.input = value; }
      terminate() { this.stopped = true; }
    }
    vm.runInNewContext(request("/check.js").body, {
      Worker, navigator: { userAgent, platform: "MacIntel", maxTouchPoints: userAgent.endsWith("touch") ? 5 : 0 },
      document: { querySelector: key => ({ button, pre: report, "[role=status]": status })[key] },
      setTimeout(fn) { timeout = fn; }, clearTimeout() {},
    });
    assert.equal(active, undefined);
    button.onclick();
    assert.equal(active.input, os === "mobile");
    assert.equal(button.disabled, true);
    const first = active;
    timeout();
    assert.equal(first.stopped, true);
    assert.equal(button.disabled, false);
    assert.equal(JSON.parse(report.textContent).code, "worker");
    button.onclick();
    active.onmessage({ data: { code: "ok", message: "Passed", limit: 123456, device: "private" } });
    first.onmessage({ data: { code: "quota" } });
    assert.deepEqual(JSON.parse(report.textContent), { os, browser, size: 512, code: "ok" });
    assert.equal(status.textContent, "Passed");
    button.onclick();
    active.onmessage({ data: { code: "sensitive value" } });
    assert.equal(JSON.parse(report.textContent).code, "worker");
  }
});

test("Standard desktop preflight uses its own pinned inventory and labels the local report", async () => {
  const serveStandard = diagnostics(true);
  const read = url => request(url, "GET", "127.0.0.1:1234", serveStandard).body;
  assert.match(read("/"), /Standard 4\.04 GB/);
  let result, quota = 4e9;
  const storage = { estimate: () => ({ usage: 0, quota }), getDirectory() { throw Error(); } };
  const context = { navigator: { storage, locks: { request() {} } }, crypto: globalThis.crypto,
    OffscreenCanvas: class { getContext() {} convertToBlob() {} }, AbortController, setTimeout, clearTimeout,
    postMessage(data) { result = data; } };
  context.self = context;
  vm.runInNewContext(read("/probe.js"), context);
  await context.onmessage({ data: false });
  assert.equal(result.code, "quota");
  quota = 4.5e9;
  await context.onmessage({ data: false });
  assert.equal(result.code, "opfs");
  const button = {}, report = {}, status = {};
  vm.runInNewContext(read("/check.js"), {
    Worker: class { postMessage() { this.onmessage({ data: result }); } terminate() {} },
    navigator: { userAgent: "Windows NT Chrome/123" },
    document: { querySelector: key => ({ button, pre: report, "[role=status]": status })[key] },
    setTimeout, clearTimeout,
  });
  button.onclick();
  assert.deepEqual(JSON.parse(report.textContent),
    { os: "Windows", browser: "Chromium", size: 512, code: "opfs", model: "q4" });
});
