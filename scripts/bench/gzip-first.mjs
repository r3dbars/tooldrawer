// Real first inference using the existing benchmark fixtures and model loader.
// Runtime libraries use the browser's HTTP cache. Each page gets fresh weights.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { readFile } from "node:fs/promises";

const modules = new Map([
  ...["browser", "metrics", "models", "fixtures"].map((id) => ["/" + id + ".mjs", "scripts/bench/" + id + ".mjs"]),
  ...["kitten.js", "delivery.js", "model-files.json"].map((id) => ["/" + id, "src/tools/" + id]),
  ["/story.mp4", "public/examples/story.mp4"],
]);

export async function serveModule(req, res) {
  const path = modules.get(req.url);
  if (!path) return false;
  const type = path.endsWith(".mp4")
    ? "video/mp4"
    : path.endsWith(".json")
      ? "application/json"
      : "text/javascript";
  res.writeHead(200, { "content-type": type }).end(await readFile(path));
  return true;
}

async function first([task, id, mode]) {
  for (const key of await caches.keys()) await caches.delete(key);
  const native = window.fetch.bind(window);
  window.fetch = (input, opts) => {
    const url = typeof input === "string" ? input : (input.url ?? input.href);
    if (url.startsWith("https://models.tooldrawer.app/v1/")) {
      const digest = new URL(url).pathname
        .split("/")
        .at(-1)
        .replace(/\.bin(?:\.gz)?$/, "");
      return native("/" + digest + (mode === "gzip" ? ".gz" : ""), opts);
    }
    if (url.startsWith("https://huggingface.co/")) throw Error("Mirror bypass");
    return native(input, opts);
  };
  const bench = await (await import("/browser.mjs")).prepare(task, id);
  const times = await bench.first();
  return { ...times, input: bench.hashes[0], output: await bench.firstDigest() };
}

export async function measureFirst(base, report) {
  const browser = await chromium.launch({ channel: "chrome" });
  try {
    report.chrome = browser.version();
    const context = await browser.newContext({ serviceWorkers: "block" });
    for (const [task, id] of [
      ["transcribe", "whisper"],
      ["transcribe", "moonshine"],
      ["cutout", "ormbg"],
      ["voice", "kokoro"],
    ]) {
      let reference;
      // Untimed run for library startup, then reverse the order on the second pair.
      for (const mode of ["warmup", "identity", "gzip", "gzip", "identity"]) {
        const page = await context.newPage();
        try {
          await page.goto(base);
          const result = await page.evaluate(first, [task, id, mode]);
          const weights = await page.evaluate(() =>
            performance
              .getEntriesByType("resource")
              .filter((e) => e.name.startsWith(location.origin + "/") && e.decodedBodySize > 5e6)
              .map((e) => [e.name.split("/").at(-1).split(".")[0], e.encodedBodySize, e.decodedBodySize])
              .sort(),
          );
          assert(weights.length, "Expected a cold local weight transfer");
          const proof = [result.input, result.output, weights.map(([digest]) => digest)];
          reference ??= proof;
          assert.deepEqual(proof, reference, "Different inputs, results or weights for " + id);
          for (const [, wire, raw] of weights) assert(mode === "gzip" ? wire < raw : wire === raw);
          if (mode === "warmup") continue;
          report.trials.push({ task, id, mode, ...result, weights });
          console.log(id, mode, Math.round(result.firstMs), "ms");
        } finally {
          await page.close();
        }
      }
    }
  } finally {
    await browser.close();
  }
}
