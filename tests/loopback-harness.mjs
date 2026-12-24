// Strictly offline 127.0.0.1 HTTP/1.1 test harness and deterministic synthetic
// payloads for model delivery verification. Zero external network access.
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";

export const NATIVE_FETCH = globalThis.fetch.bind(globalThis);
export const BLOCK = 4 * 1024 * 1024;

export function makeSyntheticBytes(length, seed = 17) {
  const buf = Buffer.alloc(length);
  let x = seed >>> 0;
  for (let i = 0; i < length; i++) {
    if ((i & 31) < 16) buf[i] = (i >> 5) & 0xff;
    else {
      x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
      buf[i] = (x >>> 24) & 0xff;
    }
  }
  return buf;
}

export const sha256Hex = buf => createHash("sha256").update(buf).digest("hex");
export const sha256Base64 = buf => createHash("sha256").update(buf).digest("base64");

export function partsFor(buf) {
  const parts = [];
  for (let i = 0; i < buf.length; i += BLOCK) {
    parts.push(sha256Base64(buf.subarray(i, Math.min(i + BLOCK, buf.length))));
  }
  return parts;
}

export function flipOneBit(buf, offset) {
  const copy = Buffer.from(buf);
  copy[offset] ^= 0x01;
  return copy;
}

export function makePayloads() {
  const smallRaw = makeSyntheticBytes(64 * 1024, 42);
  const smallGz = gzipSync(smallRaw, { level: 9 });
  const compactWire = makeSyntheticBytes(8 * 1024, 99);
  const compactDecoded = Buffer.concat(Array.from({ length: 8 }, () => compactWire));
  const multiRaw = makeSyntheticBytes(BLOCK + 1024, 73);
  const multiGz = gzipSync(multiRaw, { level: 9 });
  const resumeRaw = makeSyntheticBytes(1024 * 1024 + 16 * 1024, 131);
  const resumeGz = gzipSync(resumeRaw, { level: 9 });

  return {
    SMALL_RAW: smallRaw,
    SMALL_GZ: smallGz,
    SMALL_SHA: sha256Hex(smallRaw),
    SMALL_PARTS: partsFor(smallRaw),
    SMALL_SRI: "sha256-" + sha256Base64(smallRaw),
    COMPACT_WIRE: compactWire,
    COMPACT_SHA: sha256Hex(compactWire),
    COMPACT_PARTS: partsFor(compactWire),
    COMPACT_DECODED: compactDecoded,
    COMPACT_DECODED_SHA: sha256Hex(compactDecoded),
    tinyCompactDecoder: async bytes => {
      const out = new Uint8Array(bytes.length * 8);
      for (let i = 0; i < 8; i++) out.set(bytes, i * bytes.length);
      return out;
    },
    MULTI_RAW: multiRaw,
    MULTI_GZ: multiGz,
    MULTI_SHA: sha256Hex(multiRaw),
    MULTI_PARTS: partsFor(multiRaw),
    MULTI_SRI: "sha256-" + sha256Base64(multiRaw),
    RESUME_RAW: resumeRaw,
    RESUME_GZ: resumeGz,
    RESUME_SHA: sha256Hex(resumeRaw),
  };
}

