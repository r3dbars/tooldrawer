import { capture } from "./capture-metrics.mjs";
import { test, expect, rpc, localMedia, download } from "./fixture.mjs";
import { siteTools } from "../../src/worker/site-tools.js";
import models from "../../src/tools/model-files.json" with { type: "json" };

// A chat card renders the start of its script before Play. A mocked inference
// worker sets the device speed. Everything else is real: the card bundle, the
// forecast, SpeechQueue on the audio clock and the WAV sent to the host.
// Each sentence is a square wave whose level identifies its text and voice, so
// the export shows which sentences it holds, in what voice and in what order.
const script = "The ferry left the harbor before sunrise. Gulls followed it past the old stone pier. " +
  "A deckhand coiled the ropes and checked the weather. By noon the island was a thin blue line. " +
  "Everyone on board was ready for the long crossing home.";
const sentences = script.match(/[^.]+\./g).map(s => s.trim());
const level = (text, voice = "af_heart") => { let h = 0; for (const c of voice + text) h = (h * 31 + c.charCodeAt(0)) % 997; return 2000 + h * 25; };
const seconds = text => text.split(" ").length * 0.25;

// The stand-in engine, in a chat card's frame or on the website itself. `gpu`
// answers for the adapter: true for a hardware one, false for none. A page can
// set `loseGPU` to fail its next GPU render halfway, as a lost device does.
// `load` is how long the model takes to load, in milliseconds.
async function mockEngine(page, factor, { site = false, gpu = false, load = 0 } = {}) {
  await page.addInitScript(({ factor, site, gpu, load }) => {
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
      let loaded = false;
      onmessage = async ({data:{input, gpu, lose}}) => {
        if (!loaded && ${load}) await new Promise(done => setTimeout(done, ${load}));
        if (!loaded) postMessage({progress:{phase:"ready",gpu}});
        loaded = true;
        if (input === null || input.prepare) return postMessage({result:{}});
        let h = 0;
        for (const c of input.voice + input.text) h = (h * 31 + c.charCodeAt(0)) % 997;
        const level = 2000 + h * 25, seconds = input.text.split(" ").length * 0.25;
        if (lose) return setTimeout(() => postMessage({error:"A valid external Instance reference no longer exists.",
          errorName:"Error", errorCode:"webgpu_device_lost", errorStage:"model_infer"}), seconds * 500 * factor);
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
        this.addEventListener("message", ({ data }) => { if (data.result?.audio || data.error) results++; });
        const send = this.postMessage;
        this.postMessage = (message, transfer) => {
          const { input, gpu } = message ?? {};
          if (!input?.text) return send.call(this, message, transfer);
          const lose = gpu && window.loseGPU;
          if (lose) window.loseGPU = false;
          requests.push({ text: input.text, voice: input.voice, gpu, at: performance.now() });
          return send.call(this, { ...message, lose }, transfer);
        };
      }
    };
  }, { factor, site, gpu, load });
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
  await app.getByRole("dialog", { name: "Save file" }).getByRole("button", { name: "Save", exact: true }).click();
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
async function openSite(page, factor, gpu, load) {
  await mockEngine(page, factor, { site: true, gpu, load });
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

// What the engine was asked for, as [text, voice], and whether on the GPU.
const renders = page => page.evaluate(() => requests.map(r => [r.text, r.voice]));
const backends = page => page.evaluate(() => requests.map(r => r.gpu));
// Wait for the engine's next request as it is made, not on a later poll.
const starts = (page, n) => page.waitForFunction(n => requests.length === n, n, { polling: 20 });
// Long enough for a pause, a render and whatever that render sets off.
const idle = async (page, ms = 1000) => {
  await page.waitForTimeout(ms);
  await page.waitForFunction(() => requests.length === results);
};
const heard = (texts, voice, speed = 1) => texts.map(t => ({ level: level(t, voice), seconds: seconds(t) / speed }));
const save = page => download(page, page.locator("#v-wavBtn"), /\.wav$/);
const saved = async page => decode(await save(page));
async function pickVoice(page, name) {
  if (!await page.locator("details.voices").evaluate(d => d.open)) await page.locator("details.voices summary").click();
  await page.locator(`#v-keys .key[aria-label^="${name},"]`).click();
}
async function sample(page, id) {
  if (await page.locator("#v-chips").isHidden()) await page.locator("#v-examples").click();
  await page.locator(`[data-sample="${id}"]`).click();
}
async function model(page, value) {
  if (!await page.locator("details.voices").evaluate(d => d.open)) await page.locator("details.voices summary").click();
  if (await page.locator("#v-model").isHidden()) await page.locator("#v-options").click();
  await page.locator("#v-model").selectOption(value);
}
async function openTool(page, id) {
  await page.locator("#toolSwitch").click();
  await page.locator("#drawerSearch").fill(siteTools.find(t => t.id === id).name);
  await page.locator(`.dr-item[data-tool="${id}"]`).first().click();
  await expect(page.locator("main:visible")).toHaveAttribute("data-panel", id);
}
const setHidden = (page, hidden) => page.evaluate(hidden => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => hidden ? "hidden" : "visible" });
  document.dispatchEvent(new Event("visibilitychange"));
}, hidden);
async function playAll(page, texts, voice, speed) {
  await page.evaluate(() => { schedule.length = 0; });
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-wavBtn")).toBeEnabled({ timeout: 30_000 });
  await expect(page.locator("#v-err")).toBeHidden();
  expect(await saved(page)).toEqual(heard(texts, voice, speed));
}
// Every report the page sends, basic ones included.
async function reports(page) {
  const events = [];
  page.on("request", r => {
    if (r.method() !== "POST" || !/\/api\/(panel-)?events$/.test(r.url())) return;
    const body = JSON.parse(r.postData());
    events.push(...(body.events ?? body));
  });
  return events;
}
const [first, ...rest] = sentences;

