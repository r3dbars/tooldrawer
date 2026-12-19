// Long recordings: Clean Audio refuses audio past its length limit before mixing
// or denoising, builds the Original comparison only when someone asks for it, and
// Find Sound stops classifying as soon as the run is cancelled.
import test from "node:test";
import assert from "node:assert/strict";
import { registerHooks } from "node:module";

// Stand-ins for the CDN denoiser, the CDN sound classifier and the model cache.
const AUDIO_BUNDLE = /@mediapipe\/tasks-audio@[^/]+\/audio_bundle\.mjs$/;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.includes("rnnoise-wasm")) return { shortCircuit: true, url: "mock:rnnoise" };
    if (AUDIO_BUNDLE.test(specifier)) return { shortCircuit: true, url: "mock:audio-bundle" };
    if (specifier === "./cached-model.js" && context.parentURL?.endsWith("/workflow-audio.js"))
      return { shortCircuit: true, url: "mock:cached-model" };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    const sources = {
      "mock:rnnoise": "export const Rnnoise = { load: async () => globalThis.__noiseModel };",
      "mock:audio-bundle": `export const FilesetResolver = { forAudioTasks: async () => ({}) };
        export const AudioClassifier = { createFromOptions: async () => globalThis.__classifier };`,
      "mock:cached-model": "export const modelBytes = async () => new Uint8Array(4);",
    };
    if (url in sources) return { shortCircuit: true, format: "module", source: sources[url] };
    return nextLoad(url, context);
  },
});

class Node {
  constructor(tag) {
    Object.assign(this, { tagName: tag.toUpperCase(), children: [], parentNode: null, style: {}, dataset: {},
      textContent: "", paused: true, currentTime: 0, duration: NaN, readyState: 0 });
    this.classList = { add() {}, remove() {}, toggle() {} };
  }
  get firstChild() { return this.children[0] ?? null; }
  get childElementCount() { return this.children.length; }
  setAttribute() {}
  removeAttribute() {}
  addEventListener() {}
  removeEventListener() {}
  append(...nodes) {
    for (const node of nodes) {
      node.remove?.();
      node.parentNode = this;
      this.children.push(node);
    }
  }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children.splice(this.parentNode.children.indexOf(this), 1);
    this.parentNode = null;
  }
  querySelectorAll() { return []; }
  querySelector() { return null; }
  pause() { this.paused = true; }
  play() { this.paused = false; return Promise.resolve(); }
  load() {}
}
globalThis.document = {
  createElement: (tag) => new Node(tag),
  createElementNS: (_, tag) => new Node(tag),
  querySelector: () => null,
  getElementById: () => null,
  body: new Node("body"),
};
globalThis.window = globalThis;
globalThis.requestAnimationFrame ??= () => 0;
globalThis.cancelAnimationFrame ??= () => {};

const { soundTool, CLEAN_MAX_SECONDS } = await import("../src/tools/sound.js");
const { audioWorkflow } = await import("../src/tools/workflow-audio.js");

let frames = 0;
globalThis.__noiseModel = {
  frameSize: 480,
  createDenoiseState: () => ({ processFrame() { frames++; }, destroy() {} }),
};

// A decoder whose samples are never read unless the tool mixes them.
function decodes(length, rate) {
  const read = { channels: 0 };
  globalThis.OfflineAudioContext = class {
    decodeAudioData() {
      return Promise.resolve({
        numberOfChannels: 1, length, duration: length / rate, sampleRate: rate,
        getChannelData: () => (read.channels++, new Float32Array(length).fill(0.1)),
      });
    }
  };
  return read;
}

function context(id) {
  const controller = new AbortController(), urls = [];
  let shown = null;
  return {
    controller, urls, shown: () => shown,
    ctx: {
      tool: { id },
      signal: controller.signal,
      status() {},
      measure() {},
      url: (blob) => (urls.push(blob), "blob:" + urls.length),
      show: (...nodes) => (shown = nodes),
      openLocal() {},
      cleanup() {},
    },
  };
}

test("Clean Audio refuses a recording past its limit before mixing or denoising it", async () => {
  assert.equal(CLEAN_MAX_SECONDS, 600, "matches the audio edit limit in workflow-audio.js");
  const read = decodes(48000 * CLEAN_MAX_SECONDS + 1, 48000);
  frames = 0;
  const { ctx, shown } = context("clean-audio");
  const error = await soundTool(ctx, new File([new Uint8Array(8)], "fictional-long-walk.wav")).then(() => null, (e) => e);
  assert.equal(error?.code, "too_large");
  assert.match(error.message, /^Choose a recording up to 10 minutes long/);
  assert.equal(read.channels, 0, "no full-length copy is mixed");
  assert.equal(frames, 0, "nothing is denoised");
  assert.equal(shown(), null);
});

test("Clean Audio builds the interleaved comparison only when Original is first chosen", async () => {
  let contexts = 0;
  globalThis.AudioContext = class {
    constructor() { contexts++; this.state = "running"; this.currentTime = 0; this.destination = {}; }
    createChannelSplitter() { return { connect() {} }; }
    createGain() { return { gain: { value: 0, setValueAtTime() {}, setTargetAtTime() {} }, connect() {} }; }
    createMediaElementSource() { return { connect() {} }; }
    suspend() { return Promise.resolve(); }
    resume() { return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
  };
  try {
    decodes(48000 * 2, 48000);
    const { ctx, urls, shown } = context("clean-audio");
    await soundTool(ctx, new File([new Uint8Array(8)], "fictional-porch.wav"));
    assert.equal(contexts, 0, "no comparison before Original is chosen");
    assert.deepEqual(urls.map((file) => file.name), ["clean.wav"]);
    const [compare] = shown();
    const [before, after] = compare.children;
    const player = findAudio(shown());
    assert.equal(player.src, "blob:1");

    before.onclick();
    assert.equal(contexts, 1);
    assert.equal(urls.length, 2, "one interleaved preview");
    assert.equal(player.src, "blob:2", "the player moves to the comparison");
    after.onclick();
    before.onclick();
    assert.equal(contexts, 1, "the comparison is built once");
    assert.equal(urls.length, 2);
    assert.equal(player.src, "blob:2", "later switches only change the mix");
  } finally {
    delete globalThis.AudioContext;
  }
});

function findAudio(nodes) {
  for (const node of nodes) {
    if (node.tagName === "AUDIO") return node;
    const found = findAudio(node.children ?? []);
    if (found) return found;
  }
  return null;
}

test("Find Sound stops classifying on cancel and builds no clips", async () => {
  decodes(16000 * 30, 16000);
  const { ctx, controller, shown } = context("find-sound");
  let classified = 0, closed = false;
  globalThis.__classifier = {
    classify() {
      if (++classified === 3) controller.abort(new Error("Cancelled by test"));
      return [{ classifications: [{ categories: [{ categoryName: "Speech" }] }] }];
    },
    close() { closed = true; },
  };
  await assert.rejects(audioWorkflow(ctx, new File([new Uint8Array(8)], "fictional-yard.wav")), /Cancelled by test/);
  assert.equal(classified, 3, "no frame is classified after cancel");
  assert.equal(closed, true, "the classifier is released");
  assert.equal(shown(), null, "no clips are built");
});
