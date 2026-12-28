import { LOCAL_TOOLS } from "../packages/tooldrawer/src/catalog.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { localEvents, validLocalEvent } from "../src/worker/local-events.js";
const sample = {tool:"speak", version:"0.4.1", surface:"cli", agent:"terminal", os:"linux",
  hits:2, attempts:1, bytes:83, download_ms:8, ok:true, ms:100};
test("local runs accept only bounded metrics",async()=>{
  assert.ok(validLocalEvent(sample));
  for(const bad of [{path:"secret"}, {agent:"arbitrary"}, {ms:-1}, {version:"file"}, {bytes:Infinity}])
    assert.ok(!validLocalEvent({...sample,...bad}));
  const body=JSON.stringify(sample);
  const req=new Request("https://tooldrawer.app/api/local-events",{method:"POST",body,
    headers:{"content-length":String(body.length),"content-type":"application/json"}});
  const env={APP_METRICS:"on", POSTHOG_PROJECT_TOKEN:"test", PROBE:"smoke"};
  assert.equal((await localEvents(req.clone(),env,{})).status,204);
  env.EVENT_LIMIT={limit:async()=>({success:false})};
  const refused = await localEvents(req.clone(),env,{});
  assert.equal(refused.status,429);
  assert.equal(refused.headers.get("Retry-After"),"60");
  env.EVENT_LIMIT={limit:async()=>{throw new Error("synthetic limiter failure")}};
  const broken = await localEvents(req.clone(),env,{});
  assert.equal(broken.status,503);
  assert.equal(broken.headers.get("Retry-After"),null);
  const badLen = new Request("https://tooldrawer.app/api/local-events",{method:"POST",body,
    headers:{"content-length":"1e6","content-type":"application/json"}});
  env.EVENT_LIMIT={limit:async()=>({success:true})};
  assert.equal((await localEvents(badLen,env,{})).status,413);
});

test("every shipped local command has an allowed diagnostics label", () => {
  assert.ok(validLocalEvent({...sample, tool:"batch"}));
  for (const {cliName} of LOCAL_TOOLS)
    assert.ok(validLocalEvent({...sample, tool:cliName}), cliName);
});

test("audit CLI rows are kept, marked as audit with their QA run, and smoke rows are dropped", async t => {
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_, init) => { sent.push(...JSON.parse(init.body).batch); return new Response(); });
  const body = JSON.stringify(sample);
  const post = headers => new Request("https://tooldrawer.app/api/local-events", {method:"POST", body,
    headers:{"content-length":String(body.length), "content-type":"application/json", ...headers}});
  const base = {APP_METRICS:"on", POSTHOG_PROJECT_TOKEN:"test", POSTHOG_REGION:"us", RELEASE_SHA:"abc1234"};
  const send = async (env, headers) => {
    const jobs = [];
    const status = (await localEvents(post(headers), env, {waitUntil:j => jobs.push(j)})).status;
    await Promise.all(jobs);
    return {status, rows:sent.splice(0)};
  };
  const run = "z1x2c3v4b5-m1linux";
  // Real traffic keeps its release.
  const real = await send(base);
  assert.equal(real.status, 204);
  assert.equal(real.rows[0].properties.release, "abc1234");
  assert.equal(real.rows[0].properties.audit_release, undefined);
  // Audit rows go out with release "local", so adoption queries skip them, and carry the run.
  const audit = await send({...base, PROBE:"audit", PROBE_RUN:run}, {"X-ToolDrawer-QA-Run":run});
  assert.equal(audit.status, 204);
  const p = audit.rows[0].properties;
  assert.deepEqual([p.release, p.audit_release, p.qa_run, p.tool], ["local", "abc1234", run, "speak"]);
  // An audit row with no run is kept without one.
  assert.equal((await send({...base, PROBE:"audit"})).rows[0].properties.qa_run, undefined);
  // Smoke sends nothing.
  assert.equal((await send({...base, PROBE:"smoke"})).rows.length, 0);
  // A run header on real traffic, or a malformed one, is refused.
  assert.equal((await send(base, {"X-ToolDrawer-QA-Run":run})).status, 400);
  assert.equal((await send({...base, PROBE:"audit"}, {"X-ToolDrawer-QA-Run":"Robin"})).status, 400);
  assert.equal(sent.length, 0);
});