// Real key presses, about eight a second.
async function type(page, text) {
  await page.locator("#v-editor").press("End");
  for (const c of text) {
    await page.keyboard.press(c === " " ? "Space" : c);
    await page.waitForTimeout(110);
  }
}

test("@voice steady typing renders nothing until the person pauses, even as the voice finishes loading", async ({ page }) => {
  // A 0.1 to 0.7 s render, so a fragment would end while the typing goes on.
  await openSite(page, 0.4, true, 1200);
  await write(page, "");
  await type(page, first + " Gu");
  expect(await asked(page)).toEqual([]);
  await idle(page);
  expect(await asked(page)).toEqual([first]);
});

test("@voice typing on during an early render starts no other until the next pause", async ({ page }) => {
  await openSite(page, 0.4, true);
  await write(page, "The ferry left");
  await starts(page, 1);
  await type(page, first.slice(14));
  expect(await asked(page)).toEqual(["The ferry left"]);
  await idle(page);
  expect(await asked(page)).toEqual(["The ferry left", first]);
});

test("@voice stepping through voices renders only the one the person stops on", async ({ page }) => {
  await openSite(page, 0.4, true);
  await write(page, script);
  await starts(page, 1);
  await page.locator("details.voices summary").click();
  await page.locator('#v-keys .key[aria-checked="true"]').focus();
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("ArrowRight");
    await page.waitForTimeout(150);
  }
  await idle(page);
  expect(await renders(page)).toEqual([[first, "af_heart"], [first, "bm_george"]]);
  await page.keyboard.press("Escape");
  await playAll(page, sentences, "bm_george");
  expect(await renders(page)).toEqual([[first, "af_heart"], ...sentences.map(t => [t, "bm_george"])]);
});

test("@voice a voice changed before, during and after an early render is the only one heard", async ({ page }) => {
  await openSite(page, 0.4, true);
  // Before: within the pause.
  await write(page, script);
  await pickVoice(page, "Bella");
  await starts(page, 1);
  // During.
  await pickVoice(page, "Nova");
  await expect.poll(() => renders(page)).toEqual([[first, "af_bella"], [first, "af_nova"]]);
  await idle(page);
  // After, with Play straight away.
  await pickVoice(page, "Sky");
  await playAll(page, sentences, "af_sky");
  expect(await renders(page)).toEqual([[first, "af_bella"], [first, "af_nova"], ...sentences.map(t => [t, "af_sky"])]);
  // Back to a voice whose early render was replaced: nothing stale plays.
  await pickVoice(page, "Bella");
  await playAll(page, sentences, "af_bella");
});

