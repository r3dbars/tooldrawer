// The smallest safe way to give a new tool a model: the files the generator writes (origins.json,
// assets.js and a worker.js that is bundled), on the shared loader. This bundles them as the build
// does and runs the result in a real worker thread, on a few synthetic bytes and without a network.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { build } from "esbuild";
import { originFiles } from "../.agents/skills/new-tool/scripts/origins.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const model = Uint8Array.from({ length: 512 }, (_, i) => i * 7);
const digest = encoding => createHash("sha256").update(model).digest(encoding);
const COMMIT = "a".repeat(40), URL_PINNED = `https://huggingface.co/example/demo/resolve/${COMMIT}/model.onnx`;
const pins = { demo: { revision: COMMIT, repo: "example/demo", files: { "model.onnx": { bytes: model.length, parts: [digest("base64")], sha256: digest("hex") } } } };

async function bundle() {
  const files = originFiles({ id: "demo-reuse", todo: "demo", originsText: JSON.stringify(pins) });
  // The generated worker is a stub that throws. This one loads the model for each job.
  files["src/tools/demo-reuse/worker.js"] = `import { assets, fetchAsset } from "./assets.js";
    self.onmessage = async ({ data }) => {
      const notes = [];
      try {
        const bytes = await fetchAsset(assets[0], { allowDownload: data.approved, note: note => notes.push(note.stage) });
        self.postMessage({ bytes, notes });
      } catch (error) { self.postMessage({ code: error.code, notes }); }
    };`;
  const at = Object.fromEntries(Object.entries(files).map(([name, text]) => [path.join(ROOT, name), text]));
  // The options of bundleWorker() in scripts/edit-video-runtime.mjs.
  const result = await build({
    absWorkingDir: ROOT, entryPoints: ["src/tools/demo-reuse/worker.js"], metafile: true,
    bundle: true, minify: true, write: false, platform: "browser", format: "esm", target: "es2022", logLevel: "silent",
    plugins: [{ name: "generated-files", setup(b) {
      // The generated folder is not on disk, so its relative imports resolve here.
      b.onResolve({ filter: /^\./ }, args => args.importer.includes("demo-reuse") ? { path: path.resolve(path.dirname(args.importer), args.path) } : undefined);
      b.onResolve({ filter: /demo-reuse/ }, args => ({ path: path.resolve(ROOT, args.path) }));
      b.onLoad({ filter: /demo-reuse/ }, args => ({ contents: at[args.path], loader: args.path.endsWith(".json") ? "json" : "js", resolveDir: path.dirname(args.path) }));
    } }],
  });
  return { code: result.outputFiles[0].text, inputs: Object.keys(result.metafile.inputs).map(name => name.split(path.sep).join("/")).sort() };
}
const built = bundle();

// What a browser worker has and a Node one lacks: self, messages, Cache Storage and, here, a network that answers with `served`.
const HOST = `import { parentPort, workerData } from "node:worker_threads";
  globalThis.self = globalThis;
  const asked = [], saved = new Map(workerData.saved);
  globalThis.fetch = async (url, init) => { asked.push([String(url), init?.credentials]); return new Response(workerData.served); };
  globalThis.caches = { open: async () => ({
    match: async key => saved.has(key) ? new Response(saved.get(key)) : undefined,
    put: async (key, response) => { saved.set(key, new Uint8Array(await response.arrayBuffer())); },
    delete: async key => saved.delete(key),
  }) };
  self.postMessage = message => parentPort.postMessage({ ...message, asked: asked.splice(0), saved: [...saved] });
  parentPort.on("message", data => self.onmessage({ data }));\n`;

async function start(t, { served = model, saved = [] } = {}) {
  const { code } = await built;
  const worker = new Worker(new URL("data:text/javascript," + encodeURIComponent(HOST + code)), { workerData: { served, saved } });
  t.after(() => worker.terminate());
  return (approved = true) => new Promise((resolve, reject) => { worker.once("message", resolve).once("error", reject); worker.postMessage({ approved }); });
}

test("a generated tool's worker holds only its own pins and the shared loader", async () => {
  assert.deepEqual((await built).inputs, [
    "src/tools/cached-model.js", "src/tools/delivery-policy.js",
    ...["assets.js", "origins.json", "worker.js"].map(name => "src/tools/demo-reuse/" + name),
    "src/tools/kept-parts.js", "src/tools/origin-assets.js", "src/tools/our-copies.json",
  ].sort());
});

test("the bundled worker downloads its pinned file once, then works without a connection", async t => {
  const run = await start(t);
  const first = await run();
  assert.deepEqual(first.asked, [[URL_PINNED, "omit"]]);
  assert.deepEqual(first.bytes, model);
  assert.deepEqual(first.notes, ["cache_miss"]);
  const second = await run(false);
  assert.deepEqual([second.asked, second.notes, second.bytes], [[], ["cache_hit"], model]);
});

test("the bundled worker asks for nothing until the job is approved", async t => {
  const run = await start(t);
  const refused = await run(false);
  assert.deepEqual([refused.code, refused.asked, refused.saved], ["cancelled", [], []]);
  assert.deepEqual((await run()).bytes, model);
});

test("the bundled worker replaces a damaged saved copy", async t => {
  const run = await start(t, { saved: [[URL_PINNED, model.map(b => b ^ 1)]] });
  const result = await run();
  assert.equal(result.asked.length, 1);
  assert.deepEqual(result.bytes, model);
  assert.deepEqual(result.saved, [[URL_PINNED, model]]);
});

test("the bundled worker refuses and never saves bytes that do not match the pin", async t => {
  const run = await start(t, { served: model.map(b => b ^ 1) });
  const result = await run();
  assert.equal(result.code, "hash_mismatch");
  assert.equal(result.bytes, undefined);
  assert.deepEqual(result.saved, []);
});