export class LoopbackModelServer {
  constructor() {
    this.routes = new Map();
    this.logs = [];
    this.server = createServer((req, res) => this.#handle(req, res));
    this.origin = "";
  }
  async start() {
    await new Promise(resolve => this.server.listen(0, "127.0.0.1", resolve));
    const { port } = this.server.address();
    this.origin = `http://127.0.0.1:${port}`;
  }
  async close() {
    await new Promise(resolve => this.server.close(resolve));
  }
  reset(routes = {}) {
    this.routes = new Map(Object.entries(routes));
    this.logs = [];
  }
  #handle(req, res) {
    const startSocketWritten = req.socket.bytesWritten;
    const entry = {
      method: req.method,
      path: req.url,
      acceptEncoding: req.headers["accept-encoding"] ?? null,
      range: req.headers.range ?? null,
      status: 0,
      contentEncoding: null,
      contentLengthHeader: null,
      wireBodyBytes: 0,
      tcpBytesWritten: 0,
    };
    this.logs.push(entry);

    const handler = this.routes.get(req.url);
    if (!handler) {
      entry.status = 404;
      const body = Buffer.from("not found");
      res.writeHead(404, { "content-length": String(body.length), "access-control-allow-origin": "*" });
      entry.wireBodyBytes = body.length;
      res.end(body, () => { entry.tcpBytesWritten = req.socket.bytesWritten - startSocketWritten; });
      return;
    }
    const reply = typeof handler === "function" ? handler(req, res, entry) : handler;
    if (reply === "HANDLED") return;

    const status = reply.status ?? 200;
    const body = reply.body ? Buffer.from(reply.body) : Buffer.alloc(0);
    const headers = {
      "access-control-allow-origin": "*",
      "cache-control": "public, max-age=31536000, immutable, no-transform",
      ...(reply.headers ?? {}),
    };
    if (reply.omitContentLength !== true && headers["content-length"] === undefined) {
      headers["content-length"] = String(body.length);
    }

    entry.status = status;
    entry.contentEncoding = headers["content-encoding"] ?? null;
    entry.contentLengthHeader = headers["content-length"] ? Number(headers["content-length"]) : null;

    if (reply.truncateAfter !== undefined) {
      res.writeHead(status, headers);
      const prefix = body.subarray(0, reply.truncateAfter);
      entry.wireBodyBytes = prefix.length;
      res.write(prefix, () => {
        entry.tcpBytesWritten = req.socket.bytesWritten - startSocketWritten;
        res.socket.destroy();
      });
      return;
    }

    res.writeHead(status, headers);
    entry.wireBodyBytes = body.length;
    res.end(body, () => { entry.tcpBytesWritten = req.socket.bytesWritten - startSocketWritten; });
  }
}

export function rangeHandler(fullBody) {
  return (req, res, entry) => {
    const m = /^bytes=(\d+)-$/.exec(req.headers.range || "");
    const start = m ? Number(m[1]) : 0;
    const slice = fullBody.subarray(start);
    const status = start > 0 ? 206 : 200;
    const headers = {
      "access-control-allow-origin": "*",
      "content-length": String(slice.length),
      ...(start > 0 ? { "content-range": `bytes ${start}-${fullBody.length - 1}/${fullBody.length}` } : {}),
    };
    entry.status = status;
    entry.contentLengthHeader = slice.length;
    entry.wireBodyBytes = slice.length;
    res.writeHead(status, headers);
    res.end(slice);
    return "HANDLED";
  };
}

export function makeLoopbackFetch(loopbackOrigin) {
  return async function loopbackFetch(input, init) {
    const rawUrl = typeof input === "string" ? input : input?.url ?? String(input);
    const parsed = new URL(rawUrl);
    let rewritten;
    if (parsed.hostname === "127.0.0.1") rewritten = rawUrl;
    else if (parsed.hostname === "models.tooldrawer.app") rewritten = `${loopbackOrigin}/mirror${parsed.pathname}`;
    else if (parsed.hostname === "huggingface.co") rewritten = `${loopbackOrigin}/origin${parsed.pathname}`;
    else if (parsed.hostname === "cdn.jsdelivr.net") rewritten = `${loopbackOrigin}/npm${parsed.pathname}`;
    else throw new Error(`OFFLINE GUARD BLOCKED EXTERNAL FETCH: ${rawUrl}`);
    return NATIVE_FETCH(rewritten, init);
  };
}

export function createMockCacheStorage() {
  const buckets = new Map();
  function getBucket(name) {
    if (!buckets.has(name)) buckets.set(name, new Map());
    const map = buckets.get(name);
    return {
      async match(key) {
        const k = typeof key === "string" ? key : key?.url;
        const stored = map.get(k);
        if (!stored) return undefined;
        return new Response(Buffer.from(stored.bytes), { status: 200, headers: stored.headers });
      },
      async put(key, response) {
        const k = typeof key === "string" ? key : key?.url;
        const bytes = Buffer.from(await response.clone().arrayBuffer());
        const headers = Object.fromEntries(response.headers.entries());
        map.set(k, { bytes, headers });
      },
      async delete(key) {
        const k = typeof key === "string" ? key : key?.url;
        return map.delete(k);
      },
      async keys(filter) {
        const want = typeof filter === "string" ? filter : filter?.url;
        const keys = want ? (map.has(want) ? [want] : []) : [...map.keys()];
        return keys.map(url => ({ url }));
      },
    };
  }
  return { async open(name) { return getBucket(name); } };
}

export function makeLock(fileEntry, modelKey = "synth-model", fileName = "onnx/model.onnx", revision = "1111111111111111111111111111111111111111", extra = {}) {
  return { [modelKey]: { revision, ...extra, files: { [fileName]: fileEntry } } };
}
