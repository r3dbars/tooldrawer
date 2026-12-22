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
    await download(async()=>({bytes:Buffer.alloc(30)}),[]);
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

test("a QA runner's reports go out as audit rows for its run, and only in the strict format", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-qa-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const saved = {...process.env};
  t.after(() => { for (const k of ["TOOLDRAWER_CACHE_DIR","TOOLDRAWER_DIAGNOSTICS","TOOLDRAWER_QA_RUN","DO_NOT_TRACK"]) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  } });
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  process.env.TOOLDRAWER_DIAGNOSTICS = "1";
  delete process.env.DO_NOT_TRACK;
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => { sent.push({headers:options.headers, body:JSON.parse(options.body)}); return new Response(null,{status:204}); });
  for (const [value, audit] of [["m4n5b6v7c8-m1linux", true], [undefined, false], ["Robin Example", false], ["abc", false]]) {
    if (value === undefined) delete process.env.TOOLDRAWER_QA_RUN; else process.env.TOOLDRAWER_QA_RUN = value;
    await measure("speak","0.4.1",null,false,async()=>0);
    const {headers, body} = sent.pop();
    assert.equal(headers["X-ToolDrawer-Probe"], audit ? "audit" : undefined, String(value));
    assert.equal(headers["X-ToolDrawer-QA-Run"], audit ? value : undefined, String(value));
    // The row itself never changes shape: the run rides only in the header.
    assert.equal(Object.hasOwn(body, "qa_run"), false);
  }
});

test("a report names the model and library of the largest model file the command loaded", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-model-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  process.env.TOOLDRAWER_DIAGNOSTICS = "1";
  delete process.env.DO_NOT_TRACK;
  const events = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    events.push(JSON.parse(options.body));
    return new Response(null, {status:204});
  });
  const {noteModel} = await import("../src/core/diagnostics.mjs");
  const {bundledRnnoise} = await import("../src/core/model-identity.mjs");
  const found = source => async () => ({cached:true, source});
  // Weights then a smaller tokenizer: the weights name the run.
  await measure("speak","0.6.0",null,false,async () => {
    await assetLookup(found("compact"), [], {key:"Kokoro-82M-v1.0-ONNX", file:"onnx/model_quantized.onnx"});
    await assetLookup(found("cache"), [], {key:"Kokoro-82M-v1.0-ONNX", file:"tokenizer.json"});
    return 0;
  });
  await measure("cutout","0.6.0",null,false,async () => {
    await assetLookup(found("cache"), [], {key:"ormbg-ONNX", file:"onnx/model_quantized.onnx"});
    return 0;
  });
  await measure("clean-audio","0.6.0",null,false,async () => { noteModel(bundledRnnoise()); return 0; });
  await measure("transcribe","0.6.0",null,false,async () => 0);
  const by = tool => events.find(e => e.tool === tool);
  assert.deepEqual([by("speak").model_rev, by("speak").model_variant, by("speak").runtime],
    ["kokoro-82m-v1-0-onnx-1939ad2", "compact", "ort-node-1-24-3"]);
  assert.deepEqual([by("cutout").model_variant, by("cutout").runtime], ["q8", "ort-node-1-24-3"]);
  assert.match(by("cutout").model_rev, /^ormbg-onnx-[0-9a-f]{7}$/);
  assert.deepEqual([by("clean-audio").model_rev, by("clean-audio").model_variant, by("clean-audio").runtime],
    ["rnnoise-weights-2025-1-5", "bundled", "rnnoise-2025-1-5"]);
  for (const k of ["model_rev", "model_variant", "runtime"]) assert.equal(k in by("transcribe"), false, k);
  for (const e of events) for (const [k, v] of Object.entries(e))
    if (typeof v === "string") assert.ok(k === "version" ? /^\d+\.\d+\.\d+$/.test(v) : LABEL.test(v), k);
  delete process.env.TOOLDRAWER_DIAGNOSTICS;
  delete process.env.TOOLDRAWER_CACHE_DIR;
});

