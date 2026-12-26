import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { EventEmitter } from "node:events";
import { checkTransferBudget, trackTransfers } from "../scripts/bench/transfers.mjs";
import { benchScores } from "../scripts/bench/scores.mjs";
import { checkBudgets, formatScorecard } from "../scripts/bench/scorecard.mjs";
import { BUDGETS } from "../scripts/loop/budgets.mjs";
import { fromBench } from "../scripts/loop/collect.mjs";

const LABEL_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/;
const ALLOWED_HOSTS = new Set(["mirror", "jsdelivr", "huggingface", "hf_cdn", "pythonhosted", "other"]);
const ALLOWED_STATUSES = new Set(["1xx", "200", "204", "206", "2xx", "304", "3xx", "4xx", "5xx", "unknown"]);
const ALLOWED_ENCODINGS = new Set(["br", "gzip", "zstd", "deflate", "identity", "other", "unknown"]);
const ALLOWED_EDGES = new Set(["cloudflare", "fastly", "cloudfront", "hf", "other", "unknown"]);
const ALLOWED_PROTOCOLS = new Set(["h1", "h2", "h3", "other", "unknown"]);
const ALLOWED_ATTRIBUTIONS = new Set([
  "paired", "redirect", "non_body", "service_worker", "zero_wire", "chunked",
  "missing_content_length", "malformed_content_length", "missing_headers", "unknown_status", "unavailable_size",
]);

const isArrayIndex = k => /^(?:0|[1-9]\d*)$/.test(k) && Number(k) < 0xffffffff;
const canonicalKeyOrder = keys => [
  ...keys.filter(isArrayIndex).sort((a, b) => Number(a) - Number(b)),
  ...keys.filter(k => !isArrayIndex(k)).sort(),
];
const sumField = (mapObj, field) => Object.values(mapObj).reduce((acc, b) => acc + b[field], 0);
const accountingOf = ({ transferDiagnostics: _diag, ...accounting }) => accounting;

function assertLeafTypes(node, path = "transferDiagnostics") {
  if (node === null) return;
  if (typeof node === "number") {
    assert.ok(Number.isSafeInteger(node) && !Object.is(node, -0), `${path} must be a safe non-negative-zero integer, got ${node}`);
    return;
  }
  assert.ok(typeof node === "object" && !Array.isArray(node), `${path} must only contain plain objects/integers/null`);
  for (const [k, v] of Object.entries(node)) assertLeafTypes(v, `${path}.${k}`);
}

function assertSortedClosedKeys(obj, allowlist, name) {
  const keys = Object.keys(obj);
  assert.deepEqual(keys, canonicalKeyOrder(keys), `${name} keys must be in canonical deterministic order`);
  for (const k of keys) {
    assert.match(k, LABEL_RE, `${name} key ${k} must match fixed label regex`);
    assert.ok(allowlist.has(k), `${name} contains unexpected category ${k}`);
  }
}

// Verify mathematical byte and request conservation across every diagnostic breakdown.
function assertDiagnosticsInvariants(result) {
  const d = result.transferDiagnostics;
  assert.ok(d && typeof d === "object", "transferDiagnostics must be present");
  assertLeafTypes(d);

  assertSortedClosedKeys(d.byHost, ALLOWED_HOSTS, "byHost");
  assertSortedClosedKeys(d.byStatus, ALLOWED_STATUSES, "byStatus");
  assertSortedClosedKeys(d.byEncoding, ALLOWED_ENCODINGS, "byEncoding");
  assertSortedClosedKeys(d.byEdge, ALLOWED_EDGES, "byEdge");
  assertSortedClosedKeys(d.byProtocol, ALLOWED_PROTOCOLS, "byProtocol");
  assertSortedClosedKeys(d.byAttribution, ALLOWED_ATTRIBUTIONS, "byAttribution");

  const expectedBytes = result.coldBytes ?? result.transferGaps.measuredBytes;
  assert.equal(d.requests, result.requests);
  assert.equal(d.finished + d.failed + d.pending, d.requests);
  assert.equal(d.failed, result.transferGaps?.failed ?? 0);
  assert.equal(d.pending, result.transferGaps?.pending ?? 0);
  assert.equal(d.unavailableSizes, result.transferGaps?.unavailable ?? 0);
  assert.ok(d.negativeBodySizes >= 0 && d.negativeBodySizes <= d.unavailableSizes);
  assert.ok(d.cancelled >= 0 && d.cancelled <= d.failed);
  assert.equal(d.pairedRequests + d.unpairedRequests, d.finished);
  assert.equal(d.responseBodyBytes, expectedBytes);
  assert.equal(d.pairedResponseBodyBytes + d.unpairedResponseBodyBytes, d.responseBodyBytes);
  if (d.pairedRequests > 0) {
    assert.equal(d.bodyMinusContentLengthBytes, d.pairedResponseBodyBytes - d.pairedContentLengthBytes);
    assert.equal(d.pairedContentLengthBytes + d.bodyMinusContentLengthBytes + d.unpairedResponseBodyBytes, d.responseBodyBytes);
  } else {
    assert.equal(d.pairedResponseBodyBytes, 0);
    assert.equal(d.pairedContentLengthBytes, 0);
    assert.equal(d.bodyMinusContentLengthBytes, null);
    assert.equal(d.unpairedResponseBodyBytes, d.responseBodyBytes);
  }

  const sharedFields = [
    "unavailableSizes", "responseBodyBytes", "responseHeadersBytes",
    "pairedRequests", "pairedResponseBodyBytes", "pairedContentLengthBytes", "unpairedResponseBodyBytes",
  ];
  for (const field of ["requests", "finished", "failed", "cancelled", "pending", ...sharedFields]) {
    assert.equal(sumField(d.byHost, field), d[field], `byHost.${field} conservation failed`);
  }
  for (const b of Object.values(d.byHost)) {
    assert.equal(b.finished + b.failed + b.pending, b.requests);
    assert.equal(b.pairedResponseBodyBytes + b.unpairedResponseBodyBytes, b.responseBodyBytes);
    assert.equal(b.bodyMinusContentLengthBytes, b.pairedRequests > 0 ? b.pairedResponseBodyBytes - b.pairedContentLengthBytes : null);
  }
  for (const dim of [d.byStatus, d.byEncoding, d.byEdge, d.byProtocol]) {
    assert.equal(sumField(dim, "requests"), d.finished);
    for (const field of sharedFields) assert.equal(sumField(dim, field), d[field]);
    for (const b of Object.values(dim)) {
      assert.equal(b.pairedResponseBodyBytes + b.unpairedResponseBodyBytes, b.responseBodyBytes);
      assert.equal(b.bodyMinusContentLengthBytes, b.pairedRequests > 0 ? b.pairedResponseBodyBytes - b.pairedContentLengthBytes : null);
    }
  }
  assert.equal(sumField(d.byAttribution, "requests"), d.finished);
  assert.equal(sumField(d.byAttribution, "responseBodyBytes"), d.responseBodyBytes);
  assert.equal(sumField(d.byAttribution, "responseHeadersBytes"), d.responseHeadersBytes);
  assert.equal(d.byAttribution.paired?.requests ?? 0, d.pairedRequests);
  assert.equal(d.byAttribution.paired?.responseBodyBytes ?? 0, d.pairedResponseBodyBytes);
  assert.equal(d.byAttribution.unavailable_size?.requests ?? 0, d.unavailableSizes);
  assert.equal(d.byAttribution.unavailable_size?.responseBodyBytes ?? 0, 0);
}

