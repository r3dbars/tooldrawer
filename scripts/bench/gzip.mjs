// Opt-in local study. No deploy, bucket writes, or access to user input.
import { inventory, savings } from "./gzip-assets.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

const dir = "dist/gzip-lab";
const mbps = 80;
const bytesPerMs = (mbps * 1000) / 8;
const hash = (data) => createHash("sha256").update(data).digest("hex");
const cache = process.env.QA_MODEL_DIR || "dist/qa-models";
async function prepare(item) {
  const { url, sha } = item;
  const local = cache + "/" + sha + ".bin";
  const path = sha && existsSync(local) ? local : dir + "/" + hash(url) + ".raw";
  let data, encoding;
  if (existsSync(path)) {
    data = await readFile(path);
    if (path !== local) encoding = await readFile(path + ".encoding", "utf8");
    else {
      // Cached model bytes are already decoded. Check how the origin serves them.
      for (let attempt = 0; attempt < 2 && !encoding; attempt++) {
        const head = await fetch(url, {
          method: "HEAD",
          signal: AbortSignal.timeout(15000),
          headers: { "Accept-Encoding": "gzip, br" },
        }).catch(() => null);
        if (head?.ok) encoding = head.headers.get("content-encoding") || "identity";
      }
    }
  } else {
    const res = await fetch(url, { signal: AbortSignal.timeout(180000), credentials: "omit" });
    if (!res.ok) throw Error("HTTP " + res.status);
    encoding = res.headers.get("content-encoding") || "identity";
    data = Buffer.from(await res.arrayBuffer());
    if (!data.length || /text\/html/.test(res.headers.get("content-type")))
      throw Error("Unexpected model response");
    if (sha) assert.equal(hash(data), sha);
    await writeFile(path, data);
    await writeFile(path + ".encoding", encoding);
  }
  const digest = hash(data);
  if (sha) assert.equal(digest, sha);
  const encoded = dir + "/" + digest + ".gz";
  const packed = existsSync(encoded) ? await readFile(encoded) : gzipSync(data, { level: 9 });
  assert.equal(hash(gunzipSync(packed)), digest);
  if (!existsSync(encoded)) await writeFile(encoded, packed);
  return { ...item, path, encoded, encoding, digest, bytes: data.length, gzip: packed.length };
}

async function build() {
  await mkdir(dir, { recursive: true });
  const assets = inventory(),
    queue = [...assets];
  let failed = 0;
  async function next() {
    while (queue.length) {
      const file = queue.shift();
      try {
        const result = await prepare(file);
        Object.assign(file, result);
        console.log(file.group, file.name, file.bytes, file.gzip, file.encoding ?? "cached");
      } catch (e) {
        failed++;
        console.error(file.group, file.name, e.message.slice(0, 100));
      }
    }
  }
  await Promise.all([next(), next(), next()]);
  if (failed) throw Error(failed + " files failed");
  await writeFile(dir + "/assets.json", JSON.stringify(assets, null, 2));
}

// Compare decoded, integrity-checked transfers on independent 80 Mbps loopback
// streams. All files of a model share one stream and are requested serially.
async function measure(first) {
  const inference = first ? await import("./gzip-first.mjs") : null;
  const { createServer } = await import("node:http");
  const { once } = await import("node:events");
  const { chromium, webkit } = await import("playwright");
  const assets = JSON.parse(await readFile(dir + "/assets.json", "utf8"));
  assert.deepEqual(
    assets.map(({ url, group, name, sha }) => ({ url, group, name, sha })),
    inventory(),
    "Run --prepare again",
  );
  for (const asset of assets) if (asset.sha) assert.equal(asset.digest, asset.sha);
  const groups = Object.groupBy(assets, (a) => a.group);
  const paths = new Map();
  for (const a of assets) {
    paths.set("/" + a.digest, a.path);
    paths.set("/" + a.digest + ".gz", a.encoded);
  }
  // During inference the encoder and decoder may arrive concurrently.
  // Share one rate limit between them. Transfer-only lanes are independent.
  let shared = 0;
  const server = createServer((req, res) => {
    serve(req, res).catch((error) => res.destroy(error));
  });
  async function serve(req, res) {
    if (inference && (await inference.serveModule(req, res))) return;
    if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html>");
    if (!paths.has(req.url)) return res.writeHead(404).end();
    const body = await readFile(paths.get(req.url));
    res.writeHead(200, {
      "cache-control": "no-store",
      "content-length": body.length,
      ...(req.url.endsWith(".gz") ? { "content-encoding": "gzip" } : {}),
    });
    let until = performance.now();
    for (let cursor = 0; cursor < body.length && !res.destroyed; cursor += 65536) {
      const block = body.subarray(cursor, cursor + 65536);
      if (first) until = shared = Math.max(shared, performance.now()) + block.length / bytesPerMs;
      else until += block.length / bytesPerMs;
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, until - performance.now())));
      res.write(block);
    }
    res.end();
  }
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const report = {
    node: process.version,
    utc: new Date().toISOString(),
    mbps,
    commit: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    trials: [],
  };
  const entries = Object.entries(groups)
    .map(([group, items]) => {
      const sum = (key) => items.reduce((s, x) => s + x[key], 0);
      return {
        group,
        bytes: sum("bytes"),
        gzip: sum("gzip"),
        additionalBytesSaved: items.reduce((n, file) => n + savings(file), 0),
        files: items.map((a) => ({
          digest: a.digest,
          bytes: a.bytes,
          integrity: "sha256-" + Buffer.from(a.digest, "hex").toString("base64"),
        })),
      };
    })
    .sort((a, b) => b.bytes - a.bytes);
  async function run(engine, reverse) {
    const browser = await engine.launch(engine === chromium ? { channel: "chrome" } : {});
    try {
      async function lane(index) {
        const page = await browser.newPage();
        await page.goto(base);
        for (const [i, entry] of entries.entries()) {
          if (i % 2 !== index) continue;
          const { files, ...row } = entry;
          const order = i % 4 < 2 === reverse ? ["gzip", "identity"] : ["identity", "gzip"];
          for (const mode of order) {
            const ms = await page.evaluate(
              async ({ files, mode }) => {
                const start = performance.now();
                for (const { digest, bytes, integrity } of files) {
                  const r = await fetch("/" + digest + (mode === "gzip" ? ".gz" : ""), {
                    cache: "no-store",
                    integrity,
                  });
                  if (!r.ok || (await r.arrayBuffer()).byteLength !== bytes) throw Error("Invalid model transfer");
                }
                return Math.round(performance.now() - start);
              },
              { files, mode },
            );
            row[mode + "Ms"] = ms;
          }
          report.trials.push({ ...row, engine: engine.name(), version: browser.version(), order });
          console.log(engine.name(), row.group, row.identityMs, row.gzipMs);
        }
      }
      await Promise.all([lane(0), lane(1)]);
    } finally {
      await browser.close();
    }
  }
  try {
    if (first) await inference.measureFirst(base, report);
    else await Promise.all([run(chromium, false), run(webkit, true)]);
    await writeFile(dir + (first ? "/first.json" : "/results.json"), JSON.stringify(report, null, 2));
  } finally {
    server.close();
  }
}
switch (process.argv[2]) {
  case "--prepare":
    await build();
    break;
  case "--measure":
    await measure(false);
    break;
  case "--first":
    await measure(true);
    break;
  default:
    if (process.argv[2] && process.argv[2] !== "--help") process.exitCode = 1;
    console.log(
      "Run node scripts/bench/gzip.mjs --prepare to download and pack public assets, then --measure for transfers or --first for first results.",
    );
}