test("@voice Play right after a voice change during the early render plays only the new voice", { tag: "@required" }, async ({ page }) => {
  await openSite(page, 0.6, true);
  await write(page, script);
  await starts(page, 1);
  await pickVoice(page, "Bella");
  await playAll(page, sentences, "af_bella");
  expect(await renders(page)).toEqual([[first, "af_heart"], ...sentences.map(t => [t, "af_bella"])]);
});

test("@voice an opening edited during its early render is not the one that plays", async ({ page }) => {
  await openSite(page, 0.6, true);
  await write(page, script);
  await starts(page, 1);
  const edited = ["Two gulls sat on the rail.", ...rest];
  await write(page, edited.join(" "));
  await playAll(page, edited);
  expect(await asked(page)).toEqual([first, ...edited]);
});

test("@voice Play within the pause or during the early render renders each sentence once", async ({ page }) => {
  await openSite(page, 0.6, true);
  await write(page, script);
  await playAll(page, sentences);
  expect(await asked(page)).toEqual(sentences);
  await page.locator("#v-playBtn").click();
  const other = ["Two gulls sat on the rail.", "The deck was wet and cold."];
  await write(page, other.join(" "));
  await starts(page, sentences.length + 1);
  await playAll(page, other);
  await idle(page);
  expect(await asked(page)).toEqual([...sentences, ...other]);
});

test("@voice a saved WAV is the same with and without an early render", async ({ page, context }) => {
  await openSite(page, 0.2, true);
  await write(page, script);
  await expect.poll(() => page.evaluate(() => results)).toBe(1);
  const early = await save(page);
  expect(await asked(page)).toEqual(sentences);
  const plain = await context.newPage();
  await openSite(plain, 0.2, true);
  await write(plain, script);
  const late = await save(plain);
  // Nothing ran before Save here.
  expect(await plain.evaluate(() => requests.length)).toBe(sentences.length);
  expect(early.equals(late)).toBe(true);
  expect(decode(early)).toEqual(heard(sentences));
});

test("@voice undoing a sample brings back the draft's early render", async ({ page }) => {
  await openSite(page, 0.05, true);
  await write(page, script);
  await page.waitForFunction(() => results === 1);
  await sample(page, "draft");
  await idle(page);
  await page.locator("#v-undoSample").click();
  await idle(page);
  expect(await asked(page)).toEqual([first]);
  await playAll(page, sentences);
  expect(await asked(page)).toEqual(sentences);
});

test("@voice a speed change renders nothing again, and the file is what was heard at that speed", async ({ page }) => {
  await openSite(page, 0.05, true);
  await write(page, script);
  await expect.poll(() => page.evaluate(() => results)).toBe(1);
  for (let i = 0; i < 3; i++) await page.locator("#v-speed").click();
  await expect(page.locator("#v-speed")).toHaveAccessibleName("Playback speed: 0.8×");
  await idle(page);
  expect(await asked(page)).toEqual([first]);
  // The file has every sentence once, in order, each as long as 0.8× makes it.
  await playAll(page, sentences, undefined, 0.8);
  expect(await page.evaluate(() => schedule.map(x => x.seconds))).toEqual(sentences.map(t => seconds(t) / 0.8));
  expect(await asked(page)).toEqual(sentences);
  // Back at 1×, the same take saves at its own length. Still nothing renders again.
  await page.locator("#v-speed").click();
  await expect(page.locator("#v-speed")).toHaveAccessibleName("Playback speed: 1×");
  expect(await saved(page)).toEqual(heard(sentences));
  expect(await asked(page)).toEqual(sentences);
});

test("@voice switching the model during an early render plays one model's speech", async ({ page }) => {
  await openSite(page, 0.6, true);
  await write(page, script);
  await starts(page, 1);
  await model(page, "small");
  await page.waitForTimeout(1500);
  expect(await asked(page)).toEqual([first]);
  await playAll(page, sentences);
  expect(await backends(page)).toEqual([true, ...sentences.map(() => false)]);
  // And back. The CPU's sentences are not mixed into the GPU's.
  await model(page, "fast");
  await page.waitForTimeout(1000);
  await playAll(page, sentences);
  expect(await backends(page)).toEqual([true, ...sentences.map(() => false), ...sentences.map(() => true)]);
});