const mockRes = (status, headers, extra = {}) => async () => ({
  status: () => status,
  ...(headers !== undefined && { allHeaders: async () => headers }),
  ...extra,
});

function setup(options) {
  const events = new EventEmitter();
  const tracker = trackTransfers(events, options);
  function begin(bytes, protocol = "https", opts = {}) {
    const url = opts.url ?? `${protocol}://${opts.host ?? "example.org"}/model.bin`;
    let sizeCalls = 0;
    const req = {
      url: () => url,
      sizes: async () => {
        sizeCalls++;
        const responseBodySize = await bytes;
        return opts.sizes ? opts.sizes(responseBodySize) : { responseBodySize };
      },
      _sizeCalls: () => sizeCalls,
    };
    for (const k of ["method", "existingResponse", "response", "redirectedTo", "timing", "failure"]) {
      if (k in opts) req[k] = opts[k];
    }
    events.emit("request", req);
    return req;
  }
  return { events, tracker, begin };
}

test("cold bytes include every finished attempt and exclude local and warm requests", async () => {
  const { events, tracker, begin } = setup();
  events.emit("requestfinished", begin(123, "http"));
  events.emit("requestfinished", begin(0));
  events.emit("requestfinished", begin(210));
  const last = begin(320);
  const result = await tracker.read(false, async () => {
    events.emit("requestfinished", begin(500));
    events.emit("requestfinished", last);
  });
  assert.deepEqual(accountingOf(result), { requests: 3, coldBytes: 530 });
  assertDiagnosticsInvariants(result);
  assert.equal(result.transferDiagnostics.byHost.other.responseBodyBytes, 530);
  assert.equal(result.transferDiagnostics.byHost.other.finished, 3);
  assert.equal(result.transferDiagnostics.byAttribution.missing_headers.requests, 3);
  assert.equal(result.transferDiagnostics.byAttribution.missing_headers.responseBodyBytes, 530);
  assert.equal(result.transferDiagnostics.missingResponseHeaderSizes, 3);
  assert.equal(result.transferDiagnostics.diagnosticErrors, 0);
  assert.deepEqual(events.eventNames(), []);
});

test("a completion after the grace period cannot disappear while sizes resolve", async () => {
  const { events, tracker, begin } = setup();
  let resolve;
  events.emit("requestfinished", begin(new Promise(done => { resolve = done; })));
  const late = begin(178648008, "https", {
    host: "cdn.jsdelivr.net",
    response: async () => { throw Error("should not be called for pending request"); },
  });
  let ticks = 0;
  const result = tracker.read(false, async () => { ticks++; });
  await new Promise(done => setImmediate(done));
  assert.equal(ticks, 20);
  events.emit("requestfinished", late);
  resolve(100);
  const out = await result;
  assert.deepEqual(accountingOf(out), {
    requests: 2, coldBytes: null, transferGaps: { failed: 0, pending: 1, unavailable: 0, measuredBytes: 100 },
  });
  assertDiagnosticsInvariants(out);
  assert.equal(late._sizeCalls(), 0);
  assert.equal(out.transferDiagnostics.byHost.jsdelivr.pending, 1);
  assert.equal(out.transferDiagnostics.byHost.jsdelivr.responseBodyBytes, 0);
  assert.equal(out.transferDiagnostics.byHost.other.finished, 1);
  assert.equal(out.transferDiagnostics.byHost.other.responseBodyBytes, 100);
  assert.equal(out.transferDiagnostics.diagnosticErrors, 0);

  // Repeated read keeps pending host attribution intact.
  const second = await tracker.read(false, async () => {});
  assert.equal(second.transferDiagnostics.byHost.jsdelivr.pending, 1);
  assertDiagnosticsInvariants(second);
});

test("a successful original fallback does not erase failed or unmeasured transfers", async () => {
  const { events, tracker, begin } = setup();
  const failedReq = begin(0, "https", {
    host: "models.tooldrawer.app",
    response: async () => { throw Error("should not be called for failed request"); },
  });
  events.emit("requestfailed", failedReq);
  const broken = begin(0, "https", { host: "models.tooldrawer.app" });
  broken.sizes = () => { throw Error("unavailable"); };
  events.emit("requestfinished", broken);
  events.emit("requestfinished", begin(-400, "https", {
    host: "huggingface.co", sizes: n => ({ responseBodySize: n, responseHeadersSize: 400 }),
  }));
  events.emit("requestfinished", begin(178648008, "https", { host: "cas-bridge.xethub.hf.co" }));
  const result = await tracker.read(false);
  assert.throws(() => checkTransferBudget(result), /over 120 MB/);
  assert.deepEqual(accountingOf(result), {
    requests: 4, coldBytes: null, transferGaps: { failed: 1, pending: 0, unavailable: 2, measuredBytes: 178648008 },
  });
  assertDiagnosticsInvariants(result);
  assert.equal(failedReq._sizeCalls(), 0);
  assert.equal(result.transferDiagnostics.unavailableSizes, 2);
  assert.equal(result.transferDiagnostics.negativeBodySizes, 1);
  assert.equal(result.transferDiagnostics.diagnosticErrors, 0);
  assert.equal(result.transferDiagnostics.byHost.mirror.failed, 1);
  assert.equal(result.transferDiagnostics.byHost.mirror.unavailableSizes, 1);
  assert.equal(result.transferDiagnostics.byHost.huggingface.unavailableSizes, 1);
  assert.equal(result.transferDiagnostics.byHost.huggingface.responseHeadersBytes, 400);
  assert.equal(result.transferDiagnostics.byHost.hf_cdn.responseBodyBytes, 178648008);
});