test("the CLI package accepts exactly the same QA run format as the Worker", async () => {
  const { QA_RUN_RE } = await import("../src/telemetry/qa-run.js");
  const src = (await import("node:fs")).readFileSync(new URL("../packages/tooldrawer/src/core/diagnostics.mjs", import.meta.url), "utf8");
  assert.ok(src.includes(String(QA_RUN_RE)), "packages/tooldrawer diagnostics must copy QA_RUN_RE");
});

test("CLI rows may name the model and library that ran, and every label the package sends is known", async t => {
  const { knownLabels, modelIdentity, bundledRnnoise } = await import("../packages/tooldrawer/src/core/model-identity.mjs");
  const { LOCAL_MODEL_REVS, LOCAL_RUNTIMES } = await import("../src/worker/local-events.js");
  const { MODEL_REVS } = await import("../src/telemetry/model-labels.js");
  const known = knownLabels();
  for (const rev of known.model_revs) assert.ok(LOCAL_MODEL_REVS.includes(rev), rev);
  for (const lib of known.runtimes) assert.ok(LOCAL_RUNTIMES.includes(lib), lib);
  // The shared manifest gets the website's own labels.
  assert.equal(modelIdentity("Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx", "cache").model_rev, MODEL_REVS["Kokoro-82M-v1.0-ONNX"]);
  assert.deepEqual(modelIdentity("Kokoro-82M-v1.0-ONNX", "onnx/model_quantized.onnx", "compact").model_variant, "compact");
  assert.deepEqual(modelIdentity("realesr-general-x4v3-onnx", "realesr-general-x4v3.onnx", "network").model_variant, "fp32");
  assert.equal(modelIdentity("nope", "x.onnx", "cache"), undefined);
  // RNNoise: the same labels the website sends for Clean Audio (src/telemetry/model-labels.js).
  const { SOURCE_REVS, RUNTIME_LABELS } = await import("../src/telemetry/model-labels.js");
  assert.deepEqual(bundledRnnoise(), { model_rev: SOURCE_REVS["@shiguredo/rnnoise-wasm@2025.1.5"], model_variant: "bundled",
    runtime: RUNTIME_LABELS["@shiguredo/rnnoise-wasm@2025.1.5"], bytes: 0 });
  const { bytes, ...rnnoise } = bundledRnnoise();
  assert.ok(validLocalEvent({...sample, tool:"clean-audio", ...rnnoise}));

  const named = {...sample, model_rev:"kokoro-82m-v1-0-onnx-1939ad2", model_variant:"q8", runtime:"ort-node-1-24-3"};
  assert.ok(validLocalEvent(named));
  for (const bad of [{model_variant:"int3"}, {model_rev:"Has Spaces"}, {runtime:7}, {model_rev:"x".repeat(41)}])
    assert.ok(!validLocalEvent({...named, ...bad}), JSON.stringify(bad));
  // A label from a newer package that this collector does not list yet is kept as "other".
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_, init) => { sent.push(...JSON.parse(init.body).batch); return new Response(); });
  for (const row of [named, {...named, runtime:"ort-node-9-9-9"}]) {
    const body = JSON.stringify(row);
    const jobs = [];
    const res = await localEvents(new Request("https://tooldrawer.app/api/local-events", {method:"POST", body,
      headers:{"content-length":String(body.length), "content-type":"application/json"}}),
    {APP_METRICS:"on", POSTHOG_PROJECT_TOKEN:"test", POSTHOG_REGION:"us", RELEASE_SHA:"abc1234"}, {waitUntil:j => jobs.push(j)});
    await Promise.all(jobs);
    assert.equal(res.status, 204);
    assert.ok(body.length <= 512, "fits the 512-byte row limit");
  }
  assert.deepEqual(sent.map(r => [r.properties.model_rev, r.properties.runtime]),
    [["kokoro-82m-v1-0-onnx-1939ad2", "ort-node-1-24-3"], ["kokoro-82m-v1-0-onnx-1939ad2", "other"]]);
});

