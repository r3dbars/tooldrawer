import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { downloadModel } from "../src/tools/kokoro-js/runtime.js";

test("iPhone voice reports transfer progress and verifies all bytes before use", async t => {
  const data = new Uint8Array(1200000).fill(42);
  const spec = {url:"https://models.tooldrawer.app/test", bytes:data.length,
    options:{integrity:"sha256-" + createHash("sha256").update(data).digest("base64")}};
  const signal = new AbortController().signal;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, spec.url);
    assert.deepEqual(options, {credentials:"omit", referrerPolicy:"no-referrer", signal});
    return new Response(new ReadableStream({start(c) {
      for (let i=0; i<data.length; i+=500000) c.enqueue(data.slice(i,i+500000));
      c.close();
    }}));
  });
  const progress = [];
  assert.deepEqual(await downloadModel(spec, signal, p => progress.push(p.mb)), data);
  assert.deepEqual(progress, [.5, 1, 1.2]);
  data[10]++;
  await assert.rejects(downloadModel(spec, signal, ()=>{}), /integrity mismatch/);
  for (const delta of [-1,1]) await assert.rejects(
    downloadModel({...spec,bytes:data.length+delta}, signal, ()=>{}), /too large|incomplete/);
});