test("only offline jobs can report zero bytes without requests", async () => {
  const offline = await setup().tracker.read(true);
  assert.deepEqual(accountingOf(offline), { requests: 0, coldBytes: 0 });
  assertDiagnosticsInvariants(offline);
  assert.deepEqual(offline.transferDiagnostics, {
    responseBodyBytes: 0, responseHeadersBytes: 0, pairedResponseBodyBytes: 0, pairedContentLengthBytes: 0,
    bodyMinusContentLengthBytes: null, unpairedResponseBodyBytes: 0, requests: 0, finished: 0, failed: 0,
    cancelled: 0, pending: 0, unavailableSizes: 0, negativeBodySizes: 0, redirects: 0, fromServiceWorker: 0,
    pairedRequests: 0, unpairedRequests: 0, missingResponseHeaderSizes: 0, diagnosticErrors: 0,
    byHost: {}, byStatus: {}, byEncoding: {}, byEdge: {}, byProtocol: {}, byAttribution: {},
  });
  const emptyOnline = await setup().tracker.read(false);
  assert.equal(emptyOnline.coldBytes, null);
  assertDiagnosticsInvariants(emptyOnline);
});

test("the existing transfer ceiling includes the boundary", () => {
  assert.doesNotThrow(() => checkTransferBudget({ coldBytes: 120_000_000 }));
  assert.throws(() => checkTransferBudget({ coldBytes: 120_000_001 }), /over 120 MB/);
});

test("attributes identify-speakers redirects, payload bytes, framing overhead, CDN edge and protocol", async () => {
  const { events, tracker, begin } = setup();
  const payload1 = begin(359950, "https", {
    url: "https://cas-bridge.xethub.hf.co/blob1?Signature=secret1",
    method: () => "GET",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 410 }),
    existingResponse: () => ({
      status: () => 200, fromServiceWorker: () => false, httpVersion: async () => "HTTP/2.0",
      allHeaders: async () => ({ "content-length": "359731", "x-amz-cf-id": "AMZ_ID_1" }),
    }),
    response: async () => { throw Error("existingResponse should avoid response() IPC"); },
  });
  const redir1 = begin(0, "https", {
    url: "https://huggingface.co/onnx-community/Nemotron/resolve/rev/onnx/model_q4.onnx",
    method: () => "GET",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 520 }),
    redirectedTo: () => payload1,
    response: mockRes(302, { location: "https://cas-bridge.xethub.hf.co/blob1?Signature=secret1" }, { httpVersion: async () => "h2" }),
  });
  const payload2 = begin(82817019, "https", {
    url: "https://cdn-lfs-us-1.hf.co/blob2?Expires=123",
    method: () => "GET",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 430 }),
    response: mockRes(206, { "Content-Length": "82768000", "Content-Encoding": "identity", via: "1.1 abc.cloudfront.net (CloudFront)" }, { httpVersion: async () => "HTTP/2.0" }),
  });
  // Redirect whose Playwright sizes() synthesized a 193-byte redirect stub from Content-Length.
  const redir2 = begin(193, "https", {
    url: "https://huggingface.co/onnx-community/Nemotron/resolve/rev/onnx/model_q4.onnx_data",
    method: () => "GET",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 540 }),
    redirectedTo: () => payload2,
    response: mockRes(302, { "content-length": "193", location: "https://cdn-lfs-us-1.hf.co/blob2" }, { httpVersion: async () => "HTTP/2.0" }),
  });
  for (const r of [redir1, payload1, redir2, payload2]) events.emit("requestfinished", r);

  const result = await tracker.read(false);
  assert.deepEqual(accountingOf(result), { requests: 4, coldBytes: 83177162 });
  for (const r of [redir1, payload1, redir2, payload2]) assert.equal(r._sizeCalls(), 1);
  assertDiagnosticsInvariants(result);

  const d = result.transferDiagnostics;
  assert.equal(d.pairedRequests, 2);
  assert.equal(d.pairedResponseBodyBytes, 83176969);
  assert.equal(d.pairedContentLengthBytes, 83127731);
  assert.equal(d.bodyMinusContentLengthBytes, 49238);
  assert.equal(d.unpairedResponseBodyBytes, 193);
  assert.equal(d.redirects, 2);
  assert.equal(d.responseHeadersBytes, 1900);
  assert.equal(d.byHost.hf_cdn.pairedContentLengthBytes, 83127731);
  assert.equal(d.byHost.hf_cdn.bodyMinusContentLengthBytes, 49238);
  assert.equal(d.byHost.huggingface.unpairedResponseBodyBytes, 193);
  assert.equal(d.byHost.huggingface.pairedRequests, 0);
  assert.equal(d.byStatus["200"].responseBodyBytes, 359950);
  assert.equal(d.byStatus["206"].responseBodyBytes, 82817019);
  assert.equal(d.byStatus["3xx"].responseBodyBytes, 193);
  assert.equal(d.byEdge.cloudfront.responseBodyBytes, 83176969);
  assert.equal(d.byEdge.other.responseBodyBytes, 193);
  assert.equal(d.byProtocol.h2.responseBodyBytes, 83177162);
  assert.deepEqual(d.byAttribution, {
    paired: { requests: 2, responseBodyBytes: 83176969, responseHeadersBytes: 840 },
    redirect: { requests: 2, responseBodyBytes: 193, responseHeadersBytes: 1060 },
  });
});

test("isolates cdn.jsdelivr.net Cloudflare vs Fastly edge and encoding shifts", async () => {
  const cf = setup();
  cf.events.emit("requestfinished", cf.begin(3112560, "https", {
    url: "https://cdn.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 380 }),
    response: mockRes(200, { "content-encoding": "br", "content-length": "3112542", "cf-ray": "9999-SJC", server: "cloudflare" }, { httpVersion: async () => "h3" }),
  }));
  const rCf = await cf.tracker.read(false);
  assertDiagnosticsInvariants(rCf);
  assert.equal(rCf.transferDiagnostics.byHost.jsdelivr.pairedContentLengthBytes, 3112542);
  assert.equal(rCf.transferDiagnostics.byEdge.cloudflare.responseBodyBytes, 3112560);
  assert.equal(rCf.transferDiagnostics.byEncoding.br.responseBodyBytes, 3112560);
  assert.equal(rCf.transferDiagnostics.byProtocol.h3.responseBodyBytes, 3112560);

  const fastly = setup();
  fastly.events.emit("requestfinished", fastly.begin(3163448, "https", {
    url: "https://fastly.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 420 }),
    response: mockRes(200, {
      "content-encoding": "br", "content-length": "3163430",
      "x-served-by": "cache-iad-kiad7000123-IAD, cache-sjc10022-SJC", via: "1.1 varnish",
    }, { httpVersion: async () => "HTTP/2.0" }),
  }));
  const rFastly = await fastly.tracker.read(false);
  assertDiagnosticsInvariants(rFastly);
  assert.equal(rFastly.transferDiagnostics.byHost.jsdelivr.pairedContentLengthBytes, 3163430);
  assert.equal(rFastly.transferDiagnostics.byEdge.fastly.responseBodyBytes, 3163448);
  assert.equal(rFastly.transferDiagnostics.byProtocol.h2.responseBodyBytes, 3163448);
});

