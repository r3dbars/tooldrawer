// Fresh process per sample so session reuse cannot conceal a broken cache.
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import assert from "node:assert/strict";

const pkg = new URL("../../../../packages/tooldrawer/", import.meta.url);
const sharp = createRequire(pkg.href + "package.json")("sharp");

export async function prove(dir, port, fixture, pin, bodies, probes) {
  assert(Number.isInteger(port) && port > 1023 && port <= 65535);
  const requests = [];
  const checks = [];
  let mode;
  const server = createServer((req, res) => {
    const raw = req.url === "/raw";
    const key = raw ? "raw" : mode;
    const body = bodies[key];
    if (!body) return res.writeHead(404).end();
    res.setHeader("Content-Length", body.length);
    if (!raw) res.setHeader("Content-Encoding", mode === "bad" ? "br" : mode);
    res.on("finish", () => requests.push({ key, bytes: body.length }));
    res.end(body);
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(port, "127.0.0.1", resolve));
  const runs = {};
  try {
    for (mode of ["gzip", "br", "warm", "bad"]) {
      const cache = join(dir, mode === "warm" ? "br" : mode);
      requests.length = 0;
      const { stdout } = await promisify(execFile)(process.execPath,
        [import.meta.filename, mode, String(port), fixture, join(dir, mode + ".png"), pin], {
          timeout: 120000,
          env: { ...process.env, TOOLDRAWER_CACHE_DIR: cache, QA_MODEL_DIR: cache,
            TOOLDRAWER_DIAGNOSTICS: "audit", TOOLDRAWER_QA_RUN: randomUUID() },
        });
      const result = JSON.parse(stdout);
      assert.deepEqual(requests.map(r => r.key), mode === "warm" ? [] : mode === "bad" ? ["bad", "raw"] : [mode]);
      const saved = readFileSync(join(cache, pin + ".bin"));
      assert.equal(createHash("sha256").update(saved).digest("hex"), pin);
      assert(!readdirSync(cache).some(name => name.endsWith(".part")));
      assert.equal(result.cached, mode === "warm");
      assert.equal(result.pixels, runs.gzip?.pixels ?? result.pixels);
      assert.equal(result.png, runs.gzip?.png ?? result.png);
      runs[mode] = { ...result, requests: [...requests], downloadBytes: requests.reduce((n, r) => n + r.bytes, 0) };
    }
    // Pixel equality makes one set of expected-alpha checks sufficient.
    const { data, info } = await sharp(runs.gzip.outputPath).raw().toBuffer({ resolveWithObject: true });
    for (const [x, y, expected] of probes) {
      assert(Number.isInteger(x) && x >= 0 && x < info.width);
      assert(Number.isInteger(y) && y >= 0 && y < info.height);
      assert([0, 255].includes(expected));
      const alpha = data[(y * info.width + x) * 4 + 3];
      checks.push({ x, y, expected, alpha, pass: Math.abs(alpha - expected) < 15 });
    }
    return { ...runs, checks, fixtureSha256: createHash("sha256").update(readFileSync(fixture)).digest("hex") };
  } finally {
    server.close();
  }
}

if (process.argv[1] === import.meta.filename) {
  const [, , mode, port, inputPath, outputPath, pin] = process.argv;
  const localFetch = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    const base = "https://models.tooldrawer.app/v1/" + pin + ".bin";
    assert([base, base + ".gz"].includes(url) && mode !== "warm");
    return localFetch("http://127.0.0.1:" + port + (url === base ? "/raw" : "/encoded"), init);
  };
  const { cutout } = await import(new URL("src/tools/cutout.mjs", pkg));
  const start = performance.now();
  const result = await cutout({ inputPath, outputPath, offline: mode === "warm" });
  const latencyMs = performance.now() - start;
  const peakMemoryBytes = process.resourceUsage().maxRSS * 1024;
  const { data, info } = await sharp(outputPath).raw().toBuffer({ resolveWithObject: true });
  const source = await sharp(inputPath).metadata();
  assert.deepEqual([info.width, info.height, info.channels], [source.width, source.height, 4]);
  let foreground = 0, background = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] > 240) foreground++;
    if (data[i] < 15) background++;
  }
  assert(Math.min(foreground, background) > info.width * info.height * 0.01);
  const hash = bytes => createHash("sha256").update(bytes).digest("hex");
  console.log(JSON.stringify({ latencyMs, peakMemoryBytes, outputPath, cached: result.cachedModel,
    foreground, background, pixels: hash(data), png: hash(readFileSync(outputPath)) }));
}
