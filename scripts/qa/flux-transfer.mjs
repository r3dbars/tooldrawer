// Usage: node scripts/qa/flux-transfer.mjs --live [--max-parts 1]
// Verify the pinned FLUX download from Hugging Face without storing weights.
// Without --live, print the offline plan. Repeat to resume the same receipt in
// ~/tooldrawer-lab/flux/beta/network/transfer.json. Use one process at a time.
// Up to 3812 parts per run, 3 attempts each, 6 hours total. Exit 3 if paused.
// Checks browser range and CORS headers in Node. Does not exercise OPFS or GPU.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { isMain, readArgs, refuse } from "../args.mjs";
import { modelPart } from "../flux-delivery.mjs";

const block = 4194304;
const hash = (input, format = "hex") => createHash("sha256").update(input).digest(format);
const initial = "6a09e667bb67ae853c6ef372a54ff53a510e527f9b05688c1f83d9ab5be0cd19";

// Node Hash.copy() cannot survive process exit. Carry only the eight SHA-256
// words between aligned parts. FIPS 180-4 section 6.2, checked against node:crypto
// in tests. The independent part hashes always use node:crypto.
const constants = [
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
];
const rotate = (x, n) => (x >>> n) | (x << (32 - n));
export function advance(state, bytes, finalSize) {
  const words = Uint32Array.from(state.match(/.{8}/g), s => parseInt(s, 16));
  const w = new Uint32Array(64);
  function compress(input) {
    for (let pos = 0; pos + 64 <= input.length; pos += 64) {
      for (let i = 0; i < 16; i++) w[i] = input.readUInt32BE(pos + i * 4);
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15], y = w[i - 2];
        w[i] = w[i - 16] + (rotate(x, 7) ^ rotate(x, 18) ^ (x >>> 3)) +
          w[i - 7] + (rotate(y, 17) ^ rotate(y, 19) ^ (y >>> 10));
      }
      let [a,b,c,d,e,f,g,h] = words;
      for (let i = 0; i < 64; i++) {
        const t = h + (rotate(e, 6) ^ rotate(e, 11) ^ rotate(e, 25)) +
          ((e & f) ^ (~e & g)) + constants[i] + w[i];
        const u = (rotate(a, 2) ^ rotate(a, 13) ^ rotate(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = (d + t) | 0;
        d = c; c = b; b = a; a = (t + u) | 0;
      }
      words[0] += a; words[1] += b; words[2] += c; words[3] += d;
      words[4] += e; words[5] += f; words[6] += g; words[7] += h;
    }
  }
  compress(bytes);
  if (finalSize !== undefined) {
    const rest = bytes.length % 64;
    const tail = Buffer.alloc(rest < 56 ? 64 : 128);
    bytes.copy(tail, 0, bytes.length - rest);
    tail[rest] = 128;
    tail.writeBigUInt64BE(BigInt(finalSize) * 8n, tail.length - 8);
    compress(tail);
  }
  return Array.from(words, n => n.toString(16).padStart(8, "0")).join("");
}

class Failure extends Error {
  constructor(code, retry = false, wait = 0) {
    super(code);
    this.retry = retry;
    this.wait = wait;
  }
}

async function download(network, url, { start, size, total }, signal) {
  const range = start + "-" + (start + size - 1);
  let origin = "http://127.0.0.1:60948";
  const stop = new AbortController();
  let timer, pending;
  function reset() {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(), 12000);
  }
  try {
    for (let hop = 0; hop <= 4; hop++) {
      reset();
      const response = await network(url, {
        headers: { Range: "bytes=" + range, Origin: origin },
        cache: "no-store", credentials: "omit", redirect: "manual", referrerPolicy: "no-referrer",
        signal: AbortSignal.any([signal, stop.signal, AbortSignal.timeout(90000)]),
      });
      const { status, headers, body } = response;
      pending = body;
      if (status === 429 || status >= 500 || status === 408) {
        const value = headers.get("retry-after");
        const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now();
        throw new Failure("http-" + status, true, Math.max(status === 429 ? 300000 : 0, wait || 0));
      }
      if (status >= 400) throw new Failure("http-" + status);
      if (!["*", origin].includes(headers.get("access-control-allow-origin"))) throw new Failure("cors");
      if ([301, 302, 303, 307, 308].includes(status)) {
        void body?.cancel().catch(() => {});
        pending = null;
        const next = new URL(headers.get("location") || "about:blank", url);
        if (next.protocol !== "https:" || next.username || next.password || next.port ||
            !/^(?:huggingface\.co|[\w.-]+\.hf\.co)$/.test(next.hostname)) throw new Failure("redirect");
        if (next.origin !== url.origin) origin = "null";
        url = next;
        continue;
      }
      const exposed = headers.get("access-control-expose-headers")?.toLowerCase().split(",").map(s => s.trim());
      if (status !== 206 || !body || headers.get("content-range") !== "bytes " + range + "/" + total ||
          (headers.has("content-length") && headers.get("content-length") !== String(size)))
        throw new Failure("range");
      if (!exposed?.some(s => s === "*" || s === "content-range")) throw new Failure("cors-range");
      pending = null; // The async iterator cancels on early exit.
      const bytes = Buffer.allocUnsafe(size);
      let at = 0;
      for await (const chunk of body) {
        reset();
        if (at + chunk.length > size) throw new Failure("oversize");
        bytes.set(chunk, at);
        at += chunk.length;
      }
      if (at !== size) throw new Failure("short", true);
      return bytes;
    }
    throw new Failure("redirect-limit");
  } catch (error) {
    if (error instanceof Failure) throw error;
    throw new Failure("network", true);
  } finally {
    clearTimeout(timer);
    stop.abort();
    void pending?.cancel().catch(() => {});
  }
}