test("enforces HTTP no-body, 304 non-redirect, chunked, service-worker and zero-wire attribution rules", async () => {
  const { events, tracker, begin } = setup();
  const emit = (bytes, opts) => events.emit("requestfinished", begin(bytes, "https", opts));
  const sized = h => n => ({ responseBodySize: n, responseHeadersSize: h });

  // HEAD, 304 Not Modified (never a redirect), 204 No Content, 103 Early Hints -> non_body.
  emit(0, { host: "huggingface.co", method: () => "head", sizes: sized(300), response: mockRes(200, { "content-length": "82768000" }) });
  emit(0, { host: "cdn.jsdelivr.net", method: () => "GET", sizes: sized(220), response: mockRes(304, { "content-length": "3112542" }) });
  emit(0, { host: "models.tooldrawer.app", method: () => "OPTIONS", sizes: sized(180), response: mockRes(204, { "content-length": "99" }) });
  emit(0, { host: "models.tooldrawer.app", sizes: sized(100), response: mockRes(103, {}) });
  // Transfer-Encoding: chunked overrides Content-Length per RFC 9112 §6.3.
  emit(4096, {
    host: "files.pythonhosted.org", sizes: sized(210),
    response: mockRes(200, { "transfer-encoding": "gzip, chunked", "content-length": "99999", "content-encoding": "x-gzip" }, { httpVersion: async () => "HTTP/1.1" }),
  });
  // Service Worker response is excluded from network Content-Length pairing.
  emit(2048, {
    host: "models.tooldrawer.app", sizes: sized(0),
    response: mockRes(200, { "content-length": "2048" }, { fromServiceWorker: () => true }),
  });
  // Zero-wire cache hits: headersSize=0, raw timing (-1/-1), or Playwright post-_setResponseEndTiming (-1 / responseStart===responseEnd).
  emit(0, { host: "cdn.jsdelivr.net", sizes: sized(0), response: mockRes(200, { "content-length": "50000" }) });
  emit(0, { host: "cdn.jsdelivr.net", timing: () => ({ requestStart: -1, responseStart: -1 }), response: mockRes(200, { "content-length": "60000" }) });
  emit(0, {
    host: "cdn.jsdelivr.net", sizes: sized(280),
    timing: () => ({ requestStart: -1, responseStart: 1.5, responseEnd: 1.5 }),
    response: mockRes(200, { "content-length": "50000" }),
  });
  // Genuine tiny HTTP/2 response (headersSize > 0, bodySize = 0 from HPACK subtraction) IS paired.
  emit(0, {
    host: "models.tooldrawer.app", sizes: sized(380), timing: () => ({ requestStart: 2, responseStart: 14 }),
    response: mockRes(200, { "content-length": "40", "transfer-encoding": "identity" }, { httpVersion: async () => "h2" }),
  });
  // Legitimate empty 0-byte 200 body (Content-Length: 0) and normal payload response ARE paired.
  emit(0, { host: "models.tooldrawer.app", sizes: sized(0), response: mockRes(200, { "content-length": "0" }) });
  emit(1050, {
    host: "models.tooldrawer.app", sizes: sized(250),
    response: mockRes(200, { "content-length": "1000", "content-encoding": "zstd", server: "cloudflare" }, { httpVersion: async () => "h2" }),
  });

  const result = await tracker.read(false);
  assert.deepEqual(accountingOf(result), { requests: 12, coldBytes: 7194 });
  assertDiagnosticsInvariants(result);

  const d = result.transferDiagnostics;
  assert.equal(d.redirects, 0, "304 Not Modified must never be counted as a redirect");
  assert.equal(d.fromServiceWorker, 1);
  assert.equal(d.pairedRequests, 3);
  assert.equal(d.pairedResponseBodyBytes, 1050);
  assert.equal(d.pairedContentLengthBytes, 1040);
  assert.equal(d.bodyMinusContentLengthBytes, 10);
  assert.equal(d.unpairedResponseBodyBytes, 6144);
  assert.equal(d.byStatus["304"].requests, 1);
  assert.equal(d.byStatus["204"].requests, 1);
  assert.equal(d.byStatus["1xx"].requests, 1);
  assert.equal(d.byEncoding.gzip.responseBodyBytes, 4096);
  assert.equal(d.byEncoding.zstd.responseBodyBytes, 1050);
  assert.equal(d.byProtocol.h1.responseBodyBytes, 4096);
  assert.deepEqual(d.byAttribution, {
    chunked: { requests: 1, responseBodyBytes: 4096, responseHeadersBytes: 210 },
    non_body: { requests: 4, responseBodyBytes: 0, responseHeadersBytes: 800 },
    paired: { requests: 3, responseBodyBytes: 1050, responseHeadersBytes: 630 },
    service_worker: { requests: 1, responseBodyBytes: 2048, responseHeadersBytes: 0 },
    zero_wire: { requests: 3, responseBodyBytes: 0, responseHeadersBytes: 280 },
  });
});

test("classifies malformed, duplicate, missing content-length and edge/host/status/encoding variants", async () => {
  const { events, tracker, begin } = setup();
  const cases = [
    { url: "https://CDN.JSDELIVR.NET./npm/pkg/a.js", status: 201, headers: {} },
    { url: "https://models.tooldrawer.app.evil.test/v1/x.bin", status: 404, headers: { "content-length": "", "content-encoding": "deflate" } },
    { url: "https://models.tooldrawer.app/v1/a.bin", status: 503, headers: { "content-length": "-5" } },
    { url: "https://models.tooldrawer.app/v1/b.bin", status: 200, headers: { "content-length": "12.5" } },
    { url: "https://models.tooldrawer.app/v1/c.bin", status: 200, headers: { "content-length": "100, 100" } },
    { url: "https://models.tooldrawer.app/v1/d.bin", status: 200, headers: { "content-length": "999999999999999999999" } },
    { url: "https://models.tooldrawer.app/v1/e.bin", status: 200, headers: { "content-length": "not-a-number" } },
    // Conflicting duplicate own header keys must be rejected as malformed rather than picking one.
    { url: "https://models.tooldrawer.app/v1/f.bin", status: 200, headers: { "content-length": "100", "Content-Length": "200" } },
    // Non-string content-encoding maps to "other", never "identity".
    { url: "https://models.tooldrawer.app/v1/g.bin", status: 200, headers: { "content-encoding": 123, "content-length": 100 } },
    // Unknown status with headers cannot safely pair Content-Length.
    { url: "https://models.tooldrawer.app/v1/h.bin", status: 0, headers: { "content-length": "100" } },
  ];
  for (const c of cases) {
    events.emit("requestfinished", begin(100, "https", { url: c.url, response: mockRes(c.status, c.headers) }));
  }
  events.emit("requestfinished", begin(0, "https", { host: "huggingface.co", redirectedTo: () => ({}), response: async () => null }));

  const result = await tracker.read(false);
  assert.deepEqual(accountingOf(result), { requests: 11, coldBytes: 1000 });
  assertDiagnosticsInvariants(result);

  const d = result.transferDiagnostics;
  assert.equal(d.diagnosticErrors, 0);
  assert.equal(d.redirects, 1);
  assert.equal(d.pairedRequests, 1);
  assert.equal(d.pairedContentLengthBytes, 100);
  assert.equal(d.bodyMinusContentLengthBytes, 0);
  assert.equal(d.unpairedResponseBodyBytes, 900);
  assert.equal(d.byHost.jsdelivr.responseBodyBytes, 100);
  assert.equal(d.byHost.other.responseBodyBytes, 100);
  assert.equal(d.byHost.mirror.responseBodyBytes, 800);
  assert.equal(d.byHost.huggingface.requests, 1);
  assert.equal(d.byStatus["2xx"].responseBodyBytes, 100);
  assert.equal(d.byStatus["4xx"].responseBodyBytes, 100);
  assert.equal(d.byStatus["5xx"].responseBodyBytes, 100);
  assert.equal(d.byEncoding.deflate.responseBodyBytes, 100);
  assert.equal(d.byEncoding.other.responseBodyBytes, 100);
  assert.equal(d.byAttribution.missing_content_length.requests, 1);
  assert.equal(d.byAttribution.malformed_content_length.requests, 7);
  assert.equal(d.byAttribution.unknown_status.requests, 1);
  assert.equal(d.byAttribution.redirect.requests, 1);
  assert.equal(d.byAttribution.paired.requests, 1);
});

