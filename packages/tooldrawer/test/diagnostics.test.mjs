import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp, readFile, readdir, rm, writeFile} from "node:fs/promises";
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
  for (const off of ["1", "true", "TRUE"]) {
    process.env.DO_NOT_TRACK = off;
    await measure("speak","0.4.1",null,false,run);
  }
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
  await measure("speak","0.4.1","gemini-cli-mcp-client",false,run);
  assert.equal(events.at(-1).agent, "gemini");
  assert.doesNotMatch(JSON.stringify(events), /gemini-cli-mcp-client/);
  await measure("speak","0.4.1","openclaw-bundle-mcp",false,run);
  assert.equal(events.at(-1).agent, "openclaw");
  assert.doesNotMatch(JSON.stringify(events), /openclaw-bundle-mcp/);
  let now = 0;
  t.mock.method(performance, "now", () => now);
  for (const elapsed of [0, 86399999, 86400000, 86400001]) {
    await measure("speak", "0.4.1", null, false, () =>
      download(async () => { now += elapsed; return { bytes: Buffer.alloc(1) }; }, []));
    const { ms, download_ms } = events.at(-1);
    const expected = Math.min(86400000, elapsed);
    assert.deepEqual([ms, download_ms], [expected, expected]);
  }
  for (const e of events) {
    assert.ok(BANDS.includes(e.return_band), e.return_band);
    // Every string is a fixed label or the package version. No free text.
    for (const [k, v] of Object.entries(e))
      if (typeof v === "string") assert.ok(k === "version" ? /^\d+\.\d+\.\d+$/.test(v) : LABEL.test(v), k);
  }
  assert.deepEqual(await readdir(dir), ["report-day-audit"]);
  assert.match(await readFile(join(dir, "report-day-audit"), "utf8"), /^\d+$/);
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
  t.after(() => { for (const k of ["TOOLDRAWER_CACHE_DIR","TOOLDRAWER_DIAGNOSTICS","TOOLDRAWER_QA_RUN","DO_NOT_TRACK","NODE_TEST_CONTEXT","QA_RUN"]) {
    if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
  } });
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  process.env.TOOLDRAWER_DIAGNOSTICS = "1";
  delete process.env.DO_NOT_TRACK;
  const sent = [];
  t.mock.method(globalThis, "fetch", async (url, options) => { sent.push({headers:options.headers, body:JSON.parse(options.body)}); return new Response(null,{status:204}); });
  delete process.env.TOOLDRAWER_QA_RUN;
  delete process.env.QA_RUN;
  process.env.NODE_TEST_CONTEXT = "child-v8";
  await measure("speak","0.4.1",null,false,async()=>0);
  assert.equal(sent.pop().headers["X-ToolDrawer-Probe"], "audit");
  assert.match(await readFile(join(dir, "report-day-audit"), "utf8"), /^\d+$/);
  await assert.rejects(readFile(join(dir, REPORT_DAY_FILE)), {code:"ENOENT"});
  delete process.env.NODE_TEST_CONTEXT;
  process.env.QA_RUN = "invalid run";
  await measure("speak","0.4.1",null,false,async()=>0);
  const generic = sent.pop().headers;
  assert.equal(generic["X-ToolDrawer-Probe"], "audit");
  assert.equal(generic["X-ToolDrawer-QA-Run"], undefined);
  delete process.env.QA_RUN;
  await measure("speak","0.4.1",null,false,async()=>0);
  const ordinary = sent.pop();
  assert.equal(ordinary.headers["X-ToolDrawer-Probe"], undefined);
  assert.equal(ordinary.body.return_band, "first");
  process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
  await measure("speak","0.6.0",null,true,async()=>0);
  process.env.DO_NOT_TRACK = "1";
  await measure("speak","0.6.0","other",false,async()=>0);
  delete process.env.DO_NOT_TRACK;
  assert.equal(sent.length, 0);
  for (const client of [null, "other"]) await measure("speak","0.6.0",client,false,async()=>0);
  const [cli, stdio] = sent.splice(0);
  assert.equal(cli.headers["X-ToolDrawer-Probe"], "audit");
  assert.match(cli.headers["X-ToolDrawer-QA-Run"], /^[a-z0-9]{10}$/);
  assert.deepEqual(cli.headers, stdio.headers);
  process.env.TOOLDRAWER_QA_RUN = "abcd123456";
  await measure("speak","0.6.0",null,false,async()=>0);
  assert.equal(sent.pop().headers["X-ToolDrawer-QA-Run"], "abcd123456");
  process.env.TOOLDRAWER_DIAGNOSTICS = "1";
  for (const [value, audit] of [["m4n5b6v7c8-m1linux", true], ["Robin Example", false], ["abc", false], ["", false]]) {
    process.env.TOOLDRAWER_QA_RUN = value;
    await measure("speak","0.4.1",null,false,async()=>0);
    const {headers, body} = sent.pop();
    assert.equal(headers["X-ToolDrawer-Probe"], "audit", String(value));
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
    ["kokoro-82m-v1-0-onnx-1939ad2", "compact", "ort-node-1-31-1"]);
  assert.deepEqual([by("cutout").model_variant, by("cutout").runtime], ["q8", "ort-node-1-31-1"]);
  assert.match(by("cutout").model_rev, /^ormbg-onnx-[0-9a-f]{7}$/);
  assert.deepEqual([by("clean-audio").model_rev, by("clean-audio").model_variant, by("clean-audio").runtime],
    ["rnnoise-weights-2025-1-5", "bundled", "rnnoise-2025-1-5"]);
  for (const k of ["model_rev", "model_variant", "runtime"]) assert.equal(k in by("transcribe"), false, k);
  for (const e of events) for (const [k, v] of Object.entries(e))
    if (typeof v === "string") assert.ok(k === "version" ? /^\d+\.\d+\.\d+$/.test(v) : LABEL.test(v), k);
  delete process.env.TOOLDRAWER_DIAGNOSTICS;
  delete process.env.TOOLDRAWER_CACHE_DIR;
});

