import { setTimeout as delay } from "node:timers/promises";

const isByteCount = n => Number.isSafeInteger(n) && n >= 0;
const normalizeByteCount = n => (n === 0 ? 0 : n);
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_DIAG_TIMEOUT_MS = 500;
const MAX_DIAG_TIMEOUT_MS = 10_000;
const DEFAULT_SIZES_TIMEOUT_MS = 5_000;
const MAX_SIZES_TIMEOUT_MS = 30_000;

// Read `.then` once inside try/catch so a hostile throwing `.then` getter cannot escape.
function readThen(value) {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) {
    return { ok: true, then: null };
  }
  try {
    const then = value.then;
    return { ok: true, then: typeof then === "function" ? then : null };
  } catch {
    return { ok: false, then: null };
  }
}

// Bound every optional async diagnostic call to a monotonic per-request deadline
// so a stalled Playwright CDP call (e.g. res.allHeaders() on a closing target)
// can never hang tracker.read() or leak timers / unhandled rejections.
function awaitWithDeadline(call, deadline) {
  let result;
  try {
    result = call();
  } catch {
    return Promise.resolve({ ok: false, value: undefined });
  }
  const { ok, then } = readThen(result);
  if (!ok) return Promise.resolve({ ok: false, value: undefined });
  if (!then) return Promise.resolve({ ok: true, value: result });
  const remaining = deadline - performance.now();
  if (remaining <= 0) {
    try { then.call(result, () => {}, () => {}); } catch { /* ignore hostile thenable */ }
    return Promise.resolve({ ok: false, value: undefined });
  }
  return new Promise(resolve => {
    let settled = false;
    const finish = out => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(out);
    };
    const timer = setTimeout(() => finish({ ok: false, value: undefined }), Math.ceil(remaining));
    try {
      then.call(
        result,
        value => finish({ ok: true, value }),
        () => finish({ ok: false, value: undefined }),
      );
    } catch {
      finish({ ok: false, value: undefined });
    }
  });
}

// Closed fixed-label categories (docs/telemetry.md#rules): never record URLs,
// paths, raw hostnames, header values, tokens, ray/request IDs, or error text.
function classifyHost(hostname) {
  const h = String(hostname || "").toLowerCase().replace(/\.$/, "");
  if (h === "models.tooldrawer.app") return "mirror";
  if (h === "jsdelivr.net" || h.endsWith(".jsdelivr.net")) return "jsdelivr";
  if (h === "huggingface.co" || h.endsWith(".huggingface.co")) return "huggingface";
  if (h === "hf.co" || h.endsWith(".hf.co")) return "hf_cdn";
  if (h === "files.pythonhosted.org") return "pythonhosted";
  return "other";
}

function classifyStatus(status) {
  if (!Number.isInteger(status) || status < 100 || status > 599) return "unknown";
  if (status === 200) return "200";
  if (status === 204) return "204";
  if (status === 206) return "206";
  if (status === 304) return "304";
  if (status <= 199) return "1xx";
  if (status <= 299) return "2xx";
  if (status <= 399) return "3xx";
  if (status <= 499) return "4xx";
  return "5xx";
}

function classifyHttpVersion(version) {
  if (typeof version !== "string") return "unknown";
  const v = version.trim().toLowerCase();
  if (!v) return "unknown";
  if (v === "http/1.0" || v === "http/1.1" || v === "h1") return "h1";
  if (v === "http/2" || v === "http/2.0" || v === "h2" || v === "h2c") return "h2";
  if (v === "http/3" || v === "http/3.0" || v === "h3" || v.startsWith("h3-") || v.startsWith("h3/") || v === "quic") return "h3";
  return "other";
}

function isHeaderMap(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

// Read only a specific allow-listed own header; never touch unrelated headers.
// Multiple case-variant own keys (e.g. "content-length" + "Content-Length")
// are surfaced as duplicate so callers never silently pick one over another.
function readHeader(headers, targetLower) {
  if (!isHeaderMap(headers)) return { found: false, value: undefined, duplicate: false, error: false };
  try {
    const matches = [];
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === targetLower) matches.push(key);
    }
    if (!matches.length) return { found: false, value: undefined, duplicate: false, error: false };
    if (matches.length > 1) return { found: true, value: undefined, duplicate: true, error: false };
    return { found: true, value: headers[matches[0]], duplicate: false, error: false };
  } catch {
    return { found: false, value: undefined, duplicate: false, error: true };
  }
}