test("distinguishes browser cancellations from network aborts and preserves failure accounting", async () => {
  const { events, tracker, begin } = setup();
  const fail = (host, errorText) => events.emit("requestfailed", begin(0, "https", { host, failure: () => ({ errorText }) }));
  fail("cdn.jsdelivr.net", "net::ERR_ABORTED");
  fail("huggingface.co", "NS_BINDING_ABORTED");
  fail("cdn.jsdelivr.net", "Load request cancelled");
  // Network transport aborts/resets must NOT be misclassified as client cancellations.
  fail("models.tooldrawer.app", "net::ERR_CONNECTION_ABORTED");
  fail("models.tooldrawer.app", "net::ERR_CONNECTION_RESET");
  events.emit("requestfinished", begin(4096, "https", { host: "models.tooldrawer.app" }));

  const result = await tracker.read(false);
  assert.deepEqual(accountingOf(result), {
    requests: 6, coldBytes: null, transferGaps: { failed: 5, pending: 0, unavailable: 0, measuredBytes: 4096 },
  });
  assertDiagnosticsInvariants(result);
  assert.equal(result.transferDiagnostics.failed, 5);
  assert.equal(result.transferDiagnostics.cancelled, 3);
  assert.equal(result.transferDiagnostics.byHost.jsdelivr.cancelled, 2);
  assert.equal(result.transferDiagnostics.byHost.huggingface.cancelled, 1);
  assert.equal(result.transferDiagnostics.byHost.mirror.failed, 2);
  assert.equal(result.transferDiagnostics.byHost.mirror.cancelled, 0);
  assert.equal(result.transferDiagnostics.byHost.mirror.responseBodyBytes, 4096);
  assert.equal(result.transferDiagnostics.diagnosticErrors, 0);
});

test("swallows diagnostic exceptions without changing coldBytes, transferGaps, or verdicts", async () => {
  const { events, tracker, begin } = setup();
  events.emit("requestfinished", begin(1000, "https", {
    host: "cdn.jsdelivr.net",
    method: () => { throw Error("method boom"); },
    sizes: n => ({ responseBodySize: n, get responseHeadersSize() { throw Error("headers size boom"); } }),
    redirectedTo: () => { throw Error("redirect boom"); },
    existingResponse: () => { throw Error("existing boom"); },
    response: async () => { throw Error("response boom"); },
  }));
  events.emit("requestfinished", begin(2000, "https", {
    host: "huggingface.co",
    response: async () => ({
      status: () => { throw Error("status boom"); },
      fromServiceWorker: () => { throw Error("sw boom"); },
      httpVersion: async () => { throw Error("proto boom"); },
      allHeaders: async () => { throw Error("allHeaders boom"); },
      headers: () => { throw Error("headers boom"); },
    }),
  }));
  events.emit("requestfinished", begin(3000, "https", {
    host: "cas-bridge.xethub.hf.co",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 300 }),
    response: mockRes(200, { "content-encoding": "gzip", server: "cloudfront", get "content-length"() { throw Error("cl boom"); } }),
  }));
  events.emit("requestfinished", begin(4000, "https", {
    host: "models.tooldrawer.app",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 250 }),
    response: mockRes(200, [], { headers: () => ({ "content-encoding": "br", "content-length": "3950", "x-fastly-request-id": "req-1" }) }),
  }));
  events.emit("requestfinished", begin(0, "https", {
    host: "models.tooldrawer.app",
    sizes: () => ({ get responseBodySize() { throw Error("body size boom"); }, responseHeadersSize: 150 }),
  }));

  const result = await tracker.read(false);
  assert.deepEqual(accountingOf(result), {
    requests: 5, coldBytes: null, transferGaps: { failed: 0, pending: 0, unavailable: 1, measuredBytes: 10000 },
  });
  assert.doesNotThrow(() => checkTransferBudget(result, 10000));
  assertDiagnosticsInvariants(result);
  assert.equal(result.transferDiagnostics.responseBodyBytes, 10000);
  assert.equal(result.transferDiagnostics.responseHeadersBytes, 700);
  assert.equal(result.transferDiagnostics.pairedRequests, 1);
  assert.equal(result.transferDiagnostics.pairedContentLengthBytes, 3950);
  assert.equal(result.transferDiagnostics.bodyMinusContentLengthBytes, 50);
  assert.equal(result.transferDiagnostics.missingResponseHeaderSizes, 2);
  assert.equal(result.transferDiagnostics.diagnosticErrors, 11);
  assert.equal(result.transferDiagnostics.byEdge.fastly.responseBodyBytes, 4000);
  assert.equal(result.transferDiagnostics.byEdge.cloudfront.responseBodyBytes, 3000);

  const s2 = setup();
  s2.events.emit("requestfailed", s2.begin(0, "https", { host: "models.tooldrawer.app", failure: () => { throw Error("failure boom"); } }));
  const r2 = await s2.tracker.read(false);
  assert.deepEqual(accountingOf(r2), {
    requests: 1, coldBytes: null, transferGaps: { failed: 1, pending: 0, unavailable: 0, measuredBytes: 0 },
  });
  assertDiagnosticsInvariants(r2);
  assert.equal(r2.transferDiagnostics.diagnosticErrors, 1);
  assert.equal(r2.transferDiagnostics.cancelled, 0);
});