test("TinyCLIP waits for the actual engine and keeps the first runtime of the largest model", async t => {
  const dir = await mkdtemp(join(tmpdir(), "td-engine-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const env = { TOOLDRAWER_CACHE_DIR:dir, TOOLDRAWER_DIAGNOSTICS:"audit", DO_NOT_TRACK:"" };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  const reports = [];
  t.mock.method(globalThis, "fetch", async (_, init) => {
    reports.push(JSON.parse(init.body));
    return new Response(null, {status:204});
  });
  const {noteModel} = await import("../src/core/diagnostics.mjs");
  const {modelIdentity, RUNTIMES} = await import("../src/core/model-identity.mjs");
  const key = "TinyCLIP-ViT-40M-32-Text-19M-LAION400M-ONNX", file = "onnx/model_quantized.onnx";
  const identity = modelIdentity(key, file, "cache");
  assert.equal(identity.runtime, undefined, "verifying bytes doesn't start a session");
  const report = (work) => measure("find-moments", "0.12.0", null, false, work);
  const found = async () => ({cached:true, source:"cache"});
  const lookup = () => assetLookup(found, [], {key, file});
  await report(async () => {
    await lookup();
    noteModel({...identity, model_rev:"different", runtime:RUNTIMES.onnx});
    noteModel({...identity, model_variant:"fp32", runtime:RUNTIMES.onnx});
    noteModel({...identity, bytes:1, runtime:RUNTIMES.onnx});
  });
  await report(async () => {
    await lookup();
    noteModel({...identity, runtime:RUNTIMES.videoChecks});
    noteModel({...identity, runtime:RUNTIMES.onnx});
  });
  await report(async () => {
    await lookup();
    noteModel({...identity, runtime:RUNTIMES.onnx});
  });
  // A warm stdio process can reuse the model without a second asset lookup.
  await report(async () => noteModel({...identity, runtime:RUNTIMES.videoChecks}));
  assert.deepEqual(reports.map(r => r.runtime), [undefined, "ort-1-31-1", "ort-node-1-31-1", "ort-1-31-1"]);
  for (const r of reports) assert.deepEqual([r.model_rev, r.model_variant], [identity.model_rev, "q8"]);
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
  const ort = (await import("../src/core/ort.mjs")).default;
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

// Edit Video loads its models side by side while a browser page does the work.
const SPEECH = "cohere-transcribe-2.0-nano-ONNX";
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function reporting(t) {
  const dir = await mkdtemp(join(tmpdir(), "td-video-"));
  const keys = ["TOOLDRAWER_CACHE_DIR","TOOLDRAWER_DIAGNOSTICS","DO_NOT_TRACK"], saved = keys.map(k => process.env[k]);
  t.after(async () => {
    keys.forEach((k, i) => { if (saved[i] === undefined) delete process.env[k]; else process.env[k] = saved[i]; });
    await rm(dir, {recursive:true, force:true});
  });
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  process.env.TOOLDRAWER_DIAGNOSTICS = "1";
  delete process.env.DO_NOT_TRACK;
  const rows = [];
  t.mock.method(globalThis, "fetch", async (_url, options) => { rows.push(JSON.parse(options.body)); return new Response(null, {status:204}); });
  return rows;
}

test("an Edit Video report counts models loaded side by side and names the transcriber", async t => {
  const rows = await reporting(t);
  const {deliveryFields, trackDelivery} = await import("../src/core/diagnostics.mjs");
  const cached = ms => async () => { await wait(ms); return {cached:true, source:"cache"}; };
  let told;
  await measure("edit-video","0.8.0",null,false,() => trackDelivery(async () => {
    await Promise.all([
      assetLookup(cached(1), [], {key:"silero-vad-onnx", file:"silero_vad.onnx"}),
      assetLookup(async () => ({...await download(async () => ({bytes:Buffer.alloc(40)}), []), source:"network"}), [], {key:SPEECH, file:"onnx/encoder_model_q4.onnx_data"}),
      assetLookup(cached(5), [], {key:SPEECH, file:"tokenizer.json"}),
      assetLookup(cached(8), [], {key:"ced-tiny", file:"model.onnx"}),
    ]);
    told = deliveryFields();
    return {inputPath:"/Users/avery/Quarterly lanterns.mp4", path:"/Users/avery/Quarterly lanterns-edited.mp4", fillerCuts:7, pauseCuts:3, held:2, removedSec:9.5};
  }));
  const [row] = rows;
  assert.deepEqual([row.tool, row.ok, row.hits, row.attempts, row.bytes], ["edit-video", true, 3, 1, 40]);
  assert.deepEqual([row.model_rev, row.model_variant, row.runtime], ["cohere-transcribe-2-0-nano-onnx-772ddbc", "q4", "transformers-4-4-0-next-1"]);
  assert.deepEqual(told, {source:"network", fallbacks:[]});
  // Nothing about the video or the edit: exactly the fields every command sends.
  assert.deepEqual(Object.keys(row).sort(), ["agent","arch","attempts","bytes","download_ms","hits","model_rev","model_variant","ms",
    "node_major","ok","os","os_major","process","return_band","runtime","surface","tool","version"]);
});

test("a failed Edit Video report names a fixed code and step, whatever ran beside it", async t => {
  const rows = await reporting(t);
  const {collect, absorb, noteFailure} = await import("../src/core/diagnostics.mjs");
  const {step} = await import("../src/core/stage.mjs");
  const {coded} = await import("../src/core/reasons.mjs");
  const load = (ms, fail) => assetLookup(async () => { await wait(ms); if (fail) throw fail; return {cached:true, source:"cache"}; }, []);
  // The page's own failure, after its models loaded side by side.
  const inPage = code => async () => {
    await Promise.all([load(1), load(4), load(2)]);
    throw coded(new Error("Priya said lanterns in /Users/avery/talk.mp4, see https://example.com/talk"), code);
  };
  const codes = [["decode_failed","input_read"], ["too_large","input_read"], ["session_failed","model_session"], ["wasm_unsupported","model_session"],
    ["inference_failed","model_infer"], ["encode_failed","output"], ["worker_crashed","run"], ["empty_input","run"], ["Priya's talk","run"]];
  for (const [code] of codes) await measure("edit-video","0.8.0",null,false,inPage(code)).catch(() => {});
  assert.deepEqual(rows.splice(0).map(r => [r.err_code, r.stage]), codes.map(([code, stage]) => [code === "Priya's talk" ? "unknown" : code, stage]));

  // A download that failed is reported later, once the others have finished.
  const lost = coded(new Error("https://example.com/model"), "http_503");
  const late = async () => {
    const first = await Promise.allSettled([load(1, lost), load(6), load(3)]);
    await step("input_read", async () => {});
    throw first[0].reason;
  };
  await measure("edit-video","0.8.0",null,false,late).catch(() => {});
  // The CLI turns the error into an exit code, and the MCP server hears it from its child process.
  await measure("edit-video","0.8.0",null,false,async () => { try { await late(); } catch (err) { noteFailure(err); return 3; } });
  const child = JSON.parse(JSON.stringify(await collect(late)));
  await measure("edit-video","0.8.0","claude-code",false,async () => { absorb(child.notes); throw Object.assign(new Error("rebuilt"), child.error); }).catch(() => {});
  for (const row of rows) assert.deepEqual([row.ok, row.err_code, row.stage], [false, "http_503", "model_fetch"], row.surface);
  assert.deepEqual(rows.map(r => r.surface), ["cli", "cli", "stdio"]);
  assert.doesNotMatch(JSON.stringify(rows), /Priya|lanterns|avery|example\.com|talk/);
});

test("a step that finished gives way to the one around it, not to one beside it", async () => {
  const {step, trackStages} = await import("../src/core/stage.mjs");
  const at = {};
  await trackStages(at, async () => {
    await step("model_infer", async () => {
      await Promise.all([step("model_fetch", () => wait(2)), step("input_read", () => wait(6))]);
      assert.equal(at.stage, "model_infer");
      // A failure that was dealt with is not left behind by the next step.
      await step("model_fetch", async () => { throw new Error("first try"); }).catch(() => {});
      await step("model_fetch", async () => {});
      assert.equal(at.stage, "model_infer");
    });
    assert.equal(at.stage, undefined);
  });
});

test("each ONNX tool marks its session and inference steps", async () => {
  for (const file of ["speak", "cutout", "transcribe", "upscale", "find-moments", "identify-speakers", "remove-music"]) {
    const source = await readFile(new URL(`../src/tools/${file}.mjs`, import.meta.url), "utf8");
    assert.match(source, /stageStep\("model_session", \(\) =>\s+(?:Promise\.all\(\[\s*)?ort\.InferenceSession\.create/, file);
    assert.match(source, /stageStep\("model_infer"/, file);
    assert.doesNotMatch(source.replace(/stageStep\("model_session", \(\) =>\s+(?:Promise\.all\(\[\s*)?ort\.InferenceSession\.create\([^]*?\)\)/g, ""),
      /await ort\.InferenceSession\.create/, file + ": an unmarked session");
  }
  const { knownLabels, modelIdentity } = await import("../src/core/model-identity.mjs");
  const labels = knownLabels();
  for (const [key, file, variant] of [
    ["TinyCLIP-ViT-40M-32-Text-19M-LAION400M-ONNX", "onnx/model_quantized.onnx", "q8"],
    ["Nemotron-3-Diarization-ONNX", "onnx/model_q4.onnx_data", "q4"],
    ["scnet", "scnet.onnx", "fp32"],
  ]) {
    const id = modelIdentity(key, file, "cache");
    assert.ok(id?.model_rev, `${key} model_rev`);
    assert.equal(id.model_variant, variant, `${key} model_variant`);
    assert.ok(labels.model_revs.includes(id.model_rev), `${key} in knownLabels()`);
  }
});

test("doctor telemetry is counts and enums, never a path or file name", async () => {
  const { doctorTelemetry } = await import("../src/core/diagnostics.mjs");
  const labels = doctorTelemetry({
    ok: true,
    checks: {
      node: { status: "ok" },
      platform: { status: "warn" },
      cache: { status: "fail", dir: "/Users/priya/Quarterly lanterns" },
      disk: { free_band: "under_1gb" },
      video: { chrome: "no_mp4" },
      ffmpeg: { status: "warn" },
      models: { status: "warn" },
    },
    tools: [
      { tool: "speak", status: "ready", fix: "Run tooldrawer cache prepare speak" },
      { tool: "transcribe", status: "needs-model-download" },
      { tool: "edit-video", status: "degraded" },
      { tool: "find-moments", status: "unavailable" },
    ],
  });
  assert.equal(labels.tool, "doctor");
  assert.equal(labels.ok, true);
  assert.deepEqual([labels.node, labels.platform, labels.cache, labels.disk, labels.chrome, labels.ffmpeg, labels.models],
    ["ok", "warn", "fail", "under_1gb", "no_mp4", "warn", "warn"]);
  assert.deepEqual([labels.tools_ready, labels.tools_download, labels.tools_degraded, labels.tools_unavailable], [1, 1, 1, 1]);
  assert.doesNotMatch(JSON.stringify(labels), /priya|lanterns|Users|speak|transcribe|edit-video|find-moments|prepare|Quarterly|\.bin|\.wav|\//);
  for (const [k, v] of Object.entries(labels)) {
    if (typeof v === "string") assert.ok(k === "process" || LABEL.test(v), k);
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

test("a partly failed batch reports the first failure's code and step, and nothing about any file", async t => {
  const rows = await reporting(t);
  const {collect, absorb} = await import("../src/core/diagnostics.mjs");
  const {runBatch} = await import("../src/core/batch.mjs");
  const {step} = await import("../src/core/stage.mjs");
  const {coded} = await import("../src/core/reasons.mjs");
  const dir = await mkdtemp(join(tmpdir(), "td-lanterns-"));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const inputs = [];
  for (const name of ["avery-memo.wav", "avery-notes.wav", "avery-talk.wav"]) {
    await writeFile(join(dir, name), "Priya said lanterns");
    inputs.push(join(dir, name));
  }
  const secret = "Priya said lanterns in /Users/avery/talk.wav, see https://example.com/talk";
  const invalid = () => Object.assign(new Error(secret), {code:"invalid_input"});
  // One entry per input: how it fails and in which step. null saves a file.
  const batch = plan => {
    let at = 0;
    return () => runBatch({inputs, steps:["clean-audio"], outputDir:join(dir, `out-${++runs}`), execute: async ({outputPath}) => {
      const [stage, err] = plan[at++] ?? [];
      if (stage) await step(stage, async () => { throw err; });
      if (err) throw err;
      await step("model_infer", async () => {});
      await writeFile(outputPath, "saved");
      return {path:outputPath};
    }});
  };
  let runs = 0;
  const plans = [
    [[["input_read", invalid()], ["model_fetch", coded(new Error(secret), "http_503")]], "invalid_input", "input_read"],
    [[null, ["model_fetch", coded(new Error(secret), "http_503")], ["input_read", invalid()]], "http_503", "model_fetch"],
    // No step of its own. The later failure's step must not stand in for it.
    [[[null, invalid()], ["output", coded(new Error(secret), "quota_exceeded")]], "invalid_input", "run"],
    // An error that brings its own label has it replaced.
    [[[null, Object.assign(new Error(secret), {code:"Priya's talk", errCode:"avery-memo"})]], "unknown", "run"],
  ];
  for (const [plan, code, stage] of plans) {
    const reply = await measure("batch","0.8.0",null,false,async () => { const r = await batch(plan)(); return r.ok ? 0 : 1; });
    assert.equal(reply, 1);
    // The MCP server hears it from its child process.
    await measure("batch","0.8.0","claude-code",false,async () => {
      const child = JSON.parse(JSON.stringify(await collect(batch(plan))));
      absorb(child.notes);
      return {structuredContent:child.result};
    });
    for (const row of rows.splice(0)) {
      assert.deepEqual([row.ok, row.err_code, row.stage], [false, code, stage], row.surface);
      assert.deepEqual(Object.keys(row).sort(), ["agent","arch","attempts","bytes","download_ms","err_code","hits","ms",
        "node_major","ok","os","os_major","process","return_band","stage","surface","tool","version"]);
      assert.doesNotMatch(JSON.stringify(row), /Priya|lanterns|avery|example\.com|talk|memo|notes|\.wav|\//);
    }
  }
  // A batch with nothing wrong names neither.
  await measure("batch","0.8.0",null,false,async () => (await batch([])()).ok ? 0 : 1);
  assert.deepEqual([rows[0].ok, rows[0].err_code, rows[0].stage], [true, undefined, undefined]);
});

test("a file that is cut short or has no sound reports a code and a step, and nothing about the file", async t => {
  const rows = await reporting(t);
  const { openAudio } = await import("../src/core/audio.mjs");
  const dir = await mkdtemp(join(tmpdir(), "td-lanterns-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // An AIFF that states 9,000 bytes of sound and holds 100.
  const aiff = Buffer.alloc(154);
  aiff.write("FORM\0\0\0\x92AIFFCOMM\0\0\0\x12\0\x01\0\0\0\0\0\x10", "latin1");
  aiff.write("SSND\0\0\x23\x28", 38, "latin1");
  // A WAV that states none.
  const wav = Buffer.alloc(144);
  wav.write("RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data", "latin1");
  for (const [name, bytes, message] of [["Avery Quinn memo.aiff", aiff, /is incomplete/], ["Avery Quinn memo.wav", wav, /no readable samples/]]) {
    await writeFile(join(dir, name), bytes);
    await assert.rejects(measure("transcribe", "0.9.0", null, false, async () => openAudio(join(dir, name), 16000)), message);
  }
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.deepEqual([row.ok, row.err_code, row.stage], [false, "invalid_input", "input_read"]);
    assert.doesNotMatch(JSON.stringify(row), /Avery|Quinn|memo|lanterns|incomplete|sound|\//);
  }
});

test("CLI diagnostics distinguish grouped help from option values and literal filenames", async t => {
  const rows = await reporting(t);
  process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
  const { runCli } = await import("../src/cli.mjs");
  const sink = { write() {} };
  const run = (...args) => runCli(args, { stdout:sink, stderr:sink });
  for (const flag of ["-qh", "-hq"]) assert.equal(await run("transcribe", flag), 0);
  await run("transcribe", "--offline", "missing.wav");
  await run("batch", "--dry-run");
  assert.equal(rows.length, 0);
  for (const flag of ["--offline", "--help", "-h", "-qh"]) {
    assert.notEqual(await run("transcribe", "--", flag), 0);
  }
  await run("batch", "--", "--dry-run");
  await run("find-moments", "-qh");
  await run("transcribe", "-oh");
  assert.deepEqual(rows.map(r => r.tool), [...Array(4).fill("transcribe"), "batch", "find-moments", "transcribe"]);
  assert.ok(rows.every(r => !r.ok));
});

test("failed runs only name a runtime once inference started, including worker reports", async t => {
  const rows = await reporting(t);
  const { collect, absorb } = await import("../src/core/diagnostics.mjs");
  const { step } = await import("../src/core/stage.mjs");
  for (const client of [null, "other"]) {
    for (const stage of ["model_fetch", "model_session", "input_read", "model_infer", "output"]) {
      const run = async () => {
        await assetLookup(async () => ({ cached:true, source:"cache" }), [], {key:"ormbg-ONNX", file:"onnx/model_quantized.onnx"});
        if (stage === "output") await step("model_infer", async () => {});
        await step(stage, async () => { throw new Error("private input"); });
      };
      await assert.rejects(measure("cutout", "0.12.0", client, false, async () => {
        if (!client) return run();
        const { error, notes } = await collect(run);
        absorb(notes);
        throw error;
      }));
    }
  }
  const expected = [undefined, undefined, undefined, "ort-node-1-31-1", "ort-node-1-31-1"];
  assert.deepEqual(rows.map(r => r.runtime), [...expected, ...expected]);
  assert.doesNotMatch(JSON.stringify(rows), /private input/);
});

test("an error or fallback getter cannot substitute content after validation", async t => {
  const rows = await reporting(t);
  const { noteFallbacks } = await import("../src/core/diagnostics.mjs");
  let errors = 0, reasons = 0;
  await assert.rejects(measure("cutout", "0.12.0", null, false, async () => {
    noteFallbacks([{ get reason() { return reasons++ ? "private filename" : "session_failed"; } }]);
    throw { get errCode() { return errors++ ? "private text" : "invalid_input"; } };
  }));
  assert.deepEqual([rows[0].err_code, rows[0].fallback_reason], ["invalid_input", "session_failed"]);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
});

test("other batch steps cannot confirm a larger model that failed to load", async t => {
  const rows = await reporting(t);
  const { noteModel, trackDelivery, noteFirstFailure } = await import("../src/core/diagnostics.mjs");
  const { bundledRnnoise } = await import("../src/core/model-identity.mjs");
  const { step } = await import("../src/core/stage.mjs");
  const small = () => trackDelivery(async () => {
    noteModel(bundledRnnoise());
    await step("model_infer", async () => {});
  });
  const large = () => trackDelivery(async () => {
    await assetLookup(async () => ({ cached:true, source:"cache" }), [], {key:"ormbg-ONNX", file:"onnx/model_quantized.onnx"});
    await step("model_session", async () => { throw new Error("synthetic failure"); });
  });
  for (const order of [[small, large], [large, small]]) {
    await measure("batch", "0.12.0", null, false, async () => {
      let failure;
      for (const run of order) await run().catch(err => { failure = err; });
      noteFirstFailure(failure);
      return 1;
    });
  }
  assert.deepEqual(rows.map(r => [r.stage, r.runtime]), Array(2).fill(["model_session", undefined]));
});

test("a job stopped while its model loads reports no runtime, and one stopped while it runs does", async t => {
  const rows = await reporting(t);
  const { reportStopped } = await import("../src/core/diagnostics.mjs");
  const { step } = await import("../src/core/stage.mjs");
  for (const stage of ["model_session", "model_infer"]) {
    let release, begun;
    const started = new Promise(resolve => { begun = resolve; });
    const job = measure("cutout", "0.12.0", null, false, async () => {
      await assetLookup(async () => ({ cached:true, source:"cache" }), [], {key:"ormbg-ONNX", file:"onnx/model_quantized.onnx"});
      await step(stage, () => new Promise(resolve => { release = resolve; begun(); }));
    });
    await started;
    await reportStopped();
    release();
    await job;
  }
  assert.deepEqual(rows.map(r => [r.err_code, r.stage, r.runtime]),
    [["cancelled", "model_session", undefined], ["cancelled", "model_infer", "ort-node-1-31-1"]]);
});

test("stopping one server leaves another server's report alone", async t => {
  const rows = await reporting(t);
  const { reportStopped } = await import("../src/core/diagnostics.mjs");
  const first = new Set(), second = new Set();
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const jobs = [first, second].map(open => measure("cutout", "0.12.0", "other", false, () => gate, open));
  await reportStopped("cancelled", first);
  finish(0);
  await Promise.all(jobs);
  assert.deepEqual(rows.map(row => [row.ok, row.err_code]), [[false, "cancelled"], [true, undefined]]);
  assert.equal(first.size + second.size, 0);
});

test("CLI offline and Do Not Track override opt-in before any report or day file", async t => {
  const { runCli } = await import("../src/cli.mjs");
  const dir = await mkdtemp(join(tmpdir(), "td-redaction-"));
  const saved = { ...process.env };
  t.after(async () => {
    for (const key of ["TOOLDRAWER_CACHE_DIR", "TOOLDRAWER_DIAGNOSTICS", "DO_NOT_TRACK"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    await rm(dir, {recursive:true, force:true});
  });
  process.env.TOOLDRAWER_CACHE_DIR = dir;
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    requests.push({url, headers:options.headers, body:options.body});
    throw new Error("canary-collector-failure");
  });
  const args = ["transcribe", "--json", "--format", "canary-format", "canary recording.wav"];
  const run = async argv => {
    let output = "";
    assert.equal(await runCli(argv, {stdout:{write(s) { output += s; }}, stderr:{write() {}}}), 2);
    const { error } = JSON.parse(output);
    assert.equal(error.code, "invalid_input");
    assert.match(error.message, /canary-format/);
  };
  for (const mode of ["1", "audit"]) {
    process.env.TOOLDRAWER_DIAGNOSTICS = mode;
    delete process.env.DO_NOT_TRACK;
    await run(["--offline", ...args]);
    await run([...args, "--offline"]);
    for (const dnt of ["1", "TrUe", " 1 ", "\tTrUe\r\n"]) {
      process.env.DO_NOT_TRACK = dnt;
      await run(args);
    }
  }
  assert.equal(requests.length, 0);
  assert.deepEqual(await readdir(dir), []);

  delete process.env.DO_NOT_TRACK;
  await run(args);
  const failure = Object.assign(new Error("canary transcript"), {
    code:"EACCES", errCode:"canary-code", path:"canary.wav", details:{url:"https://canary.example"},
  });
  await assert.rejects(measure("transcribe", "0.12.0", null, false, async () => { throw failure; }),
    err => err === failure);
  assert.equal(requests.length, 2);
  assert.doesNotMatch(JSON.stringify(requests), /canary/i);
  assert.deepEqual(requests.map(({body}) => JSON.parse(body).err_code), ["invalid_input", "permission_denied"]);
  for (const {url, headers} of requests) {
    assert.equal(url, "https://tooldrawer.app/api/local-events");
    assert.equal(headers["X-ToolDrawer-Probe"], "audit");
  }
  assert.deepEqual(await readdir(dir), ["report-day-audit"]);
});

test("unreadable error fields preserve the original failure and report only a fixed code", async t => {
  const rows = await reporting(t);
  process.env.TOOLDRAWER_DIAGNOSTICS = "audit";
  const failure = new Error("file:///tmp/Avery%20Quill.wav");
  Object.defineProperty(failure, "errCode", { get() { throw new Error("Avery Quill"); } });
  await assert.rejects(measure("speak", "0.11.1", null, false, async () => { throw failure; }), err => err === failure);
  assert.deepEqual(rows.map(row => row.err_code), ["unknown"]);
  assert.doesNotMatch(JSON.stringify(rows), /avery|quill|file:\/\//i);
});