test("@voice leaving for Speech to Text and coming back plays the draft once", async ({ page }) => {
  await openSite(page, 0.6, true);
  // Leave during the early render, which stops with the tool.
  await write(page, script);
  await starts(page, 1);
  await openTool(page, "transcribe");
  await page.waitForTimeout(1500);
  expect(await asked(page)).toEqual([first]);
  await openTool(page, "voice");
  await page.waitForTimeout(1000);
  await playAll(page, sentences);
  expect(await asked(page)).toEqual([first, ...sentences]);
  // Leave after it. The finished sentence is still there to play.
  await page.evaluate(() => { requests.length = results = 0; });
  const other = ["Two gulls sat on the rail.", "The deck was wet and cold."];
  await write(page, other.join(" "));
  await page.waitForFunction(() => results === 1);
  await openTool(page, "transcribe");
  await openTool(page, "voice");
  await playAll(page, other);
  expect(await asked(page)).toEqual(other);
});

test("@voice a hidden tab renders nothing early", async ({ page }) => {
  await openSite(page, 1.4, true);
  await write(page, script);
  await setHidden(page, true);
  await page.waitForTimeout(1500);
  expect(await asked(page)).toEqual([]);
  await setHidden(page, false);
  await write(page, script + " The end.");
  await expect.poll(() => asked(page)).toEqual([first]);
  await setHidden(page, true);
  await page.waitForTimeout(4000);
  expect(await asked(page)).toEqual([first]);
  await setHidden(page, false);
  await playAll(page, [...sentences, "The end."]);
  expect(await asked(page)).toEqual([...sentences, "The end."]);
});

test("@voice losing the GPU during an early render moves to the CPU, and Play keeps what the CPU read", async ({ page }) => {
  await openSite(page, 0.4, true);
  await page.evaluate(() => { window.loseGPU = true; });
  await write(page, script);
  await expect.poll(() => backends(page)).toEqual([true, false]);
  await idle(page, 2000);
  await expect(page.locator("#v-err")).toBeHidden();
  await playAll(page, sentences);
  expect(await asked(page)).toEqual([first, ...sentences]);
  // The voice is on the CPU now, so nothing else renders early.
  const opening = "Two gulls sat on the rail.";
  await write(page, [opening, ...rest].join(" "));
  await idle(page, 1500);
  expect(await asked(page)).toEqual([first, ...sentences]);
  await playAll(page, [opening, ...rest]);
  expect(await asked(page)).toEqual([first, ...sentences, opening]);
  expect((await backends(page)).filter(Boolean)).toHaveLength(1);
});

test("@voice Play while the early render loses the GPU plays each word once, all from the CPU", { tag: "@required" }, async ({ page }) => {
  const events = await reports(page);
  await openSite(page, 0.6, true);
  await page.evaluate(() => { window.loseGPU = true; });
  await write(page, script);
  await starts(page, 1);
  await playAll(page, sentences);
  // The CPU reads the lost sentence once, for Play.
  expect(await asked(page)).toEqual([first, ...sentences]);
  expect(await backends(page)).toEqual([true, ...sentences.map(() => false)]);
  const log = await page.evaluate(() => schedule);
  expect(log.map(x => x.seconds)).toEqual(sentences.map(seconds));
  const finished = () => events.filter(e => e.event === "run_finished");
  await expect.poll(() => finished().length, { timeout: 30_000 }).toBe(1);
  expect(finished()[0]).toMatchObject({ action: "ready", backend: "wasm", fallback: true });
});

test("@voice losing the GPU on a later early sentence starts the script again on the CPU", async ({ page }) => {
  // Slower than speech, so the early render goes on past the first sentence.
  await openSite(page, 1.4, true);
  await write(page, script);
  await starts(page, 1);
  await page.evaluate(() => { window.loseGPU = true; });
  await expect.poll(() => backends(page), { timeout: 20_000 }).toEqual([true, true, false]);
  await playAll(page, sentences);
  expect(await asked(page)).toEqual([first, rest[0], rest[0], ...sentences]);
  expect((await backends(page)).slice(2)).toEqual([false, ...sentences.map(() => false)]);
});

