import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { modelBucket } from "../src/tools/model-storage.js";

for (const step of ["model check", "registration lookup"]) {
  test("going offline during the " + step + " defers registration until reconnect", async t => {
    const { keepOffline, watchCode } = await import("../src/ui/offline.js?" + step);
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const window = new EventTarget();
    window.self = window.top = window;
    const urls = ["encoder.onnx", "decoder.onnx", "tokenizer.json"].map(file => "https://example.com/speech/" + file);
    const model = { bucket: modelBucket, urls };
    const pause = Promise.withResolvers(), reads = [], calls = [];
    const workers = Object.assign(new EventTarget(), {
      async getRegistration() {
        calls.push("lookup");
        if (step === "registration lookup") await pause.promise;
      },
      async register(path) { calls.push(path); return this.ready; },
      ready: Promise.resolve({ active: { postMessage: data => calls.push(data) } }),
    });
    const stand = {
      window, isSecureContext: true, location: new URL("https://example.com/transcribe"), BroadcastChannel: undefined,
      navigator: { onLine: true, serviceWorker: workers },
      caches: { async match(url, { cacheName }) {
        reads.push(url);
        if (step === "model check" && url === urls.at(-1)) await pause.promise;
        if (cacheName === modelBucket && urls.includes(url)) return new Response("saved");
      } },
    };
    for (const [name, value] of Object.entries(stand)) {
      const before = Object.getOwnPropertyDescriptor(globalThis, name);
      t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name]);
      Object.defineProperty(globalThis, name, { configurable: true, value });
    }

    watchCode();
    keepOffline(model);
    t.mock.timers.tick(1000);
    await nextTurn();
    assert.deepEqual(reads, urls);
    stand.navigator.onLine = false;
    pause.resolve();
    await nextTurn();
    assert.deepEqual(calls, step === "model check" ? [] : ["lookup"]);

    calls.length = 0;
    stand.navigator.onLine = true;
    window.dispatchEvent(new Event("online"));
    t.mock.timers.tick(1000);
    await nextTurn();
    assert.deepEqual(reads, [...urls, ...urls]);
    assert.deepEqual(calls, ["lookup", "/sw.js?auto", { keep: [], page: "/transcribe", model }]);
  });
}
