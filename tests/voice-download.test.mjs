import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { compressedModel, downloadModel } from "../src/tools/kokoro-js/runtime.js";

test("iPhone voice reports transfer progress and verifies all bytes before use", async t => {
  const data = new Uint8Array(1200000).fill(42);
  const spec = {url:"https://models.tooldrawer.app/test", bytes:data.length,
    options:{integrity:"sha256-" + createHash("sha256").update(data).digest("base64")}};
  const signal = new AbortController().signal;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, spec.url);
    assert.deepEqual(options, {credentials:"omit", referrerPolicy:"no-referrer", signal, cache:undefined});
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

test("the compressed model pins the decoded bytes and retries the original once without Web Crypto", async t => {
  const data = new Uint8Array([7, 8, 9]);
  const spec = {url:"https://models.tooldrawer.app/v1/test.bin",bytes:data.length,
    options:{credentials:"omit",integrity:"sha256-"+createHash("sha256").update(data).digest("base64")}};
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,"crypto");
  Object.defineProperty(globalThis,"crypto",{configurable:true,value:{}});
  t.after(()=>Object.defineProperty(globalThis,"crypto",descriptor));
  const controller = new AbortController();
  const seen = [], progress = [];
  let fault;
  t.mock.method(globalThis,"fetch",async (url,opts)=>{
    seen.push(url);
    assert.deepEqual(opts,{...spec.options,cache:url.endsWith(".gz")?"force-cache":"no-store",referrerPolicy:"no-referrer",signal:controller.signal});
    if (fault === "cancel") controller.abort();
    if (fault === "cancel" || fault === "corrupt") throw TypeError("integrity failure");
    return new Response(fault === "short" && url.endsWith(".gz") ? data.slice(1) : data);
  });
  const run = () => compressedModel(spec,controller.signal,e=>progress.push(e.compressed));
  const gz = spec.url + ".gz";
  assert.deepEqual(await run(),data);
  assert.deepEqual(seen.splice(0),[gz]);
  fault = "short";
  assert.deepEqual(await run(),data);
  assert.deepEqual(seen.splice(0),[gz,spec.url]);
  fault = "corrupt";
  await assert.rejects(run(),/integrity failure/);
  assert.deepEqual(seen.splice(0),[gz,spec.url]);
  fault = "cancel";
  await assert.rejects(run(),{name:"AbortError"});
  assert.deepEqual(seen,[gz]);
  assert.deepEqual(progress,[true,true,false,true,false,true]);
});

test("a bad compressed response cannot bypass the streaming hash check", async t => {
  const data = new Uint8Array([1, 2, 3]);
  const spec = {url:"https://models.tooldrawer.app/v1/test.bin",bytes:data.length,
    options:{integrity:"sha256-"+createHash("sha256").update(data).digest("base64")}};
  const seen = [];
  t.mock.method(globalThis,"fetch",async (url, options)=>{
    seen.push([url, options.cache]);
    return new Response(url.endsWith(".gz") ? new Uint8Array(data.length) : data);
  });
  assert.deepEqual(await compressedModel(spec,new AbortController().signal,()=>{}),data);
  assert.deepEqual(seen,[[spec.url+".gz","force-cache"],[spec.url,"no-store"]]);
});