test("TinyCLIP uses the website label for a browser index and the Node label for native inference", async () => {
  const { modelIdentity, RUNTIMES } = await import("../packages/tooldrawer/src/core/model-identity.mjs");
  const { FIND_MOMENTS_MODEL_KEY, FIND_MOMENTS_FILES, FIND_MOMENTS_MODEL_LABELS } = await import("../src/tools/find-moments/assets.js");
  const { bytes, ...labels } = modelIdentity(FIND_MOMENTS_MODEL_KEY, FIND_MOMENTS_FILES.model, "cache");
  assert.deepEqual({ ...labels, runtime:RUNTIMES.videoChecks }, FIND_MOMENTS_MODEL_LABELS);
  assert.match(RUNTIMES.onnx, /^ort-node-/);
  assert.ok(validLocalEvent({...sample, tool:"find-moments", ...labels}));
  for (const runtime of [RUNTIMES.videoChecks, RUNTIMES.onnx])
    assert.ok(validLocalEvent({...sample, tool:"find-moments", ...labels, runtime}));
});

test("Reframe Video reports the same pinned file but distinct Chrome and Node runtimes", async () => {
  const { modelIdentity, RUNTIMES } = await import("../packages/tooldrawer/src/core/model-identity.mjs");
  const { reframeModels } = await import("../packages/tooldrawer/src/core/reframe-assets.mjs");
  for (const { key, file } of await reframeModels()) {
    const { bytes, ...browser } = modelIdentity(key, file, "cache");
    const { bytes: nativeBytes, ...native } = modelIdentity(key, file, "cache", "node");
    assert.equal(nativeBytes, bytes);
    assert.equal(browser.runtime, RUNTIMES.videoChecks);
    assert.deepEqual(native, { ...browser, runtime: RUNTIMES.onnx });
    for (const labels of [browser, native]) assert.ok(validLocalEvent({ ...sample, tool: "reframe-video", ...labels }));
  }
});

test("an Edit Video run names its models as the website does, and its largest row fits", async () => {
  const { modelIdentity } = await import("../packages/tooldrawer/src/core/model-identity.mjs");
  const { LABELS_OF } = await import("../src/tools/edit-video/loads.js");
  const { VIDEO_FILES } = await import("../packages/tooldrawer/src/core/video-assets.mjs");
  const { LOCAL_EVENT_MAX_BYTES } = await import("../src/worker/local-events.js");
  const website = Object.values(LABELS_OF).map(x => JSON.stringify(x));
  const named = VIDEO_FILES.map(([key, file]) => modelIdentity(key, file, "network"));
  for (const { bytes, ...labels } of named) {
    assert.ok(website.includes(JSON.stringify(labels)), JSON.stringify(labels));
    assert.ok(validLocalEvent({...sample, tool:"edit-video", ...labels}));
  }
  assert.equal(new Set(named.map(({ bytes, ...labels }) => JSON.stringify(labels))).size, new Set(website).size, "every model is covered");
  // The largest file names the run, and that is the transcriber.
  const { bytes, ...speech } = named.toSorted((a, b) => b.bytes - a.bytes)[0];
  assert.deepEqual(speech, LABELS_OF.speech);
  const big = {...sample, tool:"edit-video", version:"1000.1000.1000", surface:"stdio", agent:"claude-code", ok:false, hits:1000, attempts:1000,
    bytes:2**32, download_ms:86400000, ms:86400000, err_code:"connection_reset", stage:"model_session", return_band:"same_day",
    fallback_reason:"decompress_failed", ...speech, arch:"arm64", node_major:999, os_major:999, process:"0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e"};
  assert.ok(validLocalEvent(big));
  assert.ok(JSON.stringify(big).length < LOCAL_EVENT_MAX_BYTES, String(JSON.stringify(big).length));
  // What was cut, from which file, never fits in a row.
  for (const extra of [{fillerCuts:3}, {removedSec:4}, {inputPath:"talk.mp4"}, {tool:"edit_video"}]) assert.ok(!validLocalEvent({...sample, tool:"edit-video", ...extra}));
});

