import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as nextTurn } from "node:timers/promises";
import { Element } from "./helpers.mjs";
import { installModelStorage } from "../src/ui/model-storage-entry.js";
import { createModelStorage } from "../src/tools/local-model-removal.js";
import { inspectFlux } from "../src/tools/flux-inventory.js";
import { compactBucket, videoBucket } from "../src/tools/model-storage.js";
import { VIDEO_ASSETS } from "../src/tools/edit-video/assets.js";
import { webUpscaler } from "../src/tools/real-upscale.js";

class Node extends Element {
  contains(node) { return this === node || this.all().includes(node); }
}

function website(t, load) {
  const footer = new Node("footer");
  const clear = new Node("button");
  footer.append(clear);
  globalThis.document = Object.assign(new EventTarget(), {
    createElement: tag => new Node(tag),
    getElementById: id => id === "clearCacheBtn" ? clear : null,
  });
  const dispose = installModelStorage({ load });
  t.after(() => { dispose(); delete globalThis.document; });
  const details = footer.querySelector("details");
  details.open = true;
  return details;
}

test("closing before the view import resolves skips even the adapter load", async t => {
  let loads = 0;
  const details = website(t, () => { loads++; return { listLocalModels: async () => [] }; });
  const opening = details.ontoggle();
  details.open = false;
  await opening;
  assert.equal(loads, 0);
});

test("opening Saved models counts shared files once without downloads, body reads or cache changes", async t => {
  const fetch = t.mock.method(globalThis, "fetch", () => { throw Error("Offline"); });
  const files = new Map(VIDEO_ASSETS.filter(file => !file.optional && file.path.startsWith("nano/"))
    .map(file => [file.url, file.bytes]));
  const saved = [...files.values()].reduce((sum, bytes) => sum + bytes, 0);
  const size = +(saved / 1e6).toFixed(1) + " MB";
  const calls = [];
  let bodies = 0;
  const storage = new Proxy({
    match(url, { cacheName }) {
      const bytes = cacheName === videoBucket && files.get(url);
      if (!bytes && !(cacheName === compactBucket && url === webUpscaler.url)) return;
      return {
        status: 200, headers: new Headers(bytes ? { "content-length": String(bytes) } : {}),
        get body() { bodies++; throw Error("Unexpected read"); },
        arrayBuffer() { bodies++; throw Error("Unexpected read"); },
      };
    },
  }, { get(target, key) { calls.push(key); return target[key]; } });
  const details = website(t, () => createModelStorage({ storage, origin: "https://example.com" }));
  assert.deepEqual(calls, []);
  await details.ontoggle();
  await nextTurn();
  const text = details.textContent;
  assert.ok(text.includes(size + " measured. Some sizes are unavailable. Shared files count once."));
  assert.ok(text.includes(size + " shared with Remove Fillers & Pauses."));
  assert.ok(text.includes(size + " shared with Add Captions."));
  assert.match(text, /Real-ESRGAN.*Used by Image Upscaler.*Size unavailable/);
  assert.match(text, /Add Captions.*Cohere Transcribe 2 Nano.*Remove Fillers & Pauses.*Partly downloaded/);
  assert.doesNotMatch(text, /0 B|https:|FLUX|Moonshine/);
  assert.deepEqual([...new Set(calls)], ["match"]);
  assert.equal(fetch.mock.callCount(), 0);
  assert.equal(bodies, 0);
});

test("a closed disclosure cannot confirm removal while its toggle event is queued", async t => {
  const deleted = [], locksRequested = [];
  let directoryReads = 0;
  const files = new Map([[webUpscaler.url, {
    status: 200, headers: new Headers({ "content-length": String(webUpscaler.bytes) }),
  }]]);
  const locks = {
    request(name, options, run) {
      locksRequested.push([name, options]);
      return run(name === "td-klein" ? null : {});
    },
  };
  const storage = {
    match: (url, { cacheName }) => cacheName === compactBucket && files.get(url),
    has: name => name === compactBucket,
    open: () => ({
      match: url => files.get(url),
      delete(url) { deleted.push(url); return files.delete(url); },
    }),
  };
  const opfs = { getDirectory() { directoryReads++; } };
  const details = website(t, () => createModelStorage({
    storage, locks, origin: "https://example.com", fluxBeta: true,
    inspectFlux: () => inspectFlux({ locks, opfs }),
  }));
  await details.ontoggle();
  await nextTurn();
  assert.match(details.textContent, /FLUX.*Storage unavailable/);
  const actions = () => details.querySelectorAll("button").filter(node => node.getAttribute("aria-label"));
  assert.equal(actions().length, 2);
  assert.match(actions()[1].getAttribute("aria-label"), /^Repair Real-ESRGAN/);
  actions()[0].click();
  const confirm = actions()[0];
  assert.match(confirm.getAttribute("aria-label"), /^Remove model Real-ESRGAN/);
  details.open = false;
  await confirm.onclick();
  assert.deepEqual(deleted, []);
  assert.deepEqual(locksRequested, [["td-klein", { ifAvailable: true }]]);
  await details.ontoggle();
  details.open = true;
  await details.ontoggle();
  await nextTurn();
  await confirm.onclick();
  assert.deepEqual(deleted, []);
  actions()[0].click();
  await actions()[0].onclick();
  assert.deepEqual(deleted, [webUpscaler.url]);
  assert.match(details.textContent, /Removed Real-ESRGAN.*FLUX.*Storage unavailable/);
  assert.equal(directoryReads, 0);
});
