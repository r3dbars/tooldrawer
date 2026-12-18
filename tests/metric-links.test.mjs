import test from "node:test";
import assert from "node:assert/strict";
import { validEvent } from "../src/worker/observability.js";

test("explicit retries, restored takes and opt-out keep the right run and visit", async t => {
  const storage = () => {
    const data = new Map();
    return {getItem:k => data.get(k) ?? null, setItem:(k,v) => data.set(k,v), removeItem:k => data.delete(k)};
  };
  const events = [];
  for (const [key,value] of Object.entries({
    self:globalThis, window:new EventTarget(), innerWidth:380, sessionStorage:storage(), localStorage:storage(),
    fetch:async (_,init) => { events.push(...JSON.parse(init.body)); },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(() => old ? Object.defineProperty(globalThis,key,old) : delete globalThis[key]);
  }
  const { startMetrics, begin, opened, rememberArtifact, restoreArtifact, outcome } = await import("../src/ui/metrics.js");
  localStorage.setItem("td-metrics-v1","on");
  startMetrics("app");
  opened("voice","route");
  const take = {};
  const done = begin("voice","script");
  rememberArtifact(take);
  done("ready");
  begin("voice","script")("failed");
  begin("voice","script",{retry:true})("ready");
  restoreArtifact(take);
  outcome("export")("requested");
  const pending = begin("voice","script");
  for (const value of ["off","on"]) {
    localStorage.setItem("td-metrics-v1",value);
    window.dispatchEvent(new Event("storage"));
  }
  pending("ready");
  restoreArtifact(take);
  outcome("export")("requested");
  window.dispatchEvent(new Event("pagehide"));
  assert.ok(events.every(validEvent));
  const [first,failed,retry] = events.filter(e => e.event === "run_started");
  assert.equal(retry.retry_of,failed.run);
  assert.equal(retry.workflow,failed.run);
  assert.equal(events.filter(e => e.event === "run_finished").length,3);
  const [saved,unlinked] = events.filter(e => e.event === "export");
  assert.equal(saved.run,first.run);
  assert.equal(saved.workflow,first.run);
  assert.notEqual(unlinked.visit,first.visit);
  assert.equal(unlinked.run,undefined);
});

test("a suspended tab cannot resume work from before revocation, and retries stop at the consent boundary", async t => {
  const storage = () => {
    const data = new Map();
    return {getItem:k => data.get(k) ?? null, setItem:(k,v) => data.set(k,v), removeItem:k => data.delete(k)};
  };
  const requests = [], retries = [], key = "td-metrics-v1";
  let status = 429;
  const delay = globalThis.setTimeout;
  for (const [name,value] of Object.entries({
    self:globalThis, window:new EventTarget(), innerWidth:380, sessionStorage:storage(), localStorage:storage(),
    setTimeout:(fn,ms,...args) => ms === 1500 ? retries.push(fn) : delay(fn,ms,...args),
    fetch:async (_,init) => { requests.push(JSON.parse(init.body)); return new Response(null,{status}); },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(() => old ? Object.defineProperty(globalThis,name,old) : delete globalThis[name]);
  }
  const { startMetrics, begin } = await import("../src/ui/metrics.js?frozen");
  localStorage.setItem(key,"on");
  localStorage.setItem(key+"-epoch","first");
  startMetrics("app");
  const finish = begin("voice","script");
  const tick = () => new Promise(resolve => setImmediate(resolve));
  await tick();
  assert.equal(retries.length,1);
  localStorage.setItem(key+"-epoch","second");
  window.dispatchEvent(Object.assign(new Event("pageshow"),{persisted:true}));
  finish("ready");
  retries.shift()();
  await tick();
  assert.equal(requests.length,1);
  status = 503;
  begin("voice","script");
  await tick();
  assert.notEqual(requests[0].at(-1).visit,requests[1][0].visit);
  retries.shift()();
  await tick();
  assert.deepEqual(requests[2],requests[1]);
  assert.equal(retries.length,0);
  status = 202;
  begin("voice","script");
  assert.equal(requests[3][0].missing_events,1);
  assert.ok(requests.flat().every(validEvent));
});
