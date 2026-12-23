// Counts the bytes a new Text to Speech card downloads after an earlier one, in Chrome and WebKit.
// No Playwright routing: count asset bytes at the server so HTTP cache hits cost zero.
//
//   node tests/isolated-voice-cache.mjs   after npm run build:ui and npm run models -- --cache
import { execFileSync } from "node:child_process";
import { issueTicket } from "../src/worker/panel-ticket.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeWav } from "../src/tools/encode-wav.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { gzipSync } from "node:zlib";
import { chromium, webkit } from "playwright";
import * as generated from "../src/worker/html.generated.js";
import { withBuildFiles } from "./build-output.mjs";
import lock from "../src/tools/model-files.json" with { type: "json" };
import { readArgs } from "../scripts/args.mjs";

readArgs(null, import.meta);
const { CHUNKS } = withBuildFiles(generated);
const files = lock["Kokoro-82M-v1.0-ONNX"].files;
const script = Object.keys(CHUNKS).find(k => /^\/kokoro-local-\w+\.js$/.test(k));
const sha = data => createHash("sha256").update(data).digest("base64");
const resources = new Map();
for (const name of ["onnx/model_quantized.onnx", "voices/am_michael.bin", "tokenizer.json"]) {
  const file = files[name];
  const path = "/" + file.sha256 + ".bin";
  const raw = await readFile("dist/qa-models" + path);
  if (name === "onnx/model_quantized.onnx") {
    assert.equal(createHash("sha256").update(raw).digest("hex"), file.sha256);
    for (const [i, pin] of file.parts.entries()) {
      const part = raw.subarray(i * 4194304, (i + 1) * 4194304);
      assert.equal(sha(part), pin);
      resources.set("/" + Buffer.from(pin, "base64").toString("hex") + ".bin.gz",
        {name:"part_" + i, body:gzipSync(part), gzip:true});
    }
  }
  const body = file.gzip ? gzipSync(raw) : raw;
  resources.set(path + (file.gzip ? ".gz" : ""), { name, body, gzip: !!file.gzip });
}
const dictionary = process.env.QA_LEXICON ? await readFile(process.env.QA_LEXICON) :
  Buffer.from(await (await fetch("https://cdn.jsdelivr.net/npm/cmu-pronouncing-dictionary@3.0.0/index.js")).arrayBuffer());
