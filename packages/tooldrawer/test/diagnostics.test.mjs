import test from "node:test";
import assert from "node:assert/strict";
import {measure, assetLookup, download} from "../src/core/diagnostics.mjs";

test("reports are optional, isolated, content-free and best effort", async t => {
  const events = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    events.push(JSON.parse(options.body));
    throw new Error("unreachable");
  });
  const run = async () => {
    await assetLookup(async()=>({cached:true}),[]);
    await download(async()=>Buffer.alloc(30),[]);
    return {text:"secret"};
  };
  delete process.env.TOOLDRAWER_DIAGNOSTICS;
  delete process.env.DO_NOT_TRACK;
  await measure("speak","0.4.1",null,false,run);
  process.env.TOOLDRAWER_DIAGNOSTICS="1";
  await measure("speak","0.4.1",null,true,run);
  process.env.DO_NOT_TRACK="1";
  await measure("speak","0.4.1",null,false,run);
  delete process.env.DO_NOT_TRACK;
  assert.equal(events.length,0);
  const [result]=await Promise.all([
    measure("speak","0.4.1","private-client",false,run),
    measure("ocr","0.4.1",null,false,async()=>2)
  ]);
  assert.equal(result.text,"secret");
  assert.equal(events.length,2);
  assert.doesNotMatch(JSON.stringify(events),/secret|private-client/);
  const speech=events.find(x=>x.tool==="speak");
  assert.deepEqual([speech.agent,speech.hits,speech.attempts,speech.bytes,speech.ok],["other",1,1,30,true]);
  const ocr=events.find(x=>x.tool==="ocr");
  assert.deepEqual([ocr.ok,ocr.hits,ocr.attempts],[false,0,0]);
});