test("privacy canary: never leaks URLs, paths, raw hosts, headers, tokens, or ray/request IDs", async () => {
  const canaries = [
    "private-canary.internal", "secret-model-path.onnx", "TOKEN_CANARY_987654", "CF_RAY_CANARY_1234",
    "AMZ_ID_CANARY_5678", "FASTLY_ID_CANARY_4321", "HF_COMMIT_CANARY_0001", "COOKIE_CANARY_ABCD", "ENCODING_CANARY_XYZ",
    "SERVER_CANARY_999", "PROTO_CANARY_777", "ERR_CANARY_SECRET", "eviljsdelivr.net",
  ];
  const { events, tracker, begin } = setup();
  let secretHeaderValueRead = false;
  const trap = value => ({
    enumerable: true,
    get() { secretHeaderValueRead = true; return value; },
  });
  // Separate requests per CDN provider so cf-ray does not short-circuit Fastly/CloudFront key-only checks.
  const cfHeaders = Object.defineProperties(
    { "content-encoding": "ENCODING_CANARY_XYZ", "content-length": "500", server: "SERVER_CANARY_999" },
    { "cf-ray": trap("CF_RAY_CANARY_1234"), "set-cookie": trap("COOKIE_CANARY_ABCD"), authorization: trap("Bearer TOKEN_CANARY_987654") },
  );
  const cfFrontHeaders = Object.defineProperties(
    { "content-length": "120" },
    { "x-amz-cf-id": trap("AMZ_ID_CANARY_5678"), authorization: trap("Bearer TOKEN_CANARY_987654") },
  );
  const fastlyHeaders = Object.defineProperties(
    { "content-length": "120" },
    { "x-fastly-request-id": trap("FASTLY_ID_CANARY_4321"), "set-cookie": trap("COOKIE_CANARY_ABCD") },
  );
  const hfHeaders = Object.defineProperties(
    { "content-length": "80" },
    { "x-repo-commit": trap("HF_COMMIT_CANARY_0001"), authorization: trap("Bearer TOKEN_CANARY_987654") },
  );
  events.emit("requestfinished", begin(512, "https", {
    url: "https://private-canary.internal/secret-model-path.onnx?token=TOKEN_CANARY_987654",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 128 }),
    response: mockRes(200, cfHeaders, { httpVersion: async () => "PROTO_CANARY_777" }),
  }));
  events.emit("requestfinished", begin(120, "https", {
    url: "https://private-canary.internal/cf-blob?token=TOKEN_CANARY_987654",
    response: mockRes(200, cfFrontHeaders),
  }));
  events.emit("requestfinished", begin(120, "https", {
    url: "https://private-canary.internal/fastly-blob?token=TOKEN_CANARY_987654",
    response: mockRes(200, fastlyHeaders),
  }));
  events.emit("requestfinished", begin(80, "https", {
    url: "https://private-canary.internal/hf-blob?token=TOKEN_CANARY_987654",
    response: mockRes(200, hfHeaders),
  }));
  events.emit("requestfinished", begin(256, "https", {
    url: "https://eviljsdelivr.net/npm/pkg/file.js",
    response: mockRes(200, { "content-encoding": "br, gzip" }),
  }));
  events.emit("requestfailed", begin(0, "https", {
    url: "https://private-canary.internal/fail?t=TOKEN_CANARY_987654",
    failure: () => ({ errorText: "net::ERR_ABORTED ERR_CANARY_SECRET" }),
  }));

  const result = await tracker.read(false);
  assert.equal(secretHeaderValueRead, false, "must never read secret/ray/auth/cookie header values");
  const serialized = JSON.stringify(result);
  for (const secret of canaries) assert.equal(serialized.includes(secret), false, `leaked canary: ${secret}`);
  assertDiagnosticsInvariants(result);
  assert.equal(result.transferDiagnostics.byHost.other.requests, 6);
  assert.equal(result.transferDiagnostics.byHost.other.responseBodyBytes, 1088);
  assert.equal(result.transferDiagnostics.byEncoding.other.requests, 2);
  assert.equal(result.transferDiagnostics.byEdge.cloudflare.responseBodyBytes, 512);
  assert.equal(result.transferDiagnostics.byEdge.cloudfront.responseBodyBytes, 120);
  assert.equal(result.transferDiagnostics.byEdge.fastly.responseBodyBytes, 120);
  assert.equal(result.transferDiagnostics.byEdge.hf.responseBodyBytes, 80);
  assert.equal(result.transferDiagnostics.byProtocol.other.responseBodyBytes, 512);
  assert.equal(result.transferDiagnostics.cancelled, 1);
});

test("transferDiagnostics does not alter benchScores, formatScorecard, checkBudgets, or fromBench", async () => {
  const { events, tracker, begin } = setup();
  events.emit("requestfinished", begin(3112560, "https", {
    url: "https://cdn.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 380 }),
    response: mockRes(200, { "content-encoding": "br", "content-length": "3112542", "cf-ray": "abc" }, { httpVersion: async () => "h3" }),
  }));
  const transfer = await tracker.read(false);
  assertDiagnosticsInvariants(transfer);

  const meta = { git: { commit: "2f90ad88963f8c5d7760179ce358dcd5456e8bc1", dirty: false }, at: "2026-12-24T20:12:41.494Z" };
  const baseCleanup = {
    task: "cleanup", id: "rnnoise", firstMs: 550, medianMs: 186, deltaMiB: 42,
    requests: transfer.requests, coldBytes: transfer.coldBytes,
    scores: [{ name: "10dB", seed: 73, alignedGainDb: 4.83 }, { name: "0dB", seed: 73, alignedGainDb: 11.38 }],
  };
  const baseSpeakers = {
    task: "identify-speakers", id: "nemotron-3-diarization", firstMs: 8168, medianMs: 318, deltaMiB: 180,
    requests: 4, coldBytes: 83176843,
    scores: [{ name: "two_speaker", seed: 6101, der250ms: 0, speakerCountError: 0 }, { name: "three_speaker", seed: 6102, der250ms: 0, speakerCountError: 0 }],
  };
  const baseFailed = {
    task: "identify-speakers", id: "nemotron-3-diarization", requests: 4, coldBytes: null,
    transferGaps: { failed: 1, pending: 0, unavailable: 0, measuredBytes: 1000 }, error: "Incomplete transfer accounting",
  };
  const withDiag = row => ({ ...row, transferDiagnostics: transfer.transferDiagnostics });
  for (const row of [baseCleanup, baseSpeakers, baseFailed]) {
    assert.deepEqual(benchScores(withDiag(row), meta), benchScores(row, meta));
  }
  const baseReport = { utc: meta.at, head: meta.git.commit, dirty: false, results: [baseCleanup, baseSpeakers] };
  const diagReport = { ...baseReport, results: [withDiag(baseCleanup), withDiag(baseSpeakers)] };
  assert.equal(formatScorecard(diagReport), formatScorecard(baseReport));
  assert.deepEqual(checkBudgets(diagReport, BUDGETS), checkBudgets(baseReport, BUDGETS));
  assert.deepEqual(fromBench(diagReport), fromBench(baseReport));
});

