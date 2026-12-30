// Peak-RAM cleanup: PNG worker canvases, WASM thread blobs, and parked workers
// on a hidden tab. Stand-ins only; nothing is downloaded.
import test from "node:test";
import assert from "node:assert/strict";
import { encodePng } from "../src/tools/encode-png.js";
import { analyzeSpeech } from "../src/tools/edit-video/precise.js";

const RATE = 16000;
const signal = () => new AbortController().signal;
const chunk = (text, start, end) => ({ text, timestamp: [start, end] });
const said = (...chunks) => ({ text: chunks.map((c) => c.text).join(" "), chunks });

function stage({ asset } = {}) {
  const log = { tensors: 0, env: { backends: { onnx: { wasm: {} } } } };
  const hold = obj => {
    log.tensors++;
    obj.dispose = () => { if (!obj.dropped) { obj.dropped = true; log.tensors--; } };
    return obj;
  };
  const pack = out => {
    for (const value of Object.values(out)) if (value && typeof value === "object" && value.data) hold(value);
    return out;
  };
  const speech = t => (t < 1 || t >= 2.5 ? 0.95 : 0.02);
  let silero = 0;
  const models = {
    silero: () => pack({ output: { data: [speech((silero++) * 512 / RATE)] }, stateN: { data: new Float32Array(256) } }),
    nemo80_vad_conv: () => pack({ features: { data: new Float32Array(8) }, features_lens: { data: [1] } }),
    firered_conv: () => pack({ features: { data: new Float32Array(8) }, features_lens: { data: [1] } }),
    marble: () => pack({ logits: { data: Float32Array.from({ length: 1002 }, (_, i) => (i % 2 ? (speech((i >> 1) / 50) > 0.5 ? 4 : -4) : 0)) } }),
    fire: () => pack({ probabilities: { data: Float32Array.from({ length: 1000 }, (_, i) => speech(i / 100)) } }),
    clarity: () => pack({ probs: { data: new Float32Array(600 * 5) } }),
    sounds: () => pack({ logits: { data: new Float32Array(30) } }),
    speakers: () => pack({ logits: { data: new Float32Array(589 * 7).fill(-9) } }),
  };
  const pipe = Object.assign(async () => said(chunk("Hello.", 0.1, 1), chunk("Goodbye.", 2.5, 3.9)), {
    processor: { feature_extractor: { split_audio: pcm => [pcm] } },
    dispose: async () => {},
  });
  const runtime = {
    transformers: async () => ({ env: log.env, pipeline: async () => {
      for (const file of ["config.json", "onnx/encoder_model_q4.onnx_data"])
        await (await log.env.fetch(log.env.localModelPath + "nano/" + file)).arrayBuffer();
      return pipe;
    } }),
    ort: async () => ({ env: { wasm: {} }, Tensor: class {
      constructor(type, data, dims) { hold(this); Object.assign(this, { type, data, dims }); }
    }, InferenceSession: { create: async bytes => {
      const name = new TextDecoder().decode(bytes).replace(".onnx", "");
      return { run: async () => models[name](), release: async () => {} };
    } } }),
  };
  const fetchAsset = asset ?? (async (path, s, progress, note) => {
    note?.({ stage: "cache_miss" });
    progress(1);
    return new TextEncoder().encode(path);
  });
  return { log, options: { base: "https://example.com/runtime/", fetchAsset, runtime } };
}

function tone() {
  const pcm = new Float32Array(4 * RATE);
  for (let i = 0; i < pcm.length; i++) pcm[i] = (i < RATE || i >= 2.5 * RATE ? 0.3 : 0.0001) * (i % 2 ? 1 : -1);
  return pcm;
}

