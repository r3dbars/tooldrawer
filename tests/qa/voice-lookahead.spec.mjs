import { capture } from "./capture-metrics.mjs";
import { test, expect, rpc, localMedia } from "./fixture.mjs";
import models from "../../src/tools/model-files.json" with { type: "json" };

// A chat card renders the start of its script before Play. A mocked inference
// worker sets the device speed. Everything else is real: the card bundle, the
// forecast, SpeechQueue on the audio clock and the WAV sent to the host.
// Each sentence is a square wave whose level identifies its text, so the
// export shows which sentences it holds and in what order.
const script = "The ferry left the harbor before sunrise. Gulls followed it past the old stone pier. " +
  "A deckhand coiled the ropes and checked the weather. By noon the island was a thin blue line. " +
  "Everyone on board was ready for the long crossing home.";
const sentences = script.match(/[^.]+\./g).map(s => s.trim());
const level = text => { let h = 0; for (const c of text) h = (h * 31 + c.charCodeAt(0)) % 997; return 2000 + (h % 40) * 500; };
const seconds = text => text.split(" ").length * 0.25;

// The stand-in engine, in a chat card's frame or on the website itself. `gpu`
// answers for the adapter: true for a hardware one, false for none.
async function mockEngine(page, factor, { site = false, gpu = false } = {}) {
  await page.addInitScript(({ factor, site, gpu }) => {
    if ((window === top) !== site) return;
    if (site) Object.defineProperty(navigator, "gpu", { configurable: true, value: gpu ? {
      requestAdapter: async () => ({ info: { vendor: "apple" }, features: new Set(), limits: {} }),
    } : undefined });
    localStorage.setItem("td-sound", "off");
    window.requests = [];
    window.results = 0;
    window.schedule = [];
    window.AudioContext = class extends AudioContext {
      constructor(...args) {
        super(...args);
        if (this.sampleRate === 24000) window.voiceCtx = this;
      }
    };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (at = 0, ...rest) {
      if (this.buffer?.duration >= 1) schedule.push({ at, seconds: this.buffer.duration, now: this.context.currentTime, perf: performance.now() });
      return start.call(this, at, ...rest);
    };
    const source = `
      const factor = ${factor};
      postMessage({started:true});
      onmessage = ({data:{input}}) => {
        if (input === null || input.prepare) {
          postMessage({progress:{phase:"ready",gpu:${gpu}}});
          return postMessage({result:{}});
        }
        let h = 0;
        for (const c of input.text) h = (h * 31 + c.charCodeAt(0)) % 997;
        const level = 2000 + (h % 40) * 500, seconds = input.text.split(" ").length * 0.25;
        const pcm = Int16Array.from({length:Math.round(seconds * 24000)}, (_, i) => i % 2 ? level : -level);
        setTimeout(() => postMessage({result:{audio:new Uint8Array(pcm.buffer),
          peaks:new Float32Array(Math.ceil(seconds * 100)).fill(.3), sampling_rate:24000}}), seconds * 1000 * factor);
      };`;
    window.Worker = class extends Worker {
      constructor(url, options) {
        const mock = options?.name === "ToolDrawer inference";
        if (mock) url = URL.createObjectURL(new Blob([source], { type: "text/javascript" }));
        super(url, options);
        if (!mock) return;
        this.addEventListener("message", ({ data }) => { if (data.result?.audio) results++; });
        const send = this.postMessage;
        this.postMessage = (message, transfer) => {
          if (message?.input?.text) requests.push({ text: message.input.text, at: performance.now() });
          return send.call(this, message, transfer);
        };
      }
    };
  }, { factor, site, gpu });
}