test("CLI rows may carry cohort labels: architecture, Node and OS majors, the failed step and a process ID", async t => {
  const { LOCAL_STAGES } = await import("../packages/tooldrawer/src/core/stage.mjs");
  const { ERROR_STAGES } = await import("../src/telemetry/vocab.js");
  const { LOCAL_ARCHES, LOCAL_EVENT_MAX_BYTES } = await import("../src/worker/local-events.js");
  // Every stage the package can name is a web error stage.
  for (const stage of LOCAL_STAGES) assert.ok(ERROR_STAGES.includes(stage), stage);
  const process = "0f8b2c4e-1d2a-4b3c-8d4e-5f6a7b8c9d0e";
  const cohort = {arch:"arm64", node_major:22, os_major:24, process};
  // Old rows, without any of them, still pass.
  assert.ok(validLocalEvent(sample));
  assert.ok(validLocalEvent({...sample, ...cohort}));
  for (const arch of LOCAL_ARCHES) assert.ok(validLocalEvent({...sample, ...cohort, arch}), arch);
  const failed = {...sample, ...cohort, ok:false, err_code:"unknown", stage:"model_session"};
  assert.ok(validLocalEvent(failed));
  // A stage only on a failed run, and only a known one.
  assert.ok(!validLocalEvent({...sample, ...cohort, stage:"model_session"}));
  for (const bad of [{arch:"x86"}, {arch:"Riley"}, {node_major:-1}, {node_major:1000}, {node_major:"22"}, {os_major:1.5},
    {process:"Riley Example"}, {process:process.toUpperCase()}, {process:"00000000-0000-1000-8000-000000000000"}, {stage:"Riley"},
    {stage:"model_session "}])
    assert.ok(!validLocalEvent({...failed, ...bad}), JSON.stringify(bad));
  // The largest row a package can send fits the limit, and the collector forwards the labels.
  const big = {...failed, tool:"clean-audio", version:"1000.1000.1000", surface:"stdio", agent:"claude-code", hits:1000,
    attempts:1000, bytes:2**32, download_ms:86400000, ms:86400000, err_code:"connection_reset", return_band:"same_day",
    fallback_reason:"decompress_failed", model_rev:"kokoro-82m-v1-0-onnx-1939ad2", model_variant:"q8", runtime:"ort-node-1-24-3",
    node_major:999, os_major:999};
  const body = JSON.stringify(big);
  assert.ok(body.length < LOCAL_EVENT_MAX_BYTES, String(body.length));
  const sent = [];
  t.mock.method(globalThis, "fetch", async (_, init) => { sent.push(...JSON.parse(init.body).batch); return new Response(); });
  const jobs = [];
  const req = new Request("https://tooldrawer.app/api/local-events", {method:"POST", body,
    headers:{"content-length":String(body.length), "content-type":"application/json"}});
  const env = {APP_METRICS:"on", POSTHOG_PROJECT_TOKEN:"test", POSTHOG_REGION:"us", RELEASE_SHA:"abc1234"};
  assert.equal((await localEvents(req, env, {waitUntil:j => jobs.push(j)})).status, 204);
  await Promise.all(jobs);
  const p = sent[0].properties;
  assert.deepEqual([p.arch, p.node_major, p.os_major, p.stage, p.process], ["arm64", 999, 999, "model_session", process]);
  // distinct_id stays fresh per row; the process ID is the only grouping.
  assert.notEqual(p.distinct_id, process);
  // Over the limit is refused.
  const huge = JSON.stringify({...big, pad:"x".repeat(LOCAL_EVENT_MAX_BYTES)});
  const tooBig = new Request("https://tooldrawer.app/api/local-events", {method:"POST", body:huge,
    headers:{"content-length":String(huge.length), "content-type":"application/json"}});
  assert.equal((await localEvents(tooBig, env, {})).status, 413);
});