test("blob URLs and scratch canvases are let go after the job that needed them", async t => {
  await t.test("Safari's PNG worker frees its canvas and the script blob as soon as it answers", async t => {
    const canvases = [], created = [], revoked = [], workers = [];
    const blobs = new Map();
    const previous = {
      navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
      Worker: globalThis.Worker,
      OffscreenCanvas: globalThis.OffscreenCanvas,
      createImageBitmap: globalThis.createImageBitmap,
      createObjectURL: URL.createObjectURL,
      revokeObjectURL: URL.revokeObjectURL,
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Version/17.0 Safari/605.1.15" },
    });
    URL.createObjectURL = blob => {
      const url = "blob:png-" + created.length;
      created.push(url);
      blobs.set(url, blob);
      return url;
    };
    URL.revokeObjectURL = url => { revoked.push(url); };
    globalThis.createImageBitmap = async canvas => ({ width: canvas.width, height: canvas.height });
    globalThis.OffscreenCanvas = class {
      constructor(width, height) { Object.assign(this, { width, height }); canvases.push(this); }
      getContext() { return { transferFromImageBitmap() {} }; }
      async convertToBlob() { return new Blob(["png"]); }
    };
    globalThis.Worker = class {
      constructor(url) {
        this.script = blobs.get(url);
        workers.push(this);
      }
      postMessage(data) {
        queueMicrotask(async () => {
          const source = await this.script.text();
          const onmessage = new Function("OffscreenCanvas", "postMessage", source + "\nreturn onmessage;")(
            globalThis.OffscreenCanvas, payload => this.onmessage?.({ data: payload }));
          await onmessage({ data });
        });
      }
      terminate() { this.dead = true; }
    };
    t.after(() => {
      previous.navigator ? Object.defineProperty(globalThis, "navigator", previous.navigator) : delete globalThis.navigator;
      globalThis.Worker = previous.Worker;
      globalThis.OffscreenCanvas = previous.OffscreenCanvas;
      globalThis.createImageBitmap = previous.createImageBitmap;
      URL.createObjectURL = previous.createObjectURL;
      URL.revokeObjectURL = previous.revokeObjectURL;
    });

    const blob = await encodePng({ width: 12, height: 8 });
    assert.equal(await blob.text(), "png");
    assert.equal(created.length, 1);
    assert.deepEqual(revoked, created);
    assert.equal(workers[0].dead, true);
    assert.ok(canvases.length && canvases.every(c => c.width === 0 && c.height === 0));
  });

  await t.test("Chrome never starts the PNG worker, so the page keeps no script blob", async t => {
    const created = [];
    const previous = {
      navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
      createObjectURL: URL.createObjectURL,
    };
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/140.0.0.0 Safari/537.36" },
    });
    URL.createObjectURL = () => { created.push("blob:png"); return "blob:png"; };
    t.after(() => {
      previous.navigator ? Object.defineProperty(globalThis, "navigator", previous.navigator) : delete globalThis.navigator;
      URL.createObjectURL = previous.createObjectURL;
    });
    assert.equal(await encodePng({ width: 4, height: 4 }), null);
    assert.deepEqual(created, []);
  });

  await t.test("extra WASM threads revoke their blob URL when speech analysis ends or fails", async t => {
    const created = [], revoked = [];
    const previous = {
      isolated: Object.getOwnPropertyDescriptor(globalThis, "crossOriginIsolated"),
      navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator"),
      fetch: globalThis.fetch,
      createObjectURL: URL.createObjectURL,
      revokeObjectURL: URL.revokeObjectURL,
    };
    Object.defineProperty(globalThis, "crossOriginIsolated", { configurable: true, value: true });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: { userAgent: "Macintosh", platform: "MacIntel", maxTouchPoints: 0, hardwareConcurrency: 8 },
    });
    globalThis.fetch = async () => new Response("worker-source", { status: 200 });
    URL.createObjectURL = () => { created.push("blob:wasm"); return "blob:wasm"; };
    URL.revokeObjectURL = url => revoked.push(url);
    t.after(() => {
      previous.isolated ? Object.defineProperty(globalThis, "crossOriginIsolated", previous.isolated) : delete globalThis.crossOriginIsolated;
      previous.navigator ? Object.defineProperty(globalThis, "navigator", previous.navigator) : delete globalThis.navigator;
      globalThis.fetch = previous.fetch;
      URL.createObjectURL = previous.createObjectURL;
      URL.revokeObjectURL = previous.revokeObjectURL;
    });

    const ok = stage();
    await analyzeSpeech(tone(), () => {}, signal(), ok.options);
    assert.equal(created.length, 1);
    assert.deepEqual(revoked, ["blob:wasm"]);
    assert.equal(ok.log.tensors, 0);

    created.length = revoked.length = 0;
    const broken = stage({ asset: async path => {
      if (path === "fire.onnx") throw Object.assign(new Error("Model download failed with HTTP 503"), { code: "fetch_failed", status: 503 });
      return new TextEncoder().encode(path);
    } });
    await assert.rejects(analyzeSpeech(tone(), () => {}, signal(), broken.options), { code: "fetch_failed" });
    assert.equal(created.length, 1);
    assert.deepEqual(revoked, ["blob:wasm"]);
  });
});