function classifyEncoding(headers) {
  if (!isHeaderMap(headers)) return { value: "unknown", error: false };
  const h = readHeader(headers, "content-encoding");
  if (h.error) return { value: "unknown", error: true };
  if (!h.found) return { value: "identity", error: false };
  if (h.duplicate || typeof h.value !== "string") return { value: "other", error: false };
  const parts = h.value.split(",").map(p => p.trim().toLowerCase()).filter(Boolean);
  if (!parts.length) return { value: "identity", error: false };
  if (parts.length > 1) return { value: "other", error: false };
  const token = parts[0];
  if (token === "br") return { value: "br", error: false };
  if (token === "gzip" || token === "x-gzip") return { value: "gzip", error: false };
  if (token === "zstd") return { value: "zstd", error: false };
  if (token === "deflate") return { value: "deflate", error: false };
  if (token === "identity") return { value: "identity", error: false };
  return { value: "other", error: false };
}

// Check header presence by own key name only so ID headers (e.g. cf-ray,
// x-amz-cf-id) never even have their values read into memory.
function classifyEdge(headers) {
  if (!isHeaderMap(headers)) return { value: "unknown", errors: 0 };
  let keys;
  try {
    keys = Object.keys(headers);
  } catch {
    return { value: "unknown", errors: 1 };
  }
  const lowerKeys = new Set(keys.map(k => k.toLowerCase()));
  let errors = 0;

  const hasAny = names => names.some(name => lowerKeys.has(name));
  const readText = name => {
    if (!lowerKeys.has(name)) return "";
    const h = readHeader(headers, name);
    if (h.error) { errors++; return ""; }
    return h.found && !h.duplicate && typeof h.value === "string" ? h.value : "";
  };

  // Check unambiguous provider-specific key headers first without reading their values.
  if (hasAny(["cf-ray"])) return { value: "cloudflare", errors };
  if (hasAny(["x-fastly-request-id", "fastly-restarts"])) return { value: "fastly", errors };
  if (hasAny(["x-amz-cf-id", "x-amz-cf-pop"])) return { value: "cloudfront", errors };

  const server = readText("server");
  if (/\bcloudflare\b/i.test(server)) return { value: "cloudflare", errors };

  const via = readText("via");
  // Check explicit CloudFront markers before generic Varnish so CloudFront
  // sitting in front of a Varnish origin is not misattributed to Fastly.
  if (/\bcloudfront\b/i.test(via) || /\bcloudfront\b/i.test(server)) return { value: "cloudfront", errors };

  const servedBy = readText("x-served-by");
  const fastlyPop = servedBy.split(",").some(p => /\bfastly\b|^cache-[a-z0-9-]+$/i.test(p.trim()));
  if (/\b(?:fastly|varnish)\b/i.test(via) || fastlyPop || /\bfastly\b/i.test(server)) {
    return { value: "fastly", errors };
  }

  if (hasAny(["x-repo-commit"])) return { value: "hf", errors };
  return { value: "other", errors };
}

function detectChunkedTransfer(headers) {
  if (!isHeaderMap(headers)) return { chunked: false, error: false };
  const h = readHeader(headers, "transfer-encoding");
  // Fail closed when reading Transfer-Encoding errors so Content-Length is not
  // paired without verifying Transfer-Encoding is absent or identity.
  if (h.error) return { chunked: true, error: true };
  if (!h.found) return { chunked: false, error: false };
  if (h.duplicate || typeof h.value !== "string") return { chunked: true, error: false };
  const parts = h.value.split(",").map(p => p.trim().toLowerCase()).filter(Boolean);
  return { chunked: parts.some(p => p !== "identity"), error: false };
}

