import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as nextTurn } from "node:timers/promises";
import { momentsBucket } from "../src/tools/model-storage.js";
import { keepOffline, watchCode } from "../src/ui/offline.js";

test("an open tab retries the offline save with the replacement service worker", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const location = new URL("https://example.com/find-moments?text=private#selection");
  const runtime = location.origin + "/edit-video-runtime/moments-worker.js?v=123456abcdef";
  const urls = ["onnx/model_quantized.onnx", "tokenizer.json"].map(file => location.origin + "/models/" + file);
  const model = { bucket: momentsBucket, urls };
  const sent = [], worker = name => ({ postMessage: message => sent.push([name, message]) });
  let site = { active: worker("first") }, channel;
  const workers = Object.assign(new EventTarget(), {
    controller: site.active, ready: Promise.resolve(site),
    getRegistration: async () => site, register: async () => site,
  });
  const window = new EventTarget();
  window.self = window.top = window;
  const stand = {
    window, location, isSecureContext: true, navigator: { onLine: true, serviceWorker: workers },
    caches: { match: async (url, { cacheName }) => cacheName === model.bucket && urls.includes(url) && new Response("saved") },
    BroadcastChannel: class { constructor() { channel = this; } },
    PerformanceObserver: class { observe() {} },
  };
  for (const [key, value] of Object.entries(stand)) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  const flush = async () => { t.mock.timers.tick(1000); await nextTurn(); };
  watchCode();
  keepOffline(model);
  await flush();

  // The tool reports a library while offline. On reconnect, ready still names the first registration.
  stand.navigator.onLine = false;
  channel.onmessage({ data: [runtime] });
  await flush();
  site = { active: null, installing: worker("replacement") };
  stand.navigator.onLine = true;
  window.dispatchEvent(new Event("online"));
  await flush();
  workers.controller = site.active = site.installing;
  site.installing = null;
  workers.dispatchEvent(new Event("controllerchange"));
  await flush();

  assert.deepEqual(sent, [
    ["first", { keep: [], page: "/find-moments", model }],
    ["replacement", { installModel: model }],
    ["replacement", { keep: [runtime], page: "/find-moments", model }],
  ]);

  // A tab missed Clear cache while its lookup was paused.
  const held = Promise.withResolvers(), register = t.mock.method(workers, "register");
  workers.getRegistration = () => held.promise;
  workers.dispatchEvent(new Event("controllerchange"));
  await flush();
  stand.caches.match = async () => undefined;
  window.dispatchEvent(new Event("online"));
  held.resolve({ active: { scriptURL: location.origin + "/sw.js" } });
  await nextTurn();
  await flush();
  assert.equal(register.mock.callCount(), 0);
});
