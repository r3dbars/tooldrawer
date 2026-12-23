// Optional Chrome integration check. No request routing: intercepting traffic
// would change the browser's cache behaviour. Only use an isolated profile.
//
//   node tests/model-cache-bench.mjs [origin] [--opaque]   default http://127.0.0.1:8787
import { strict as assert } from "node:assert";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { guardArgs } from "../scripts/args.mjs";

guardArgs(null, import.meta);
const base = new URL(process.argv[2] || "http://127.0.0.1:8787").origin;
assert.equal(new URL(base).hostname, "127.0.0.1");
const bundle = await readFile(new URL("../src/worker/html.generated.js", import.meta.url), "utf8");
const script = base + "/" + bundle.match(/kokoro-local-[a-f0-9]{12}\.js/)[0];
const profile = await mkdtemp(join(tmpdir(), "td-model-cache-"));
const text = "The red kite flew home.";
let context;
async function open() {
  context = await chromium.launchPersistentContext(profile, { channel: "chrome", args: ["--mute-audio"] });
  return context.pages()[0] || context.newPage();
}

async function card(page, label, { coldDictionary, opaque } = {}) {
  await page.goto(base + "/health");
  const requests = [];
  page.on("request", r => {
    const { hostname, pathname } = new URL(r.url());
    if (hostname === "models.tooldrawer.app" || pathname.includes("cmu-pronouncing-dictionary")) requests.push(hostname);
  });
  const sizes = [];
  page.on("requestfinished", r => {
    if (new URL(r.url()).hostname === "models.tooldrawer.app")
      sizes.push(r.sizes().then(s => s.responseBodySize).catch(() => null));
  });
  await page.evaluate(opaque => {
    const frame = document.createElement("iframe");
    if (opaque) frame.setAttribute("sandbox", "allow-scripts");
    frame.srcdoc = "<!doctype html><body></body>";
    document.body.append(frame);
  }, opaque);
  const frame = page.frames()[1];
  await frame.waitForLoadState();
  if (opaque) {
    assert.equal(await frame.evaluate(() => self.origin), "null");
    await frame.evaluate(() => Object.defineProperty(crypto, "subtle", { value: undefined }));
  }
  await frame.addScriptTag({ url: script });
  const result = await frame.evaluate(async text => {
    const factory = document.querySelector("script[src*='kokoro-local']").createVoice;
    const run = factory(() => {}, new AbortController().signal);
    const { audio, peaks } = await run({ voice: "af_heart", text });
    return { length: audio.length, speech: peaks.some(x => x > .01) };
  }, text);
  console.log(label, result, requests, "Model response bytes", await Promise.all(sizes));
  assert.ok(result.speech && result.length > 24000);
  if (!opaque) {
    if (coldDictionary) assert.ok(requests.length && requests.every(host => host.endsWith(".jsdelivr.net")));
    else assert.deepEqual(requests, []);
  }
  await page.close();
}

try {
  const page = await open();
  await page.addInitScript(() => Object.defineProperty(navigator, "gpu", { value: null }));
  await page.goto(base + "/voice?voice=af_heart&text=" + encodeURIComponent(text));
  await page.locator("#v-playBtn").click();
  await page.waitForSelector("#v-waveBox", { timeout: 180000 });
  await card(page, "Web to same-origin voice frame", { coldDictionary: true });
  await card(await context.newPage(), "New frame");
  await context.close();
  await card(await open(), "New Chrome process");
  // Host policies vary. Report the observed transfers without asserting
  // that a new opaque origin can share storage with another one.
  if (process.argv.includes("--opaque")) {
    for (const n of [1, 2]) await card(await context.newPage(), "Isolated frame " + n, { opaque: true });
  }
} finally {
  await context?.close();
  await rm(profile, { recursive: true, force: true });
}