function parseContentLength(headers) {
  if (!isHeaderMap(headers)) return { state: "none", value: null, error: false };
  const h = readHeader(headers, "content-length");
  if (h.error) return { state: "error", value: null, error: true };
  if (!h.found) return { state: "missing", value: null, error: false };
  if (h.duplicate) return { state: "malformed", value: null, error: false };
  if (isByteCount(h.value)) return { state: "valid", value: normalizeByteCount(h.value), error: false };
  if (typeof h.value !== "string") return { state: "malformed", value: null, error: false };
  const trimmed = h.value.trim();
  if (!/^\d+$/.test(trimmed)) return { state: "malformed", value: null, error: false };
  const n = Number(trimmed);
  return isByteCount(n)
    ? { state: "valid", value: normalizeByteCount(n), error: false }
    : { state: "malformed", value: null, error: false };
}

function classifyFailure(req) {
  try {
    if (typeof req?.failure !== "function") return { cancelled: false, error: false };
    const failure = req.failure();
    const text = typeof failure?.errorText === "string" ? failure.errorText : "";
    // Match browser-side aborts/cancellations without misclassifying network
    // transport failures like net::ERR_CONNECTION_ABORTED.
    return {
      cancelled: /\b(?:ERR_ABORTED|NS_BINDING_ABORTED|CANCELLED|CANCELED|ABORTERROR)\b/i.test(text),
      error: false,
    };
  } catch {
    return { cancelled: false, error: true };
  }
}

async function readResponse(req, deadline) {
  let errors = 0;
  try {
    if (typeof req?.existingResponse === "function") {
      const existing = req.existingResponse();
      if (existing && typeof existing === "object") return { res: existing, errors };
    }
  } catch {
    errors++;
  }
  let responseFn = null;
  try {
    if (typeof req?.response === "function") responseFn = req.response;
  } catch {
    errors++;
  }
  if (responseFn) {
    const r = await awaitWithDeadline(() => responseFn.call(req), deadline);
    if (!r.ok) errors++;
    else if (r.value && typeof r.value === "object") return { res: r.value, errors };
  }
  return { res: null, errors };
}

async function readResponseHeaders(res, deadline) {
  let errors = 0;
  let allHeadersFn = null;
  try {
    if (typeof res?.allHeaders === "function") allHeadersFn = res.allHeaders;
  } catch {
    errors++;
  }
  if (allHeadersFn) {
    const r = await awaitWithDeadline(() => allHeadersFn.call(res), deadline);
    if (!r.ok) errors++;
    else if (isHeaderMap(r.value)) return { headers: r.value, errors };
  }
  let headersFn = null;
  try {
    if (typeof res?.headers === "function") headersFn = res.headers;
  } catch {
    errors++;
  }
  if (headersFn) {
    const r = await awaitWithDeadline(() => headersFn.call(res), deadline);
    if (!r.ok) errors++;
    else if (isHeaderMap(r.value)) return { headers: r.value, errors };
  }
  return { headers: null, errors };
}

async function readProtocol(res, deadline) {
  let httpVersionFn = null;
  try {
    if (typeof res?.httpVersion === "function") httpVersionFn = res.httpVersion;
  } catch {
    return { value: "unknown", error: true };
  }
  if (!httpVersionFn) return { value: "unknown", error: false };
  const r = await awaitWithDeadline(() => httpVersionFn.call(res), deadline);
  if (!r.ok) return { value: "unknown", error: true };
  return { value: classifyHttpVersion(r.value), error: false };
}

function readNoNetworkTiming(req) {
  try {
    if (typeof req?.timing !== "function") return { noNetwork: false, error: false };
    const t = req.timing();
    if (!t || typeof t !== "object") return { noNetwork: false, error: false };
    // Playwright initializes cached/non-network responses with requestStart=-1 and
    // responseStart=-1, then _setResponseEndTiming overwrites responseStart with
    // responseEnd before emitting requestfinished. Real network responses always
    // report requestStart >= 0.
    const noNetwork = t.requestStart === -1 && (
      t.responseStart === -1 ||
      (Number.isFinite(t.responseEnd) && t.responseStart === t.responseEnd)
    );
    return { noNetwork, error: false };
  } catch {
    return { noNetwork: false, error: true };
  }
}

