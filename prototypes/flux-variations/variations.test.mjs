import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parsePng } from "../../scripts/fixtures/encoders.mjs";
import { encode } from "../flux-product-photo/demo.mjs";
import { parseSeed, variations } from "./variations.mjs";
import { mountVariations } from "./panel.mjs";

const { revision } = JSON.parse(readFileSync(new URL("../../public/flux/manifest.json", import.meta.url)));
const picture = (shade, width = 512, height = 512) =>
  encode({ width, height, data: new Uint8ClampedArray(width * height * 4).fill(shade) });
const reference = picture(255);
const plan = { reference, prompt: "Try softer blue lighting.", seed: 0xffffffff };
const blob = picture(150);
const output = { seed: plan.seed, blob, width: 512, height: 512 };

// Open the synthetic fixture encoder's unfiltered RGBA PNG. No browser or model.
async function decode(png) {
  const { width, height, pixels } = parsePng(Buffer.from(await png.arrayBuffer()));
  return { width, height, shade: pixels[0], close() {} };
}

function harness(send) {
  const requests = [], stops = [], progress = [];
  function spawn() {
    assert.equal(stops.length, requests.length);
    return {
      postMessage(request) {
        requests.push(request);
        send(request, data => this.onmessage({ data }));
      },
      terminate() { stops.push(true); },
    };
  }
  return { requests, stops, progress, options: { spawn, decode, status: message => progress.push(message) } };
}

test("distinct, reproducible uint32 seeds use the same reference and only one worker at a time", async () => {
  const h = harness(({ seed }, reply) => {
    reply({ activity: true });
    reply({ status: "Drawing" });
    reply({ ...output, seed, blob: picture(seed & 255) });
  });
  for (let run = 0; run < 2; run++) {
    const items = await Array.fromAsync(variations(plan, h.options));
    assert.deepEqual(items.map(item => item.seed), [4294967295, 0, 1]);
    for (const item of items) {
      assert.equal(item.name, "variation-" + item.seed + ".png");
      assert.equal((await decode(item.blob)).shade, item.seed & 255);
    }
  }
  for (const [i, request] of h.requests.entries()) {
    assert.equal(request.reference, reference);
    assert.deepEqual(request, { action: "generate", reference, prompt: plan.prompt, width: 512, height: 512,
      allowDownload: false, retain: false, revision, seed: [4294967295, 0, 1][i % 3] });
  }
  assert.equal(h.stops.length, 6);
  assert.deepEqual(h.progress, Array(6).fill("Drawing"));
});

test("bad seed, count, description, shape or picture fail before dispatch", async () => {
  assert.equal(parseSeed("000"), 0);
  for (const bad of ["", " ", "1 ", "-1", "1e2", "0x10", "1.5", "4294967296", null, 0])
    assert.throws(() => parseSeed(bad), RangeError);
  const h = harness(() => assert.fail());
  for (const change of [{ seed: "0" }, { seed: 2 ** 32 }, { seed: -1 }, { count: 0 }, { count: 4 },
    { count: 2.5 }, { prompt: " " }, { width: 300 }, { reference: null }, { reference: picture(0, 15, 16) },
    { reference: new Blob(["broken"], { type: "image/png" }) }, { reference: new Blob([blob], { type: "image/jpeg" }) }])
    await assert.rejects(variations({ ...plan, ...change }, h.options).next(), /Choose|Describe/);
  assert.equal(h.requests.length, 0);
});

test("failures, mismatched replies and damaged PNGs never yield a result or leak workers", async () => {
  for (const message of [{ error: "Repair required" }, null, { ...output, seed: 0 }, { ...output, width: 1024 },
    { ...output, blob: picture(1, 24, 24) }, { ...output, blob: blob.slice(0, 50, "image/png") }]) {
    const h = harness((_, reply) => reply(message));
    await assert.rejects(variations(plan, h.options).next());
    assert.equal(h.stops.length, 1);
  }
  const h = harness(() => { throw Error("post failed"); });
  await assert.rejects(variations(plan, h.options).next(), /post failed/);
  assert.equal(h.stops.length, 1);
});

test("cancellation during rendering or checking a PNG suppresses late output", async () => {
  for (const checking of [false, true]) {
    const abort = new AbortController();
    const h = harness((_, reply) => {
      if (!checking) abort.abort();
      reply(output);
    });
    const pending = variations(plan, { ...h.options, signal: abort.signal,
      async decode(png) { abort.abort(); return decode(png); } }).next();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(h.stops.length, 1);
  }
});

test("picker → cancel → resume keeps prior results, retries a failed save and revokes previews", async t => {
  const nodes = [], requests = [], saved = [];
  function createElement(tag) {
    const node = { tag, style: {}, children: [], setAttribute(k, v) { this[k] = v; },
      removeAttribute(k) { delete this[k]; }, focus() {}, append(...items) { this.children.push(...items); },
      replaceChildren(...items) { this.children = items; }, replaceWith() {}, cloneNode: () => Object.assign(createElement(tag), { type: node.type }) };
    nodes.push(node);
    return node;
  }
  globalThis.document = { createElement };
  globalThis.createImageBitmap = decode;
  t.after(() => { delete globalThis.document; delete globalThis.createImageBitmap; });
  const revoke = t.mock.method(URL, "revokeObjectURL");
  const find = text => nodes.find(n => n.textContent === text);
  const root = createElement("section");
  const waiting = Promise.withResolvers();
  const dispose = mountVariations(root, {
    async *generate(request, { signal }) {
      requests.push(request);
      if (requests.length === 1) {
        yield { ...output, name: "variation-4294967295.png" };
        waiting.resolve();
        await new Promise(resolve => signal.addEventListener("abort", resolve, { once: true }));
        signal.throwIfAborted();
      }
      for (const seed of [0, 1]) yield { seed, blob: picture(seed + 10), name: "variation-" + seed + ".png" };
    },
    download: async (...args) => saved.push(args) > 1,
  });
  const start = find("Make 3 variations");
  assert.ok(start.disabled);
  const file = nodes.find(n => n.type === "file");
  file.files = [reference];
  await file.onchange();
  assert.equal(start.disabled, false);
  nodes.find(n => n.tag === "select").value = "512x512";
  const seed = nodes.find(n => n.inputMode === "numeric");
  seed.value = "4294967295";
  const running = start.onclick();
  await waiting.promise;
  find("Cancel").onclick();
  await running;
  assert.equal(start.textContent, "Resume");
  assert.equal(nodes.findLast(n => n.type === "file").disabled, true);
  await start.onclick();
  assert.deepEqual(requests.map(r => [r.seed, r.count]), [[4294967295, 3], [0, 2]]);
  assert.ok(requests.every(r => r.reference === reference));
  assert.ok(start.disabled);
  const saves = nodes.filter(n => n.textContent === "Save PNG");
  assert.equal(saves.length, 3);
  await saves[0].onclick();
  assert.ok(find("Couldn’t save. Try again."));
  for (const save of saves) await save.onclick();
  assert.equal(saved[1][0], blob);
  assert.deepEqual(saved.slice(1).map(([, name]) => name), ["variation-4294967295.png", "variation-0.png", "variation-1.png"]);
  assert.equal((await decode(saved[2][0])).shade, 10);
  find("Clear set").onclick();
  assert.equal(seed.value, "2");
  assert.equal(start.disabled, false);
  dispose();
  assert.equal(root.children.length, 0);
  assert.equal(new Set(revoke.mock.calls.map(c => c.arguments[0])).size, 5);
});