async function openCard(page, request, factor) {
  await mockEngine(page, factor);
  const headers = { "User-Agent": "Claude-local-QA" };
  const { resources } = await rpc(request, "resources/list", {}, headers);
  const { contents } = await rpc(request, "resources/read", { uri: resources[0].uri }, headers);
  await capture(page);
  await page.goto("/health");
  // The card bundle is self-contained. Serve artwork locally and refuse everything else.
  await page.route("**/*", route => localMedia(route) ??
    (/\/api\/(panel-)?events$/.test(route.request().url()) ? route.fallback() : route.abort()));
  await page.setContent(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
    <style>body{margin:0}iframe{display:block;width:100%;height:100vh;border:0}</style><iframe></iframe>`);
  await page.evaluate(html => {
    const frame = document.querySelector("iframe");
    window.methods = [];
    window.saves = [];
    window.addEventListener("message", event => {
      if (event.source !== frame.contentWindow || event.data?.jsonrpc !== "2.0") return;
      const { method, params, id } = event.data;
      window.methods.push(method);
      if (method === "ui/download-file") window.saves.push(params.contents[0].resource);
      if (id == null) return;
      const result = method === "ui/initialize" ? {
        protocolVersion: params.protocolVersion, hostInfo: { name: "Claude", version: "1" },
        hostCapabilities: { updateModelContext: { structuredContent: {} }, downloadFile: {} }, hostContext: {},
      } : {};
      event.source.postMessage({ jsonrpc: "2.0", id, result }, "*");
    });
    frame.srcdoc = html;
  }, contents[0].text);
  await page.waitForFunction(() => window.methods.includes("ui/notifications/initialized"), null, { timeout: 8000 });
  const result = await rpc(request, "tools/call", { name: "read_aloud", arguments: { text: script } }, headers);
  await page.evaluate(result => document.querySelector("iframe").contentWindow.postMessage({
    jsonrpc: "2.0", method: "ui/notifications/tool-result", params: result }, "*"), result);
  const frame = page.frames().find(f => f !== page.mainFrame());
  await expect(page.frameLocator("iframe").locator("#v-reader")).toHaveText(script);
  return frame;
}

// Waits until no render is in progress or requested, then returns the texts requested so far.
async function settled(frame) {
  await frame.waitForFunction(() => requests.length && requests.length === results);
  await frame.waitForTimeout(1000);
  await frame.waitForFunction(() => requests.length === results);
  return frame.evaluate(() => requests.map(r => r.text));
}

async function play(page, frame) {
  const at = await frame.evaluate(() => performance.now());
  await page.frameLocator("iframe").locator("#v-playBtn").click();
  return at;
}

// The sentences in a saved WAV, by level, with their durations.
function decode(bytes) {
  const runs = [];
  for (let i = 44; i + 1 < bytes.length; i += 2) {
    const v = Math.abs(bytes.readInt16LE(i));
    if (runs.at(-1)?.level === v) runs.at(-1).samples++;
    else runs.push({ level: v, samples: 1 });
  }
  return runs.map(r => ({ level: r.level, seconds: r.samples / 24000 }));
}

// `requested` lists every render in order. `texts` is the script that should play and export.
async function finish(page, frame, texts, requested = texts) {
  const app = page.frameLocator("iframe");
  await expect(app.locator("#v-wavBtn")).toBeEnabled({ timeout: 30_000 });
  // Each sentence was rendered once, including those rendered before Play.
  expect(await frame.evaluate(() => requests.map(r => r.text))).toEqual(requested);
  // The scheduled speech runs back to back from the first sentence.
  const log = await frame.evaluate(() => schedule);
  expect(log.map(x => x.seconds)).toEqual(texts.map(seconds));
  for (const [i, x] of log.entries()) {
    expect(x.at).toBeGreaterThanOrEqual(x.now);
    if (i) expect(x.at).toBeCloseTo(log[i - 1].at + log[i - 1].seconds, 3);
  }
  await app.locator("#v-wavBtn").click();
  await app.getByRole("button", { name: "Save via chat app" }).click();
  await page.waitForFunction(() => window.saves.length, null, { timeout: 20_000 });
  const wav = Buffer.from(await page.evaluate(() => window.saves[0].blob), "base64");
  expect(decode(wav)).toEqual(texts.map(t => ({ level: level(t), seconds: seconds(t) })));
  return log;
}

test("@voice @mcp a slow device renders ahead of Play until the rest keeps up, then plays at once without gaps", async ({ page, request }) => {
  // 1.4x slower than real time: the first sentence alone cannot cover the rest.
  const frame = await openCard(page, request, 1.4);
  const before = await settled(frame);
  expect(before.length).toBeGreaterThan(1);
  expect(before.length).toBeLessThan(sentences.length);
  expect(before).toEqual(sentences.slice(0, before.length));
  const tapped = await play(page, frame);
  const log = await finish(page, frame, sentences);
  // Speech is scheduled within the tap's own frame budget, not after another render.
  expect(log[0].perf - tapped).toBeLessThan(500);
});

test("@voice @mcp a fast device renders only the first sentence before Play", async ({ page, request }) => {
  const frame = await openCard(page, request, 0.05);
  expect(await settled(frame)).toEqual(sentences.slice(0, 1));
  const tapped = await play(page, frame);
  const log = await finish(page, frame, sentences);
  expect(log[0].perf - tapped).toBeLessThan(500);
});

test("@voice @mcp Play during the look-ahead uses the sentence in progress and renders nothing twice", async ({ page, request }) => {
  const frame = await openCard(page, request, 1.4);
  await frame.waitForFunction(() => requests.length === 2);
  await play(page, frame);
  await finish(page, frame, sentences);
});

test("@voice @mcp an edit before Play replaces look-ahead speech for changed sentences", async ({ page, request }) => {
  const frame = await openCard(page, request, 1.4);
  await frame.waitForFunction(() => requests.length === 2);
  const app = page.frameLocator("iframe");
  const edited = [sentences[0], "A cold wind rose over the water.", ...sentences.slice(2)];
  await app.locator("#v-reader").click();
  await app.locator("#v-editor").fill(edited.join(" "));
  await app.locator("#v-editor").press("Escape");
  await expect(app.locator("#v-reader")).toHaveText(edited.join(" "));
  await play(page, frame);
  // The unchanged first sentence is reused. The look-ahead's old second sentence is not played.
  await finish(page, frame, edited, [...sentences.slice(0, 2), ...edited.slice(1)]);
});

// The website renders the opening of the person's own script once they pause,
// so Play starts at once. Only where a GPU makes that cheap.
async function openSite(page, factor, gpu) {
  await mockEngine(page, factor, { site: true, gpu });
  await capture(page);
  await page.goto("/voice");
  await expect(page.locator("#v-playBtn")).toBeEnabled();
}
async function write(page, text) {
  if (await page.locator("#v-editor").isHidden()) await page.locator("#v-editBtn").click();
  await page.locator("#v-editor").fill(text);
}
const asked = page => page.evaluate(() => requests.map(r => r.text));

test("@voice the website renders the first sentence once the person pauses, and Play starts it at once", async ({ page }) => {
  await openSite(page, 0.05, true);
  // The example has its own recording. Nothing renders for it.
  await page.waitForTimeout(1000);
  expect(await asked(page)).toEqual([]);
  await write(page, "The ferry left the harbor before");
  await write(page, script);
  await expect.poll(() => asked(page)).toEqual(sentences.slice(0, 1));
  await page.waitForFunction(() => results === 1);
  // Later sentences can change without rendering the first again.
  const edited = [...sentences.slice(0, 2), "A cold wind rose over the water."];
  await write(page, edited.join(" "));
  await page.waitForTimeout(1000);
  expect(await asked(page)).toEqual(sentences.slice(0, 1));
  await page.locator("#v-editBtn").click();
  const tapped = await page.evaluate(() => performance.now());
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-wavBtn")).toBeEnabled({ timeout: 30_000 });
  expect(await asked(page)).toEqual(edited);
  const log = await page.evaluate(() => schedule);
  expect(log.map(x => x.seconds)).toEqual(edited.map(seconds));
  expect(log[0].perf - tapped).toBeLessThan(500);
});

test("@voice a changed opening replaces the website's early render", async ({ page }) => {
  await openSite(page, 0.05, true);
  await write(page, script);
  await expect.poll(() => asked(page)).toEqual(sentences.slice(0, 1));
  const opening = "Two gulls sat on the rail.";
  await write(page, [opening, ...sentences.slice(1)].join(" "));
  await expect.poll(() => asked(page)).toEqual([sentences[0], opening]);
});

test("@voice without a GPU the website renders nothing before Play", async ({ page }) => {
  await openSite(page, 0.05, false);
  await write(page, script);
  await page.waitForTimeout(1500);
  expect(await asked(page)).toEqual([]);
});

test("@voice a saved voice is ready on the next visit, so the pause still renders", async ({ page }) => {
  // Stand-in saved files. The mocked engine never reads them.
  await page.addInitScript(async names => {
    const cache = await caches.open("transformers-cache");
    for (const name of names) await cache.put("https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/main/" + name, new Response("x"));
  }, Object.keys(models["Kokoro-82M-v1.0-ONNX"].files));
  await openSite(page, 0.05, true);
  await page.reload();
  await expect(page.locator(".model-note .ready")).toHaveText("Ready on this device");
  await write(page, script);
  await expect.poll(() => asked(page), { timeout: 10_000 }).toEqual(sentences.slice(0, 1));
});