function classifyAttribution(entry) {
  if (entry.bodySize === null) return "unavailable_size";
  if (entry.fromServiceWorker) return "service_worker";
  if (entry.isRedirect) return "redirect";
  if (entry.isNoBody) return "non_body";
  if (!entry.hasHeaders) return "missing_headers";
  if (entry.rawStatus === null) return "unknown_status";
  if (entry.isChunked) return "chunked";
  if (entry.contentLengthState === "missing") return "missing_content_length";
  if (entry.contentLengthState === "malformed" || entry.contentLengthState === "error") return "malformed_content_length";
  if (entry.isZeroWire) return "zero_wire";
  return "paired";
}

async function collectFinished(req, host, sizesPromise, diagTimeoutMs) {
  const { bodySize, rawBodySize, headersSize, diagErrors } = await sizesPromise;
  const deadline = performance.now() + diagTimeoutMs;
  let diagnosticErrors = diagErrors;
  const isNegativeBodySize = bodySize === null && Number.isSafeInteger(rawBodySize) && rawBodySize < 0;

  let isHead = false;
  try {
    if (typeof req?.method === "function") {
      const m = req.method();
      if (typeof m === "string" && m.trim().toUpperCase() === "HEAD") isHead = true;
    }
  } catch {
    diagnosticErrors++;
  }

  let hasRedirectedTo = false;
  try {
    if (typeof req?.redirectedTo === "function") hasRedirectedTo = Boolean(req.redirectedTo());
  } catch {
    diagnosticErrors++;
  }

  let rawStatus = null;
  let status = "unknown";
  let encoding = "unknown";
  let edge = "unknown";
  let protocol = "unknown";
  let fromServiceWorker = false;
  let hasHeaders = false;
  let isChunked = false;
  let contentLengthState = "none";
  let contentLength = null;

  const { res, errors: resErrors } = await readResponse(req, deadline);
  diagnosticErrors += resErrors;

  if (res) {
    try {
      if (typeof res.status === "function") {
        const s = res.status();
        status = classifyStatus(s);
        if (Number.isInteger(s) && s >= 100 && s <= 599) rawStatus = s;
      }
    } catch {
      diagnosticErrors++;
    }
    try {
      if (typeof res.fromServiceWorker === "function") fromServiceWorker = Boolean(res.fromServiceWorker());
    } catch {
      diagnosticErrors++;
    }
    const [hdr, proto] = await Promise.all([readResponseHeaders(res, deadline), readProtocol(res, deadline)]);
    diagnosticErrors += hdr.errors;
    protocol = proto.value;
    if (proto.error) diagnosticErrors++;
    if (hdr.headers) {
      hasHeaders = true;
      const enc = classifyEncoding(hdr.headers);
      encoding = enc.value;
      if (enc.error) diagnosticErrors++;
      const ed = classifyEdge(hdr.headers);
      edge = ed.value;
      diagnosticErrors += ed.errors;
      const te = detectChunkedTransfer(hdr.headers);
      isChunked = te.chunked;
      if (te.error) diagnosticErrors++;
      const cl = parseContentLength(hdr.headers);
      contentLengthState = cl.state;
      contentLength = cl.value;
      if (cl.error) diagnosticErrors++;
    }
  }

  // HTTP 304 Not Modified is cache revalidation, never a redirect.
  const isRedirect = rawStatus !== 304 && (REDIRECT_STATUSES.has(rawStatus) || hasRedirectedTo);
  const isNoBody = isHead || rawStatus === 204 || rawStatus === 304 || (rawStatus !== null && rawStatus <= 199);

  let isZeroWire = false;
  if (bodySize === 0 && rawStatus !== null && contentLength !== null && contentLength > 0 && !fromServiceWorker && !isRedirect && !isNoBody && !isChunked) {
    if (headersSize === 0) {
      isZeroWire = true;
    } else {
      const timing = readNoNetworkTiming(req);
      if (timing.error) diagnosticErrors++;
      else if (timing.noNetwork) isZeroWire = true;
    }
  }

  const entry = {
    host,
    rawStatus,
    status,
    encoding,
    edge,
    protocol,
    isRedirect,
    isNoBody,
    fromServiceWorker,
    hasHeaders,
    isChunked,
    contentLengthState,
    contentLength,
    isZeroWire,
    bodySize,
    isNegativeBodySize,
    headersSize,
    diagnosticErrors,
  };
  entry.attribution = classifyAttribution(entry);
  return entry;
}