export function plan(manifest) {
  const files = Object.entries(manifest.files);
  if (!/^[a-f0-9]{40}$/.test(manifest.revision) || !files.length) throw new Failure("manifest");
  let parts = 0, bytes = 0;
  for (const [name, pin] of files) {
    if (!/^[\w-]+\/[\w-]+\.(json|safetensors)$/.test(name) ||
        !Number.isSafeInteger(pin.bytes) || pin.bytes <= 0 || !/^[a-f0-9]{64}$/.test(pin.sha256) ||
        !Array.isArray(pin.parts) || pin.parts.length !== Math.ceil(pin.bytes / block) ||
        pin.parts.some(s => !/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/.test(s)))
      throw new Failure("manifest");
    bytes += pin.bytes;
    parts += pin.parts.length;
  }
  return { revision: manifest.revision, manifestHash: hash(JSON.stringify(manifest)), files: files.length, bytes, parts };
}

export async function verify(manifest, { network, path, limit, signal, sleep = delay }) {
  const summary = plan(manifest);
  const files = Object.entries(manifest.files);
  let receipt = { ...summary, completed: [], next: 0, state: initial, verifiedBytes: 0,
    attempts: 0, runs: 0, retryAt: 0, started: new Date().toISOString() };
  try {
    const { checksum, ...saved } = JSON.parse(readFileSync(path, "utf8"));
    if (checksum !== hash(JSON.stringify(saved)) || saved.manifestHash !== summary.manifestHash ||
        saved.completed.length > files.length || saved.completed.some((file, i) =>
          file.name !== files[i][0] || file.sha256 !== files[i][1].sha256)) throw new Failure("receipt");
    receipt = saved;
  } catch (error) {
    if (error.code !== "ENOENT") throw new Failure("receipt");
  }
  function save(status, reason = null) {
    Object.assign(receipt, { status, reason, updated: new Date().toISOString() });
    const tmp = path + "." + process.pid + ".tmp";
    writeFileSync(tmp, JSON.stringify({ ...receipt, checksum: hash(JSON.stringify(receipt)) }) + "\n",
      { mode: 0o600, flush: true });
    renameSync(tmp, path);
    return receipt;
  }
  receipt.runs++;
  save("running");
  let count = 0;
  try {
    while (receipt.completed.length < files.length) {
      if (count === limit) return save("paused", "part-limit");
      const [name, pin] = files[receipt.completed.length];
      const part = modelPart("/flux/files/" + name + "?part=" + receipt.next, manifest.files);
      const url = new URL("https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/" + manifest.revision + "/" + name);
      for (let attempt = 0; ; attempt++) {
        signal.throwIfAborted();
        const wait = Math.max(1000, receipt.retryAt - Date.now());
        if (wait > 600000) return save("paused", "retry-after");
        await sleep(wait, undefined, { signal });
        signal.throwIfAborted();
        receipt.attempts++;
        try {
          const bytes = await download(network, url, part, signal);
          signal.throwIfAborted();
          if (hash(bytes, "base64") !== pin.parts[part.index]) throw new Failure("block-hash", true);
          const last = part.index + 1 === pin.parts.length;
          const state = advance(receipt.state, bytes, last ? pin.bytes : undefined);
          if (last && state !== pin.sha256) throw new Failure("file-hash");
          if (last) receipt.completed.push({ name, sha256: state, bytes: pin.bytes, parts: pin.parts.length });
          receipt.next = last ? 0 : part.index + 1;
          receipt.state = last ? initial : state;
          receipt.verifiedBytes += bytes.length;
          receipt.retryAt = 0;
          count++;
          save("running");
          break;
        } catch (error) {
          if (!error.retry || signal.aborted) throw error;
          receipt.retryAt = Date.now() + Math.max(error.wait, 5000 * 2 ** attempt);
          save("retrying", error.message);
          if (attempt === 2) throw error;
        }
      }
    }
    return save("verified");
  } catch (error) {
    if (signal.aborted) return save("paused", "interrupted");
    return save("failed", error instanceof Failure ? error.message : "local-error");
  }
}

if (isMain(import.meta)) {
  const flags = readArgs(null, import.meta, { live: { type: "boolean" }, "max-parts": { type: "string" } });
  const manifest = JSON.parse(readFileSync(new URL("../../public/flux/manifest.json", import.meta.url)));
  const summary = plan(manifest);
  if (summary.files !== 5 || summary.bytes !== 15975635268 || summary.parts !== 3812)
    refuse("Unexpected FLUX manifest size.", import.meta);
  const limit = flags["max-parts"] ?? String(summary.parts);
  if (!/^[1-9]\d*$/.test(limit) || Number(limit) > summary.parts) refuse("Invalid part limit.", import.meta);
  if (!flags.live) console.log(JSON.stringify(summary));
  else {
    const directory = join(homedir(), "tooldrawer-lab/flux/beta/network");
    mkdirSync(directory, { recursive: true });
    const path = join(directory, "transfer.json");
    const stop = new AbortController();
    process.once("SIGINT", () => stop.abort());
    process.once("SIGTERM", () => stop.abort());
    const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(6 * 3600000)]);
    try {
      const result = await verify(manifest, { network: fetch, path, limit: Number(limit), signal });
      console.log(JSON.stringify(result));
      process.exitCode = result.status === "verified" ? 0 : result.status === "paused" ? 3 : 1;
    } catch (error) {
      console.error(error instanceof Failure ? error.message : "Cannot write transfer receipt.");
      process.exitCode = 1;
    }
  }
}
