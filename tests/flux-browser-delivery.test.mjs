import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const asset = name => readFileSync(new URL("../public/flux/" + name, import.meta.url), "utf8");
const source = asset("delivery.js");
const manifest = JSON.parse(asset("manifest.json"));
const block = 4 * 1024 ** 2;
const name = "tokenizer/tokenizer.json", total = manifest.files[name].bytes;
const base = "https://huggingface.co/black-forest-labs/FLUX.2-klein-4B/resolve/" + manifest.revision + "/";
const interrupted = /^Error: Download interrupted\. Retry to resume\.$/;

function worker(fetch, timers = {}) {
  const self = {};
  runInNewContext(source, { self, fetch, Response, URL, AbortController, setTimeout, clearTimeout, ...timers });
  return self.fetchFluxPart;
}

function reply(start, end, chunks, overrides = {}) {
  return {
    type: "cors", status: 206, url: base + name,
    headers: new Headers({ "Content-Range": "bytes " + start + "-" + (end - 1) + "/" + total }),
    body: new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(chunk);
        controller.close();
      },
    }),
    ...overrides,
  };
}

test("classic worker sends nothing until called and rejects unpinned paths, revisions and indices", async () => {
  let calls = 0;
  const part = worker(() => { calls++; });
  for (const path of ["../tokenizer/tokenizer.json", name + "?prompt=example", "constructor", "other/file", [name]])
    await assert.rejects(part(path, 0, manifest), /manifest/);
  for (const index of [-1, 0.1, "0", 3, NaN, Infinity])
    await assert.rejects(part(name, index, manifest), /manifest/);
  await assert.rejects(part(name, 0, { ...manifest, revision: "a".repeat(40) }), /manifest/);
  await assert.rejects(part(name, 0, { ...manifest, files: { [name]: { bytes: total - 1 } } }), /manifest/);
  await assert.rejects(part(name, 0, manifest, AbortSignal.abort()), interrupted);
  assert.equal(calls, 0);
});

test("all manifest files use pinned HTTPS ranges capped at 16 blocks, including offsets above 4 GiB", async () => {
  const calls = [];
  const part = worker((url, options) => {
    calls.push([url, options.headers.Range]);
    throw Error("private upstream error");
  });
  for (const [file, pin] of Object.entries(manifest.files)) {
    for (const index of [0, pin.parts.length - 1]) {
      await assert.rejects(part(file, index, manifest), interrupted);
      assert.deepEqual(calls.shift(), [base + file,
        "bytes=" + index * block + "-" + (Math.min(pin.bytes, (index + 16) * block) - 1)]);
    }
  }
  assert.equal(calls.length, 0);
});

test("adjacent requests reuse one signed CDN range and expose only the requested bytes", async () => {
  const calls = [];
  const part = worker((url, options) => {
    calls.push([url, options]);
    return reply(0, total, [new Uint8Array(block + 1).fill(7), new Uint8Array(total - block - 1).fill(8)],
      { url: "https://cas-bridge.xethub.hf.co/object?signature=private" });
  });
  const first = await part(name, 0, { ...manifest, prompt: "example", reference: "private" });
  assert.ok(first instanceof Response);
  assert.equal(first.url, "");
  assert.equal((await first.arrayBuffer()).byteLength, block);
  const second = new Uint8Array(await (await part(name, 1, manifest)).arrayBuffer());
  assert.equal(second.length, block);
  assert.deepEqual([...second.slice(0, 2)], [7, 8]);
  const tail = await (await part(name, 2, manifest)).arrayBuffer();
  assert.equal(tail.byteLength, total - 2 * block);
  assert.equal(new Uint8Array(tail).at(-1), 8);
  assert.equal(calls.length, 1);
  const [[url, options]] = calls;
  assert.equal(url, base + name);
  assert.deepEqual(JSON.parse(JSON.stringify(options)), {
    headers: { Range: "bytes=0-" + (total - 1) }, mode: "cors", credentials: "omit",
    referrerPolicy: "no-referrer", cache: "no-store", redirect: "follow", signal: {},
  });
});