function emptyFinishedBucket() {
  return {
    requests: 0,
    unavailableSizes: 0,
    responseBodyBytes: 0,
    responseHeadersBytes: 0,
    pairedRequests: 0,
    pairedResponseBodyBytes: 0,
    pairedContentLengthBytes: 0,
    unpairedResponseBodyBytes: 0,
  };
}

function emptyHostBucket() {
  return {
    requests: 0,
    finished: 0,
    failed: 0,
    cancelled: 0,
    pending: 0,
    unavailableSizes: 0,
    responseBodyBytes: 0,
    responseHeadersBytes: 0,
    pairedRequests: 0,
    pairedResponseBodyBytes: 0,
    pairedContentLengthBytes: 0,
    unpairedResponseBodyBytes: 0,
  };
}

function getBucket(map, key, factory) {
  let b = map.get(key);
  if (!b) {
    b = factory();
    map.set(key, b);
  }
  return b;
}

function addFinishedToBucket(bucket, entry) {
  bucket.requests++;
  if (entry.bodySize === null) {
    bucket.unavailableSizes++;
  } else {
    bucket.responseBodyBytes += entry.bodySize;
    if (entry.attribution === "paired") {
      bucket.pairedRequests++;
      bucket.pairedResponseBodyBytes += entry.bodySize;
      bucket.pairedContentLengthBytes += entry.contentLength;
    } else {
      bucket.unpairedResponseBodyBytes += entry.bodySize;
    }
  }
  if (entry.headersSize !== null) bucket.responseHeadersBytes += entry.headersSize;
}

function finalizeBuckets(map) {
  const out = {};
  for (const key of [...map.keys()].sort()) {
    const b = map.get(key);
    out[key] = {
      ...b,
      bodyMinusContentLengthBytes: b.pairedRequests > 0 ? b.pairedResponseBodyBytes - b.pairedContentLengthBytes : null,
    };
  }
  return out;
}

function finalizeAttributionBuckets(map) {
  const out = {};
  for (const key of [...map.keys()].sort()) out[key] = map.get(key);
  return out;
}