resources.set("/dictionary", { name:"dictionary", body:dictionary });
const bundle = path => execFileSync("bun", ["build", path, "--target=browser", "--format=esm"], {encoding:"utf8"});
const engine = bundle("src/tools/engine.js");
const bridge = bundle("tests/isolated-voice-bridge.mjs");
const sent = [];
const server = createServer(({url}, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  const asset = resources.get(url);
  if (asset) {
    sent.push([asset.name, asset.body.length]);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable, no-transform");
    res.setHeader("Content-Length", asset.body.length);
    res.setHeader("Content-Type", "application/octet-stream");
    if (asset.gzip) res.setHeader("Content-Encoding", "gzip");
    return res.end(asset.body);
  }
  if (url === "/") return res.writeHead(200, {"Content-Type":"text/html"}).end("<!doctype html><body></body>");
  const js = url === script ? CHUNKS[script] : url === "/engine.js" ? engine : url === "/bridge.js" ?
    bridge.replace("https://tooldrawer.app__KOKORO_JS_PATH__", base + script)
      .replace("__KOKORO_JS_HASH__", sha(CHUNKS[script])) : null;
  if (!js) return res.writeHead(404).end();
  res.writeHead(200, {"Content-Type":"text/javascript"}).end(js);
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const base = "http://127.0.0.1:" + server.address().port;

async function card(page, opaque, split) {
  await page.goto(base);
  await page.evaluate(opaque => {
    const f = document.createElement("iframe");
    if (opaque) f.sandbox = "allow-scripts";
    f.srcdoc = "<!doctype html><body></body>";
    document.body.append(f);
  }, opaque);
  const frame = page.frames()[1];
  await frame.waitForLoadState();
  const result = await frame.evaluate(async ({base, opaque, mirror, ticket}) => {
    const {createEngine} = await import(base + "/engine.js");
    const {localWorker, startMetrics, acceptPanelTicket} = await import(base + "/bridge.js");
    if (opaque) Object.defineProperty(crypto, "subtle", {value:undefined});
    const get = self.fetch.bind(self);
    self.fetch = async (url, opts) => {
      if (url.includes("/api/")) return new Response(null, {status:204});
      if (self.offline) throw Error("Offline during replay");
      const path = url.includes("jsdelivr") ? "/dictionary" : url.slice(url.lastIndexOf("/"));
      return get(mirror + path, opts);
    };
    startMetrics("panel", true);
    acceptPanelTicket(ticket);
    const engine = createEngine("voice", {frame:(signal, assets) => localWorker(signal, true, assets)});
    self.speak = async (cancel, offline) => {
      self.offline = offline;
      const input = {voice:"am_michael", text: cancel ? "This speech must stop." : "The red kite flew home."};
      try {
        const {audio, sampling_rate, peaks} = await engine.run(input, p => {
          if (cancel && p.phase === "synthesis") engine.cancel();
        });
        let pcm = "";
        for (let i = 0; i < audio.length; i += 8192)
          pcm += String.fromCharCode(...audio.subarray(i, i + 8192));
        return {pcm:btoa(pcm), sampling_rate, speech:peaks.some(v => v > .01)};
      } catch (e) { return {error:e.name}; }
    };
    self.clearEngine = () => engine.clear();
    let storage = false;
    try { storage = !!await caches.open("probe"); } catch {}
    return {origin:self.origin, storage};
  }, {base, opaque, ticket:await issueTicket("test", Date.now(), "grok", {audit:true, parts:split}), mirror:base.replace("127.0.0.1", "localhost")});
  assert.equal(result.origin, opaque ? "null" : base);
  assert.equal(result.storage, !opaque);
  return frame;
}

async function measure(browser, opaque, split = false) {
  const profile = await mkdtemp(join(tmpdir(), "td-isolation-"));
  const launch = () => browser.launchPersistentContext(profile, browser === chromium ? {channel:"chrome"} : {});
  let ctx;
  const label = browser.name() + (split ? " split" : " whole") + (opaque ? " isolated" : " same-origin");
  try {
    ctx = await launch();
    const page = await ctx.newPage();
    let frame = await card(page, opaque, split);
    const report = step => {
      const rows = sent.splice(0);
      console.log(label, step, rows.length, "requests,", rows.reduce((n,r) => n+r[1],0), "bytes", rows.map(([name]) => name));
      return rows;
    };
    const speak = async offline => {
      const result = await frame.evaluate(offline => self.speak(false, offline), offline);
      assert.ok(result.speech && result.sampling_rate === 24000, JSON.stringify(result.error));
      const pcm = Buffer.from(result.pcm, "base64");
      assert.ok(pcm.length > 24000);
      if (offline && process.env.QA_RETRY_WAV)
        await writeFile(process.env.QA_RETRY_WAV, new Uint8Array(await encodeWav([pcm], 24000).arrayBuffer()));
      return sha(pcm);
    };
    assert.deepEqual(await frame.evaluate(() => self.speak(true, false)), {error:"AbortError"});
    const cold = report("interrupted");
    assert.equal(cold.length, split ? 26 : 4);
    assert.equal(cold.filter(([name]) => name.startsWith("part_")).length, split ? 23 : 0);
    const hash = await speak(true);
    assert.deepEqual(report("offline retry"), []);
    await frame.evaluate(() => self.clearEngine());
    if (opaque) assert.ok((await frame.evaluate(() => self.speak(false, true))).error);
    await page.close();
    frame = await card(await ctx.newPage(), opaque, split);
    const second = await speak(false);
    const requests = report("new card");
    if (!opaque) assert.deepEqual(requests, []);
    assert.equal(second, hash);
    console.log(label, "matching PCM", hash);
    return hash;
  } finally {
    await ctx?.close();
    await rm(profile, {recursive:true, force:true});
  }
}

try {
  for (const browser of [webkit, chromium]) {
    const reference = await measure(browser, true);
    assert.equal(await measure(browser, true, true), reference);
    assert.equal(await measure(browser, false), reference);
  }
} finally { server.close(); }