test("partial or refused window retries only the same pinned block once", async () => {
  for (const status of [206, 416]) {
    const ranges = [];
    const part = worker((url, options) => {
      assert.equal(url, base + name);
      ranges.push(options.headers.Range);
      return ranges.length === 1 ? reply(0, total, [Uint8Array.of(1)], { status })
        : reply(0, block, [new Uint8Array(block).fill(2)]);
    });
    const bytes = new Uint8Array(await (await part(name, 0, manifest)).arrayBuffer());
    assert.equal(bytes.length, block);
    assert.equal(bytes[0], 2);
    assert.deepEqual(ranges, ["bytes=0-" + (total - 1), "bytes=0-" + (block - 1)]);
  }
  let attempts = 0;
  const part = worker(() => reply(0, ++attempts === 1 ? total : block, []));
  await assert.rejects(part(name, 0, manifest), interrupted);
  assert.equal(attempts, 2);
});

test("reject invalid destinations, CORS, ignored ranges and bad headers without reading or switching sources", async () => {
  for (const overrides of [
    { status: 200 }, { type: "opaque" }, { headers: new Headers() },
    { headers: reply(1, total, []).headers },
    { headers: new Headers({ "Content-Range": "bytes 0-" + (total - 1) + "/" + total, "Content-Length": "1" }) },
    { url: "http://cas-bridge.xethub.hf.co/file" }, { url: "https://huggingface.co/other" },
    { url: "https://cas-bridge.xethub.hf.co.example.com/file" }, { url: "https://cdn-lfs.hf.co:8080/file" },
  ]) {
    let calls = 0, cancelled = 0;
    const part = worker(() => {
      calls++;
      return reply(0, total, [], { ...overrides, body: { async cancel() { cancelled++; } } });
    });
    await assert.rejects(part(name, 0, manifest), interrupted);
    assert.equal(calls, 1);
    assert.equal(cancelled, 1);
  }
});

test("reject extra bytes and incomplete tails, including missing EOF and external abort", async () => {
  const start = 2 * block, size = total - start;
  for (const n of [size - 1, size + 1])
    await assert.rejects(worker(() => reply(start, total, [new Uint8Array(n)]))(name, 2, manifest), interrupted);
  for (const external of [false, true]) {
    let timer, signal, cancelled = false;
    const stop = new AbortController();
    const part = worker((url, options) => {
      signal = options.signal;
      return reply(start, total, [], { body: new ReadableStream({
        start(controller) { controller.enqueue(new Uint8Array(size)); },
        cancel() { cancelled = true; },
      }) });
    }, {
      setTimeout(fn, ms) { assert.equal(ms, 12000); timer = fn; },
      clearTimeout() { timer = null; },
    });
    const pending = part(name, 2, manifest, stop.signal);
    await new Promise(resolve => setImmediate(resolve));
    if (external) stop.abort();
    else timer();
    await assert.rejects(pending, interrupted);
    assert.ok(cancelled && signal.aborted);
    assert.equal(timer, null);
  }
});

test("a seek discards the previous range and a stalled initial fetch is aborted", async () => {
  const ranges = [];
  let timer;
  const part = worker((url, options) => {
    ranges.push(options.headers.Range);
    if (ranges.length === 1)
      return reply(0, total, [new Uint8Array(total)], { url: "https://us.aws.cdn.hf.co/object" });
    return new Promise((resolve, reject) => options.signal.addEventListener("abort", () => reject(Error())));
  }, {
    setTimeout(fn) { timer = fn; },
    clearTimeout() { timer = null; },
  });
  await part(name, 0, manifest);
  const pending = part(name, 2, manifest);
  timer();
  await assert.rejects(pending, interrupted);
  assert.deepEqual(ranges, ["bytes=0-" + (total - 1), "bytes=" + 2 * block + "-" + (total - 1)]);
  assert.equal(timer, null);
});
