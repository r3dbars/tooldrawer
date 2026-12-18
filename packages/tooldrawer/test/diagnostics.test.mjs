import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {measure, assetLookup, download, returnBand, REPORT_DAY_FILE} from "../src/core/diagnostics.mjs";

const BANDS = ["first","same_day","week","month","later","unknown"];
const LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;

test("reports are optional, isolated, content-free and best effort", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-diag-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  process.env.TOOLDRAWER_CACHE_DIR = dir;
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
  for (const e of events) {
    assert.ok(BANDS.includes(e.return_band), e.return_band);
    // Every string is a fixed label or the package version. No free text.
    for (const [k, v] of Object.entries(e))
      if (typeof v === "string") assert.ok(k === "version" ? /^\d+\.\d+\.\d+$/.test(v) : LABEL.test(v), k);
  }
  assert.match(await readFile(join(dir, REPORT_DAY_FILE), "utf8"), /^\d+$/);
  delete process.env.TOOLDRAWER_CACHE_DIR;
});

test("return band keeps only a day number and reports coarse gaps", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-band-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const day = 86400000, now = 20000 * day + 5000;
  assert.equal(await returnBand(dir, now), "first");
  assert.equal(await readFile(join(dir, REPORT_DAY_FILE), "utf8"), "20000");
  assert.equal(await returnBand(dir, now + 1000), "same_day");
  assert.equal(await returnBand(dir, now + 7 * day), "week");
  assert.equal(await returnBand(dir, now + 37 * day), "month");
  assert.equal(await returnBand(dir, now + 100 * day), "later");
  await writeFile(join(dir, REPORT_DAY_FILE), "not a day");
  assert.equal(await returnBand(dir, now), "unknown");
  await writeFile(join(dir, REPORT_DAY_FILE), String(30000));
  assert.equal(await returnBand(dir, now), "unknown", "a future day is unknown");
  assert.equal(await readFile(join(dir, REPORT_DAY_FILE), "utf8"), "20000");
});

test("nothing is written when reporting is off", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-off-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  delete process.env.TOOLDRAWER_DIAGNOSTICS;
  await measure("speak","0.4.1",null,false,async()=>0);
  await assert.rejects(readFile(join(dir, REPORT_DAY_FILE)), {code:"ENOENT"});
  delete process.env.TOOLDRAWER_CACHE_DIR;
});
