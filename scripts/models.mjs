// Check immutable public R2 objects. Releases only need small HEAD responses.
// An explicit "npm run models" checks the decoded digest of every preferred object.
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import models from "../src/tools/model-files.json" with { type: "json" };
import upscaler from "../src/tools/upscale-model.json" with { type: "json" };
import { isMirrored } from "../src/tools/delivery-policy.js";
import ourCopies from "../src/tools/our-copies.json" with { type: "json" };
import { readArgs } from "./args.mjs";
import { qaRunHeaders } from "./loop/qa-run.mjs";

const headers = qaRunHeaders();
// Include any tool-local origins.json entries that explicitly opt into mirroring (`mirror: true`),
// and the files that src/tools/our-copies.json says the website may take from us.
const mirroredOrigins = {};
for (const dir of await readdir(new URL("../src/tools", import.meta.url), { withFileTypes: true })) {
  if (!dir.isDirectory()) continue;
  for (const name of ["origins.json", "clarity-origin.json"]) {
    const text = await readFile(new URL(`../src/tools/${dir.name}/${name}`, import.meta.url), "utf8").catch(() => null);
    if (!text) continue;
    for (const [k, entry] of Object.entries(JSON.parse(text))) {
      if (isMirrored(entry, false)) { mirroredOrigins[`${dir.name}/${k}`] = entry; continue; }
      const copied = Object.entries(entry.files).filter(([, file]) => ourCopies.files.includes(file.sha256));
      if (copied.length) mirroredOrigins[`${dir.name}/${k}`] = { ...entry, mirror: true, files: Object.fromEntries(copied) };
    }
  }
}
// Compact Kokoro files are separate immutable objects with their own hashes.
const files = Object.values({ ...models, ...upscaler, ...mirroredOrigins })
  .filter(m => isMirrored(m, true))
  .flatMap(m => Object.entries(m.files)).flatMap(([name, file]) =>
    file.compact ? [[name, file], [name + " (compact)", { ...file.compact, gzip: undefined }]] : [[name, file]]);
const megabytes = Math.round(files.reduce((sum, [, f]) => sum + (f.gzip || f.bytes), 0) / 1e6);
const args = readArgs("models", `Usage: npm run models -- [--verify | --cache]

Downloads every model file from our mirror, about ${megabytes} MB, and checks its SHA-256.

  --verify    Only check that each file is there with the right size and headers. Downloads none
  --cache     Also keep the files in dist/qa-models for browser QA, and fetch Edit Video's 580 MB there`,
{ verify: { type: "boolean" }, cache: { type: "boolean" } });
const quick = args.verify;
const cache = !quick && args.cache;
if (cache) await mkdir("dist/qa-models", { recursive: true });
// Check both immutable representations before every release. Full downloads
// exercise the preferred URL and verify the original decoded blocks and hash.
const queue = files.flatMap(([name, file]) => {
  const preferred = { name, ...file };
  return quick && file.gzip ? [preferred, { ...preferred, gzip: undefined }] : [preferred];
});
const count = queue.length;
async function request(key, encoding) {
  // A dropped HEAD request should not restart the whole inventory. Never
  // retry bad metadata or a failed integrity check.
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetch("https://models.tooldrawer.app/v1/" + key, {
        method: quick ? "HEAD" : "GET",
        headers: { ...headers, Origin: "https://tooldrawer.app", "Accept-Encoding": encoding },
        signal: AbortSignal.timeout(quick ? 10000 : 300000),
      });
    } catch (error) {
      if (!quick || attempt >= 3) throw new Error("Could not fetch " + key, { cause: error });
      console.warn("Retrying R2 metadata", key, error.name);
    }
  }
}

async function verify() {
  while (queue.length) {
    const { name, bytes, sha256, parts, gzip } = queue.shift();
    assert.match(sha256, /^[a-f0-9]{64}$/);
    const key = sha256 + (name.endsWith(".gz") ? "/" + name : gzip ? ".bin.gz" : ".bin");
    // An edge may dynamically gzip JavaScript even on HEAD. Measure the pinned representation.
    const response = await request(key, !gzip && /\.m?js$/.test(name) ? "identity" : "gzip");
    assert.equal(response.status, 200, "Missing R2 file " + name);
    assert.equal(Number(response.headers.get("content-length")), gzip || bytes, "Wrong size " + key);
    if (gzip) {
      assert.equal(response.headers.get("content-encoding"), "gzip", "Missing gzip encoding " + key);
      assert.match(response.headers.get("cache-control") || "", /no-transform/);
    }
    assert.equal(response.headers.get("access-control-allow-origin"), "*", "Missing CORS " + name);
    // A runtime module keeps a script type, so a page that refuses blob: modules can import it.
    if (/\.m?js$/.test(name)) assert.match(response.headers.get("content-type") || "", /javascript/, "Missing script type " + key);
    assert.match(response.headers.get("cache-control") || "", /immutable/);
    if (quick) continue;
    const destination = "dist/qa-models/" + sha256 + ".bin";
    const temp = destination + "." + process.pid;
    const output = cache && await open(temp, "wx");
    try {
      const hash = createHash("sha256");
      let part = createHash("sha256"), offset = 0, i = 0;
      for await (const chunk of response.body) {
        if (output) await output.writeFile(chunk);
        hash.update(chunk);
        for (let pos = 0; pos < chunk.length;) {
          const n = Math.min(4194304 - offset, chunk.length - pos);
          part.update(chunk.subarray(pos, pos + n));
          offset += n;
          pos += n;
          if (offset === 4194304) {
            assert.equal(part.digest("base64"), parts[i++], name);
            part = createHash("sha256");
            offset = 0;
          }
        }
      }
      if (offset) assert.equal(part.digest("base64"), parts[i++], name);
      assert.equal(i, parts.length);
      assert.equal(hash.digest("hex"), sha256, name);
      if (output) await rename(temp, destination);
    } finally {
      if (output) {
        await output.close();
        await rm(temp, { force: true });
      }
    }
    console.log("Verified", name, bytes);
  }
}
await Promise.all(Array.from({ length: 3 }, verify));
console.log("Checked", count, "R2 objects", quick ? "(metadata)" : "(SHA-256)");
// Edit Video's files are not on R2. Browser QA needs them in the same folder.
if (cache) {
  const { cacheVideoModels } = await import("./qa/video-models.mjs");
  console.log("Edit Video models:", await cacheVideoModels());
}