test("F-REL-1 regression: 302 redirect and HEAD Content-Length never corrupt overhead attribution", async () => {
  const { events, tracker, begin } = setup();
  const target = begin(1050, "https", {
    url: "https://cas-bridge.xethub.hf.co/blob",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 300 }),
    response: mockRes(200, { "content-length": "1000" }),
  });
  const redir = begin(0, "https", {
    url: "https://huggingface.co/model/resolve/rev/model.onnx",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 400 }),
    redirectedTo: () => target,
    response: mockRes(302, { "content-length": "256", location: "https://cas-bridge.xethub.hf.co/blob" }),
  });
  events.emit("requestfinished", redir);
  events.emit("requestfinished", target);

  const res = await tracker.read(false);
  assert.deepEqual(accountingOf(res), { requests: 2, coldBytes: 1050 });
  assertDiagnosticsInvariants(res);
  assert.equal(res.transferDiagnostics.pairedContentLengthBytes, 1000);
  assert.equal(res.transferDiagnostics.bodyMinusContentLengthBytes, 50);
  assert.equal(res.transferDiagnostics.byAttribution.redirect.requests, 1);

  const s2 = setup();
  s2.events.emit("requestfinished", s2.begin(0, "https", {
    url: "https://models.tooldrawer.app/v1/hash.bin.gz",
    method: () => "HEAD",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 200 }),
    response: mockRes(200, { "content-length": "82768000" }),
  }));
  const res2 = await s2.tracker.read(false);
  assert.deepEqual(accountingOf(res2), { requests: 1, coldBytes: 0 });
  assertDiagnosticsInvariants(res2);
  assert.equal(res2.transferDiagnostics.pairedContentLengthBytes, 0);
  assert.equal(res2.transferDiagnostics.bodyMinusContentLengthBytes, null);
  assert.equal(res2.transferDiagnostics.byAttribution.non_body.requests, 1);
});

test("F-REL-2 regression: stalled diagnostic calls time out cleanly without hanging coldBytes or leaking rejections", async () => {
  let rejectLate;
  const { events, tracker, begin } = setup({ diagTimeoutMs: 40 });
  events.emit("requestfinished", begin(3112560, "https", {
    url: "https://cdn.jsdelivr.net/npm/@shiguredo/rnnoise-wasm@2025.1.5/dist/rnnoise.js",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 380 }),
    response: async () => ({
      status: () => 200,
      allHeaders: () => new Promise((_, rej) => { rejectLate = rej; }),
      headers: () => ({ "content-encoding": "br", "content-length": "3112542", "cf-ray": "late-SJC" }),
      httpVersion: () => new Promise(() => {}),
    }),
  }));
  events.emit("requestfinished", begin(1000, "https", {
    host: "models.tooldrawer.app", sizes: n => ({ responseBodySize: n, responseHeadersSize: 200 }),
    response: () => new Promise(() => {}),
  }));
  events.emit("requestfinished", begin(500, "https", {
    host: "huggingface.co", sizes: n => ({ responseBodySize: n, responseHeadersSize: 150 }),
    response: async () => ({ status: () => 200, allHeaders: () => new Promise(() => {}), headers: () => new Promise(() => {}) }),
  }));

  const started = Date.now();
  const res = await tracker.read(false);
  assert.ok(Date.now() - started < 400, "expected bounded diagnostic timeout");
  assert.deepEqual(accountingOf(res), { requests: 3, coldBytes: 3114060 });
  assertDiagnosticsInvariants(res);
  assert.equal(res.transferDiagnostics.byHost.jsdelivr.pairedContentLengthBytes, 3112542);
  assert.equal(res.transferDiagnostics.byHost.jsdelivr.bodyMinusContentLengthBytes, 18);
  assert.equal(res.transferDiagnostics.byEdge.cloudflare.responseBodyBytes, 3112560);
  assert.equal(res.transferDiagnostics.byHost.mirror.responseBodyBytes, 1000);
  assert.equal(res.transferDiagnostics.byHost.huggingface.responseBodyBytes, 500);
  assert.equal(res.transferDiagnostics.byAttribution.missing_headers.requests, 2);
  assert.equal(res.transferDiagnostics.diagnosticErrors, 5);

  rejectLate(Error("late CDP target closed"));
  await new Promise(done => setImmediate(done));

  const def = setup();
  def.events.emit("requestfinished", def.begin(1024, "https", {
    host: "cdn.jsdelivr.net",
    response: async () => ({ status: () => 200, allHeaders: () => new Promise(() => {}) }),
  }));
  const defStart = Date.now();
  const defRes = await def.tracker.read(false);
  assert.ok(Date.now() - defStart < 1500, "expected default diagnostic timeout to unblock promptly");
  assert.deepEqual(accountingOf(defRes), { requests: 1, coldBytes: 1024 });
  assertDiagnosticsInvariants(defRes);
  assert.equal(defRes.transferDiagnostics.diagnosticErrors, 1);

  // Standalone top-level-await process must stay alive until the bounded diagnostic timer resolves read().
  const standalone = execFileSync(process.execPath, [
    "--input-type=module", "-e",
    `import { EventEmitter } from "node:events";
     import { trackTransfers } from "./scripts/bench/transfers.mjs";
     const e = new EventEmitter();
     const t = trackTransfers(e, { diagTimeoutMs: 30 });
     const req = {
       url: () => "https://cdn.jsdelivr.net/npm/pkg/a.js",
       sizes: async () => ({ responseBodySize: 1234, responseHeadersSize: 100 }),
       response: async () => ({ status: () => 200, allHeaders: () => new Promise(() => {}) }),
     };
     e.emit("request", req);
     e.emit("requestfinished", req);
     const out = await t.read(false);
     console.log(JSON.stringify({ coldBytes: out.coldBytes, err: out.transferDiagnostics.diagnosticErrors }));`,
  ], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(standalone.trim()), { coldBytes: 1234, err: 1 });
});