test("a failed run names the step it failed in, and every row carries cohort labels and one process ID", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-stage-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  process.env.TOOLDRAWER_DIAGNOSTICS = "1";
  t.after(() => { delete process.env.TOOLDRAWER_DIAGNOSTICS; delete process.env.TOOLDRAWER_CACHE_DIR; });
  const rows = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => { rows.push(JSON.parse(options.body)); return new Response(null, {status:204}); });
  const { step, LOCAL_STAGES } = await import("../src/core/stage.mjs");
  const { ensureReadableFile, writeOutputFile } = await import("../src/core/io.mjs");
  const ort = (await import("onnxruntime-node")).default;
  const fail = (tool, run) => measure(tool, "0.6.0", null, false, run).catch(() => {});

  // The model file arrives, then onnxruntime refuses it: model_session.
  await fail("speak", async () => {
    await assetLookup(async () => ({cached:true, source:"cache", bytes:Buffer.from("not a model")}), []);
    await step("model_session", () => ort.InferenceSession.create(Buffer.from("not a model")));
  });
  // The download fails: model_fetch.
  await fail("transcribe", async () => {
    await assetLookup(async () => { throw Object.assign(new Error("offline"), {code:"ENOTFOUND"}); }, []);
  });
  // The input file is missing: input_read.
  await fail("ocr", async () => { await ensureReadableFile(join(dir, "missing.png")); });
  // The output already exists: output.
  await writeFile(join(dir, "taken.wav"), "x");
  await fail("speak", async () => {
    await ensureReadableFile(join(dir, "taken.wav"));
    await writeOutputFile(join(dir, "taken.wav"), Buffer.from("y"));
  });
  // A step that succeeded is not blamed for a later failure.
  await fail("upscale", async () => {
    await step("model_session", async () => {});
    throw new Error("later");
  });
  // A run that works names no stage.
  await measure("speak", "0.6.0", null, false, async () => 0);
  // A stdio MCP result that reports an error, without throwing, after inference started.
  await measure("speak", "0.6.0", "claude-code", false, async () => {
    try { await step("model_infer", async () => { throw new Error("inference"); }); } catch { return {isError:true}; }
  });

  assert.deepEqual(rows.map(r => [r.tool, r.ok, r.stage]), [
    ["speak", false, "model_session"], ["transcribe", false, "model_fetch"], ["ocr", false, "input_read"],
    ["speak", false, "output"], ["upscale", false, "run"], ["speak", true, undefined], ["speak", false, "model_infer"],
  ]);
  for (const r of rows) {
    if (r.stage) assert.ok(LOCAL_STAGES.includes(r.stage), r.stage);
    assert.ok(["x64", "arm64", "other"].includes(r.arch), r.arch);
    assert.equal(r.node_major, Number(process.versions.node.split(".")[0]));
    assert.ok(Number.isSafeInteger(r.os_major) && r.os_major >= 0 && r.os_major <= 999);
    assert.match(r.process, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  }
  assert.equal(new Set(rows.map(r => r.process)).size, 1, "one random ID for the whole process");
  assert.doesNotMatch(JSON.stringify(rows), /not a model|missing\.png|taken\.wav|offline|later|inference/);
});

test("each ONNX tool marks its session and inference steps", async () => {
  for (const file of ["speak", "cutout", "transcribe", "upscale"]) {
    const source = await readFile(new URL(`../src/tools/${file}.mjs`, import.meta.url), "utf8");
    assert.match(source, /stageStep\("model_session", \(\) => (?:Promise\.all\(\[\s*)?ort\.InferenceSession\.create/, file);
    assert.match(source, /stageStep\("model_infer"/, file);
    assert.doesNotMatch(source.replace(/stageStep\("model_session", \(\) => (?:Promise\.all\(\[\s*)?ort\.InferenceSession\.create\([^]*?\)\)/g, ""),
      /await ort\.InferenceSession\.create/, file + ": an unmarked session");
  }
});

test("a second process gets a different random ID", async () => {
  const { execFileSync } = await import("node:child_process");
  const script = 'import("./src/core/diagnostics.mjs").then(m => process.stdout.write(m.cohort().process))';
  const run = () => execFileSync(process.execPath, ["--input-type=module", "-e", script],
    { cwd: new URL("..", import.meta.url), encoding: "utf8" });
  const [a, b] = [run(), run()];
  assert.match(a, /^[0-9a-f-]{36}$/);
  assert.notEqual(a, b);
});
