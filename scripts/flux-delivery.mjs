// Only the preview process reads the native cache. The dedicated browser worker
// still owns OPFS, checks each block before writing and rechecks it on resume.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const repo = "black-forest-labs/FLUX.2-klein-4B";
const hub = process.env.HF_HUB_CACHE || join(process.env.HF_HOME || join(homedir(), ".cache/huggingface"), "hub");
const blobs = join(hub, "models--" + repo.replace("/", "--"), "blobs");

// Shared verbatim with the browser. Reject alternate encodings, extra fields,
// open-ended ranges and non-canonical indices before reading or fetching.
export function modelPart(path, files) {
  const match = /^\/flux\/files\/([\w.-]+\/[\w.-]+)\?part=(0|[1-9]\d{0,4})$/.exec(path);
  if (!match || !Object.hasOwn(files, match[1])) return null;
  const name = match[1], index = Number(match[2]), block = 4 * 1024 ** 2;
  const total = files[name].bytes, start = index * block;
  if (start >= total) return null;
  const size = Math.min(block, total - start);
  return { name, index, start, size, total };
}

export async function cachedPart(pin, part, directory = blobs) {
  // Resolve the snapshot's content-addressed target directly. No request text
  // is ever joined to a filesystem path, and no lock or model file is created.
  if (!/^[0-9a-f]{64}$/.test(pin.sha256)) throw Error("Invalid model pin");
  return readPart(join(directory, pin.sha256), pin, part);
}

// Read and verify one pinned block from a path the server chose.
export async function readPart(path, pin, part) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.size !== pin.bytes) throw Error("Invalid cached model size");
    const bytes = Buffer.allocUnsafe(part.size);
    for (let at = 0; at < bytes.length;) {
      const { bytesRead } = await file.read(bytes, at, bytes.length - at, part.start + at);
      if (!bytesRead) throw Error("Incomplete cached model");
      at += bytesRead;
    }
    if (createHash("sha256").update(bytes).digest("base64") !== pin.parts[part.index])
      throw Error("Invalid cached model block");
    return bytes;
  } finally {
    await file.close();
  }
}

// Serialized into the opt-in worker only. Construct a fresh request with no
// caller headers, query, cookies, referrer or body. Only send pinned file names
// and a single Range. Never buffer an ignored range (up to 7.8 GB).
function browserSource(network, origin, resolvePart, files, base) {
  const root = origin + "/flux/";
  return async function fetchPart(url) {
    if (url === root + "manifest.json" || url === root + "shapes.json")
      return network(url, { cache: "no-store", mode: "same-origin", redirect: "error" });
    const part = typeof url === "string" && url.startsWith(root) && resolvePart(url.slice(origin.length), files);
    if (!part) throw Error("Invalid model request.");
    const { name, start, size, total } = part;
    const end = start + size - 1;
    const stop = new AbortController();
    let timer;
    function resetTimeout() {
      clearTimeout(timer);
      timer = setTimeout(() => stop.abort(), 12000);
    }
    try {
      resetTimeout();
      const response = await network(base + name, {
        headers: { Range: "bytes=" + start + "-" + end },
        credentials: "omit", referrerPolicy: "no-referrer", cache: "no-store",
        mode: "cors", signal: stop.signal,
      });
      const length = response.headers.get("content-length");
      if (response.status !== 206 || !response.body ||
          response.headers.get("content-range") !== "bytes " + start + "-" + end + "/" + total ||
          (length !== null && length !== String(size))) {
        response.body?.cancel().catch(() => {});
        throw Error();
      }
      const reader = response.body.getReader();
      const bytes = new Uint8Array(size);
      let at = 0;
      for (;;) {
        resetTimeout();
        const { value, done } = await reader.read();
        if (done) break;
        if (value.length > size - at) {
          reader.cancel().catch(() => {});
          throw Error();
        }
        bytes.set(value, at);
        at += value.length;
      }
      if (at !== size) throw Error();
      // prepare() verifies the SHA-256 of this exact block before OPFS write.
      return new Response(bytes);
    } catch {
      stop.abort();
      throw Error("Could not download this model block from Hugging Face. Retry to resume.");
    } finally {
      clearTimeout(timer);
    }
  };
}

export function directWorker(engine, manifest) {
  const files = Object.fromEntries(Object.entries(manifest.files).map(([name, pin]) => [name, { bytes: pin.bytes }]));
  const base = "https://huggingface.co/" + repo + "/resolve/" + manifest.revision + "/";
  // Shadow fetch only in this classic worker. Leave the page's fetch alone.
  return `const fetch = (${browserSource.toString()})(globalThis.fetch.bind(globalThis), self.location.origin,
    ${modelPart.toString()}, ${JSON.stringify(files)}, ${JSON.stringify(base)});\n${engine}`;
}