test("stalled req.sizes() fails closed as unavailable transferGap (never zero/pass) and never hangs", async () => {
  let rejectStalledSizes;
  const { events, tracker, begin } = setup({ sizesTimeoutMs: 40, diagTimeoutMs: 40 });
  events.emit("requestfinished", begin(2048, "https", {
    host: "models.tooldrawer.app",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 200 }),
    response: mockRes(200, { "content-length": "2000", "cf-ray": "ok-1" }),
  }));
  const stalled = begin(0, "https", {
    host: "cas-bridge.xethub.hf.co",
    response: mockRes(200, { "content-length": "5000000", "x-amz-cf-id": "amz-1" }),
  });
  stalled.sizes = () => new Promise((_, rej) => { rejectStalledSizes = rej; });
  events.emit("requestfinished", stalled);

  const started = performance.now();
  const res = await tracker.read(false);
  assert.ok(performance.now() - started < 400, "stalled req.sizes() must unblock within sizesTimeoutMs");
  assert.deepEqual(accountingOf(res), {
    requests: 2,
    coldBytes: null,
    transferGaps: { failed: 0, pending: 0, unavailable: 1, measuredBytes: 2048 },
  });
  assertDiagnosticsInvariants(res);
  assert.equal(res.transferDiagnostics.unavailableSizes, 1);
  assert.equal(res.transferDiagnostics.byHost.hf_cdn.unavailableSizes, 1);
  assert.equal(res.transferDiagnostics.byHost.hf_cdn.responseBodyBytes, 0);
  assert.equal(res.transferDiagnostics.byHost.mirror.responseBodyBytes, 2048);
  assert.equal(res.transferDiagnostics.byHost.mirror.pairedContentLengthBytes, 2000);
  assert.equal(res.transferDiagnostics.byAttribution.unavailable_size.requests, 1);
  assert.equal(res.transferDiagnostics.byAttribution.paired.requests, 1);

  // Late rejection of stalled sizes() must not trigger unhandledRejection.
  rejectStalledSizes(Error("late sizes failure"));
  await new Promise(done => setImmediate(done));

  // Single stalled request alone must yield coldBytes: null and transferGaps.unavailable: 1 (never 0).
  const alone = execFileSync(process.execPath, [
    "--input-type=module", "-e",
    `import { EventEmitter } from "node:events";
     import { trackTransfers } from "./scripts/bench/transfers.mjs";
     const e = new EventEmitter();
     const t = trackTransfers(e, { sizesTimeoutMs: 30, diagTimeoutMs: 30 });
     const req = { url: () => "https://cdn.jsdelivr.net/npm/pkg/a.js", sizes: () => new Promise(() => {}) };
     e.emit("request", req);
     e.emit("requestfinished", req);
     const out = await t.read(false);
     console.log(JSON.stringify({ requests: out.requests, coldBytes: out.coldBytes, transferGaps: out.transferGaps }));`,
  ], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(alone.trim()), {
    requests: 1,
    coldBytes: null,
    transferGaps: { failed: 0, pending: 0, unavailable: 1, measuredBytes: 0 },
  });
});

test("byStatus keys are deterministic regardless of request arrival order", async () => {
  const make = order => {
    const s = setup();
    for (const status of order) {
      s.events.emit("requestfinished", s.begin(status === 200 ? 100 : 0, "https", {
        host: "models.tooldrawer.app", response: mockRes(status, {}),
      }));
    }
    return s.tracker.read(false);
  };
  const a = await make([503, 103, 304, 200, 204]);
  const b = await make([204, 200, 304, 103, 503]);
  assertDiagnosticsInvariants(a);
  assertDiagnosticsInvariants(b);
  assert.deepEqual(Object.keys(a.transferDiagnostics.byStatus), ["200", "204", "304", "1xx", "5xx"]);
  assert.deepEqual(a.transferDiagnostics, b.transferDiagnostics);
});

test("hostile property getters, throwing thenables, edge precedence, chunked fail-closed, duplicate finish, and detach-without-read", async () => {
  const { events, tracker, begin } = setup({ diagTimeoutMs: 1e12 });
  // 1. Throwing failure getter must preserve conservation in byHost and failed count.
  const badFail = begin(0, "https", { host: "models.tooldrawer.app" });
  Object.defineProperty(badFail, "failure", { get() { throw Error("failure getter boom"); } });
  events.emit("requestfailed", badFail);

  // 2. Throwing getters on req/res methods and hostile throwing .then() must not leak timers or drop diagnostics.
  const hostile = begin(300, "https", {
    host: "cdn.jsdelivr.net",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 100 }),
    response: () => ({ then() { throw Error("then boom"); } }),
  });
  Object.defineProperty(hostile, "method", { get() { throw Error("method getter boom"); } });
  Object.defineProperty(hostile, "redirectedTo", { get() { throw Error("redir getter boom"); } });
  events.emit("requestfinished", hostile);
  // Duplicate requestfinished for the same req must be ignored (sizes called once, no duplicate entry).
  events.emit("requestfinished", hostile);

  // 3. Throwing transfer-encoding getter must fail closed (chunked, NOT paired).
  events.emit("requestfinished", begin(400, "https", {
    host: "models.tooldrawer.app",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 120 }),
    response: mockRes(200, { "content-length": "400", get "transfer-encoding"() { throw Error("te boom"); } }),
  }));

  // 4. CloudFront behind/in-front of Varnish via header must classify as cloudfront (not fastly).
  events.emit("requestfinished", begin(500, "https", {
    host: "cas-bridge.xethub.hf.co",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 150 }),
    response: mockRes(200, { "content-length": "500", "x-amz-cf-id": "cf-1", via: "1.1 varnish, 1.1 abc.cloudfront.net (CloudFront)" }),
  }));
  events.emit("requestfinished", begin(600, "https", {
    host: "cas-bridge.xethub.hf.co",
    sizes: n => ({ responseBodySize: n, responseHeadersSize: 150 }),
    response: mockRes(200, { "content-length": "600", via: "1.1 varnish, 1.1 abc.cloudfront.net (CloudFront)" }),
  }));

  const res = await tracker.read(false);
  assert.deepEqual(accountingOf(res), {
    requests: 5, coldBytes: null, transferGaps: { failed: 1, pending: 0, unavailable: 0, measuredBytes: 1800 },
  });
  assertDiagnosticsInvariants(res);
  assert.equal(hostile._sizeCalls(), 1);
  assert.equal(res.transferDiagnostics.byHost.mirror.failed, 1);
  assert.equal(res.transferDiagnostics.byAttribution.chunked.requests, 1);
  assert.equal(res.transferDiagnostics.byAttribution.chunked.responseBodyBytes, 400);
  assert.equal(res.transferDiagnostics.byEdge.cloudfront.responseBodyBytes, 1100);
  assert.equal(res.transferDiagnostics.byEdge.fastly, undefined);
  assert.equal(res.transferDiagnostics.diagnosticErrors, 5);

  // 5. detach() called without read() (e.g. bench.first() threw) must never produce unhandledRejection.
  const s2 = setup({ diagTimeoutMs: 25 });
  const r2 = s2.begin(100, "https", {
    host: "cdn.jsdelivr.net",
    response: () => ({ get then() { throw Error("then getter boom"); } }),
  });
  Object.defineProperty(r2, "method", { get() { throw Error("method boom"); } });
  s2.events.emit("requestfinished", r2);
  s2.tracker.detach();
  await new Promise(done => setTimeout(done, 40));
});