test("@voice clearing saved models during an early render leaves nothing to play by mistake", async ({ page }) => {
  await openSite(page, 0.6, true);
  await write(page, script);
  await starts(page, 1);
  await page.locator("#v-editBtn").click();
  await page.getByRole("button", { name: "How it works" }).click();
  await page.getByRole("button", { name: "Clear cache" }).click();
  await expect(page.getByRole("button", { name: "Clear cache" })).toBeEnabled();
  await page.waitForTimeout(1000);
  expect(await asked(page)).toEqual([first]);
  await page.keyboard.press("Escape");
  await playAll(page, sentences);
  expect(await asked(page)).toEqual([first, ...sentences]);
});

test("@voice odd openings: unreadable, one word, and ten thousand words", async ({ page }) => {
  await openSite(page, 0.05, true);
  await write(page, "Привет, друзья.");
  await idle(page);
  expect(await asked(page)).toEqual([]);
  // The unreadable opening rides with the next sentence, as Play would read it.
  await write(page, "Привет, друзья. " + script);
  await expect.poll(() => asked(page)).toEqual([first]);
  await page.locator("#v-playBtn").click();
  await expect(page.locator("#v-wavBtn")).toBeEnabled({ timeout: 30_000 });
  expect(await asked(page)).toHaveLength(sentences.length);
  await page.locator("#v-playBtn").click();
  await page.evaluate(() => { requests.length = results = 0; });
  await write(page, "Hello");
  await expect.poll(() => asked(page)).toEqual(["Hello"]);
  await playAll(page, ["Hello"]);
  expect(await asked(page)).toEqual(["Hello"]);
  await page.evaluate(() => { requests.length = results = 0; });
  await write(page, Array.from({ length: 910 }, (_, i) => `Line ${i} of the log says the sea was calm today.`).join(" "));
  await idle(page, 3000);
  expect(await asked(page)).toEqual(["Line 0 of the log says the sea was calm today."]);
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

for (const detailed of [false, true]) {
  test("@voice @telemetry an early render counts as neither a run nor a play, " + (detailed ? "detailed" : "basic"), async ({ page }) => {
    const events = await reports(page);
    await page.addInitScript(on => { if (on) localStorage.setItem("td-metrics-v1", "on"); }, detailed);
    await openSite(page, 0.05, true);
    await write(page, script);
    // The model's first use is reported, so the reports are past the early render.
    const kinds = () => events.map(e => e.event + ":" + e.action);
    await expect.poll(kinds, { timeout: 30_000 }).toContain("model_load:first_infer");
    expect(kinds().filter(k => /^(run_|playback|first_value|issue|artifact)/.test(k))).toEqual([]);
    await page.locator("#v-editBtn").click();
    await page.locator("#v-playBtn").click();
    await expect(page.locator("#v-wavBtn")).toBeEnabled({ timeout: 30_000 });
    await expect.poll(kinds, { timeout: 30_000 }).toContain("run_finished:ready");
    expect(kinds().filter(k => k.startsWith("run_started"))).toHaveLength(1);
    expect(kinds().filter(k => k.startsWith("run_finished"))).toEqual(["run_finished:ready"]);
    if (detailed) expect(kinds().filter(k => k === "playback:started")).toHaveLength(1);
  });
}

for (const [name, setup] of [
  ["without a GPU", null],
  ["with data saver on", () => Object.defineProperty(navigator, "connection", { value: { saveData: true, effectiveType: "4g" } })],
  ["on a phone", () => Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 (Linux; Android 16; Pixel 9) AppleWebKit/537.36 Chrome/145.0.0.0 Mobile Safari/537.36" })],
  ["with the CPU voice chosen", () => localStorage.setItem("tooldrawer:voice-model", "small")],
]) {
  test("@voice " + name + " the website renders nothing before Play", async ({ page }) => {
    if (setup) await page.addInitScript(setup);
    await openSite(page, 0.05, !!setup);
    await write(page, script);
    await page.waitForTimeout(1500);
    expect(await asked(page)).toEqual([]);
    await playAll(page, sentences);
    expect(await asked(page)).toEqual(sentences);
    // Nor once the model has loaded.
    await write(page, "Two gulls sat on the rail. " + script);
    await page.waitForTimeout(1500);
    expect(await asked(page)).toEqual(sentences);
  });
}