// Count each HTTPS request started during the cold run exactly once. Keep
// failed attempts in the ledger even when a later fallback delivers a model.
export function trackTransfers(context, options = {}) {
  const rawDiagTimeout = options?.diagTimeoutMs;
  const diagTimeoutMs = Number.isFinite(rawDiagTimeout) && rawDiagTimeout > 0
    ? Math.min(rawDiagTimeout, MAX_DIAG_TIMEOUT_MS)
    : DEFAULT_DIAG_TIMEOUT_MS;
  const rawSizesTimeout = options?.sizesTimeoutMs;
  const sizesTimeoutMs = Number.isFinite(rawSizesTimeout) && rawSizesTimeout > 0
    ? Math.min(rawSizesTimeout, MAX_SIZES_TIMEOUT_MS)
    : DEFAULT_SIZES_TIMEOUT_MS;
  const pending = new Set();
  const hostByReq = new Map();
  const sizes = [];
  const finishedDiag = [];
  const failedDiag = [];
  let failed = 0;
  let startDiagErrors = 0;
  let frozenPendingHosts = null;
  // Optional wall span, including idle gaps between overlapping or serial requests.
  let firstStart, lastEnd;

  function start(req) {
    const parsed = new URL(req.url());
    if (parsed.protocol === "https:") {
      if (options?.timing) firstStart ??= performance.now();
      pending.add(req);
      try {
        hostByReq.set(req, classifyHost(parsed.hostname));
      } catch {
        startDiagErrors++;
        hostByReq.set(req, "other");
      }
    }
  }
  function finish(req) {
    if (!pending.delete(req)) return;
    if (options?.timing) lastEnd = performance.now();
    const host = hostByReq.get(req) ?? "other";
    hostByReq.delete(req);
    const sizesPromise = awaitWithDeadline(() => req.sizes(), performance.now() + sizesTimeoutMs)
      .then(r => {
        if (!r.ok || !r.value || typeof r.value !== "object") {
          return { bodySize: null, rawBodySize: null, headersSize: null, diagErrors: 0 };
        }
        const raw = r.value;
        let rawBodySize = null;
        let bodySize = null;
        let headersSize = null;
        let diagErrors = 0;
        try {
          const b = raw.responseBodySize;
          rawBodySize = b;
          if (isByteCount(b)) bodySize = normalizeByteCount(b);
        } catch {
          bodySize = null;
        }
        try {
          const h = raw.responseHeadersSize;
          if (isByteCount(h)) headersSize = normalizeByteCount(h);
        } catch {
          diagErrors++;
        }
        return { bodySize, rawBodySize, headersSize, diagErrors };
      });
    sizes.push(sizesPromise.then(s => s.bodySize));
    // Guarantee finishedDiag promises never reject (even if detach() runs without read()).
    finishedDiag.push(
      collectFinished(req, host, sizesPromise, diagTimeoutMs).catch(async () => {
        const s = await sizesPromise;
        return {
          host,
          rawStatus: null,
          status: "unknown",
          encoding: "unknown",
          edge: "unknown",
          protocol: "unknown",
          isRedirect: false,
          isNoBody: false,
          fromServiceWorker: false,
          hasHeaders: false,
          isChunked: false,
          contentLengthState: "none",
          contentLength: null,
          isZeroWire: false,
          bodySize: s.bodySize,
          isNegativeBodySize: s.bodySize === null && Number.isSafeInteger(s.rawBodySize) && s.rawBodySize < 0,
          headersSize: s.headersSize,
          diagnosticErrors: s.diagErrors + 1,
          attribution: s.bodySize === null ? "unavailable_size" : "missing_headers",
        };
      }),
    );
  }
  function fail(req) {
    if (!pending.delete(req)) return;
    if (options?.timing) lastEnd = performance.now();
    failed++;
    const host = hostByReq.get(req) ?? "other";
    hostByReq.delete(req);
    const { cancelled, error } = classifyFailure(req);
    failedDiag.push({ host, cancelled, diagnosticErrors: error ? 1 : 0 });
  }
  context.on("request", start);
  context.on("requestfinished", finish);
  context.on("requestfailed", fail);

  function detach() {
    context.off("request", start);
    context.off("requestfinished", finish);
    context.off("requestfailed", fail);
    if (frozenPendingHosts === null) {
      frozenPendingHosts = [...pending].map(req => hostByReq.get(req) ?? "other");
    }
    hostByReq.clear();
  }

  async function read(offline, wait = delay) {
    context.off("request", start);
    for (let i = 0; pending.size && i < 20; i++) await wait(50);
    // Freeze all three sets before awaiting sizes. Otherwise a late finish
    // can empty pending after Promise.all has already copied the old list.
    detach();
    const pendingHosts = frozenPendingHosts;

    const requests = sizes.length + failed + pending.size;
    let measuredBytes = 0, unavailable = 0;
    for (const n of await Promise.all(sizes)) {
      if (isByteCount(n)) measuredBytes += n;
      else unavailable++;
    }
    const complete = !failed && !pending.size && !unavailable && (requests || offline);
    const result = { requests, coldBytes: complete ? measuredBytes : null };
    if (options?.timing) result.spanMs = complete && requests ? Math.round(lastEnd - firstStart) : null;
    if (!complete) result.transferGaps = { failed, pending: pending.size, unavailable, measuredBytes };

    try {
      const byHost = new Map();
      const byStatus = new Map();
      const byEncoding = new Map();
      const byEdge = new Map();
      const byProtocol = new Map();
      const byAttribution = new Map();

      let responseBodyBytes = 0;
      let responseHeadersBytes = 0;
      let pairedRequests = 0;
      let pairedResponseBodyBytes = 0;
      let pairedContentLengthBytes = 0;
      let unpairedResponseBodyBytes = 0;
      let negativeBodySizes = 0;
      let redirects = 0;
      let fromServiceWorker = 0;
      let missingResponseHeaderSizes = 0;
      let cancelled = 0;
      let diagnosticErrors = startDiagErrors;

      const finishedEntries = await Promise.all(finishedDiag);
      for (const entry of finishedEntries) {
        const hostBucket = getBucket(byHost, entry.host, emptyHostBucket);
        hostBucket.finished++;
        addFinishedToBucket(hostBucket, entry);
        addFinishedToBucket(getBucket(byStatus, entry.status, emptyFinishedBucket), entry);
        addFinishedToBucket(getBucket(byEncoding, entry.encoding, emptyFinishedBucket), entry);
        addFinishedToBucket(getBucket(byEdge, entry.edge, emptyFinishedBucket), entry);
        addFinishedToBucket(getBucket(byProtocol, entry.protocol, emptyFinishedBucket), entry);

        const attrBucket = getBucket(byAttribution, entry.attribution, () => ({
          requests: 0,
          responseBodyBytes: 0,
          responseHeadersBytes: 0,
        }));
        attrBucket.requests++;
        if (entry.bodySize !== null) attrBucket.responseBodyBytes += entry.bodySize;
        if (entry.headersSize !== null) attrBucket.responseHeadersBytes += entry.headersSize;

        if (entry.isRedirect) redirects++;
        if (entry.fromServiceWorker) fromServiceWorker++;
        if (entry.isNegativeBodySize) negativeBodySizes++;
        if (entry.bodySize !== null) {
          responseBodyBytes += entry.bodySize;
          if (entry.attribution === "paired") {
            pairedRequests++;
            pairedResponseBodyBytes += entry.bodySize;
            pairedContentLengthBytes += entry.contentLength;
          } else {
            unpairedResponseBodyBytes += entry.bodySize;
          }
        }
        if (entry.headersSize !== null) responseHeadersBytes += entry.headersSize;
        else missingResponseHeaderSizes++;
        diagnosticErrors += entry.diagnosticErrors;
      }

      for (const entry of failedDiag) {
        const hostBucket = getBucket(byHost, entry.host, emptyHostBucket);
        hostBucket.requests++;
        hostBucket.failed++;
        if (entry.cancelled) {
          hostBucket.cancelled++;
          cancelled++;
        }
        diagnosticErrors += entry.diagnosticErrors;
      }

      for (const host of pendingHosts) {
        const hostBucket = getBucket(byHost, host, emptyHostBucket);
        hostBucket.requests++;
        hostBucket.pending++;
      }

      result.transferDiagnostics = {
        responseBodyBytes,
        responseHeadersBytes,
        pairedResponseBodyBytes,
        pairedContentLengthBytes,
        bodyMinusContentLengthBytes: pairedRequests > 0 ? pairedResponseBodyBytes - pairedContentLengthBytes : null,
        unpairedResponseBodyBytes,
        requests,
        finished: finishedEntries.length,
        failed,
        cancelled,
        pending: pending.size,
        unavailableSizes: unavailable,
        negativeBodySizes,
        redirects,
        fromServiceWorker,
        pairedRequests,
        unpairedRequests: finishedEntries.length - pairedRequests,
        missingResponseHeaderSizes,
        diagnosticErrors,
        byHost: finalizeBuckets(byHost),
        byStatus: finalizeBuckets(byStatus),
        byEncoding: finalizeBuckets(byEncoding),
        byEdge: finalizeBuckets(byEdge),
        byProtocol: finalizeBuckets(byProtocol),
        byAttribution: finalizeAttributionBuckets(byAttribution),
      };
    } catch {
      // Informational diagnostics must never affect transfer accounting or verdicts.
    }

    return result;
  }
  return { read, detach };
}

// A partial total is only a lower bound. It can prove a budget violation,
// but can never certify that a transfer stayed within budget.
export function checkTransferBudget(row, limit = 120e6) {
  const known = row.coldBytes ?? row.transferGaps?.measuredBytes;
  if (known > limit) throw Error("Unexpected cold transfer over " + limit / 1e6 + " MB");
}
