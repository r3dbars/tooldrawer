import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { piecewiseModel } from "../src/tools/kokoro-js/fetch.js";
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

const pin = bytes => createHash("sha256").update(bytes).digest("base64");
test("verified model parts finish out of order with bounded concurrency and exact progress", async t => {
  const chunks = Array.from({length:5}, (_, i) => Buffer.alloc(i === 4 ? 7 : 4194304, i));
  const expected = Buffer.concat(chunks), parts = chunks.map(pin);
  const spec = {bytes:expected.length, options:{integrity:"sha256-" + pin(expected)}};
  let active = 0, peak = 0, release;
  const first = new Promise(resolve => { release = resolve; });
  const seen = [], progress = [], marks = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const i = parts.indexOf(opts.integrity.slice(7));
    assert.equal(url, "https://models.tooldrawer.app/v1/" + Buffer.from(parts[i], "base64").toString("hex") + ".bin.gz");
    assert.equal(opts.integrity, "sha256-" + parts[i]);
    assert.equal(opts.credentials, "omit");
    assert.equal(opts.referrerPolicy, "no-referrer");
    assert.equal(opts.cache, "force-cache");
    seen.push(i);
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    if (i === 0) await first;
    if (i === 4) release();
    active--;
    return new Response(chunks[i]);
  });
  const bytes = await piecewiseModel(spec, parts, new AbortController().signal, p => progress.push(p.mb),
    {mark:(stage, fields) => marks.push([stage, fields.transfer])});
  assert.ok(expected.equals(bytes));
  assert.deepEqual(seen, [0,1,2,3,4]);
  assert.equal(peak, 4);
  assert.equal(progress.length, 5);
  assert.equal(progress.at(-1), expected.length / 1e6);
  assert.deepEqual(progress, [...progress].sort((a,b)=>a-b));
  assert.deepEqual(marks, [["fetch_done","parts"],["verify_done",undefined]]);
});

test("rejected, truncated or mismatched parts fall back once, cancellation never does", async t => {
  const good = Uint8Array.of(1,2,3);
  const spec = {url:"https://models.tooldrawer.app/v1/whole.bin", bytes:3, options:{integrity:"sha256-" + pin(good)}};
  const seen = [];
  let fault, controller;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    seen.push(url);
    if (url === spec.url + ".gz") return new Response(good);
    if (fault === "sri") throw TypeError("integrity");
    if (fault === "abort") {
      controller.abort();
      opts.signal.throwIfAborted();
    }
    return new Response(fault === "short" ? good.slice(1) : Uint8Array.of(1,2,4));
  });
  for (fault of ["sri", "short", "hash", "abort"]) {
    controller = new AbortController();
    const result = piecewiseModel(spec, [pin(good)], controller.signal, ()=>{});
    if (fault === "abort") {
      await assert.rejects(result, {name:"AbortError"});
      assert.equal(seen.length, 1);
    } else {
      assert.deepEqual(await result, good);
      assert.deepEqual(seen.splice(1), [spec.url + ".gz"]);
      seen.length = 0;
    }
  }
});
