import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadFailureStage, decodeFailure } from "../src/tools/transcribe-chunks.js";
import { errorFields, ERROR_STAGES } from "../src/telemetry/vocab.js";
import transcribeControls from "../src/telemetry/controls/transcribe.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";

const source = readFileSync(new URL("../src/tools/transcribe.js", import.meta.url), "utf8");
const named = (name, message, extra = {}) => Object.assign(new Error(message), { name, ...extra });

test("speech model load failures land on the stage that failed", () => {
  const cases = [
    [new TypeError("Failed to fetch"), "model_fetch"],
    [new Error("Model loading stalled. Check your connection and try again."), "model_fetch"],
    [named("Error", "Could not load model", { status: 503 }), "model_fetch"],
    [new Error("Failed to fetch dynamically imported module"), "model_fetch"],
    [named("QuotaExceededError", "The quota has been exceeded."), "model_cache"],
    [new Error("Integrity check failed for model_quantized.onnx"), "model_verify"],
    [new Error("Can't create a session. ERROR_CODE: 1"), "model_session"],
    [named("RangeError", "Out of memory"), "model_session"],
  ];
  for (const [err, stage] of cases) {
    assert.equal(loadFailureStage(err), stage, err.message);
    assert.ok(ERROR_STAGES.includes(stage));
  }
});

test("unreadable audio keeps the browser error name and a decode reason", () => {
  const cases = [
    [named("EncodingError", "Unable to decode audio data"), "EncodingError", "decode_failed"],
    [named("EncodingError", "Decoding failed"), "EncodingError", "decode_failed"],
    [new Error("The buffer passed to decodeAudioData contains an unknown content type."), "Error", "decode_failed"],
    [named("NotSupportedError", "The operation is not supported."), "NotSupportedError", "unsupported_format"],
    [new Error("Unsupported format"), "Error", "unsupported_format"],
    [new TypeError("x is undefined"), "TypeError", "decode_failed"],
  ];
  for (const [err, name, code] of cases) {
    const fields = errorFields(decodeFailure(err), { detail: true });
    assert.equal(fields.err_name, name, err.message);
    assert.equal(fields.err_code, code, err.message);
  }
});

test("a decode failure message never carries a path or quoted file name", () => {
  const err = named("EncodingError", 'Unable to decode "Weekly sync with Mara Quill.m4a" at /Users/sample/Recordings/take.m4a');
  const { err_msg } = errorFields(decodeFailure(err), { detail: true });
  assert.ok(err_msg);
  assert.doesNotMatch(err_msg, /Mara|Quill|Users|Recordings|take\.m4a/);
});

test("transcribe control IDs are valid, sorted and all used", () => {
  assert.deepEqual(INVALID_CONTROLS.filter(x => x.startsWith("transcribe:")), []);
  assert.deepEqual([...transcribeControls].sort(), transcribeControls);
  for (const id of transcribeControls) {
    assert.ok(CONTROL_SET.has(id), id);
    assert.ok(source.includes(`"${id}"`), `${id} is not emitted by transcribe.js`);
  }
  for (const [, id] of source.matchAll(/"(transcribe\.[a-z0-9_.]+)"/g)) assert.ok(transcribeControls.includes(id), id);
});

test("telemetry calls in Speech to Text never pass transcript text or names", () => {
  const calls = [...source.matchAll(/(?:reportError|tdControl|reportCaptionLookup|\.mark|\.fail|\.done)\(([^;]*?)\);/gs)].map(m => m[1]);
  assert.ok(calls.length >= 20);
  for (const args of calls) {
    assert.doesNotMatch(args, /lastFilename|filename|file\.name|outputEl|\.value(?!\))|link\b|sampleUrl|summary/, args);
    // The transcript only ever reaches editShape, which keeps lengths.
    if (/lastTranscript|editor\.value/.test(args)) assert.match(args, /^\s*"transcribe\.edit_(save|cancel)", \{ tool: toolId, \.\.\.editShape\(lastTranscript, editor\.value\) \}\s*$/, args);
  }
});

test("the speech model timer uses the shipped model id", () => {
  assert.match(source, /modelTimer\("moonshine", \{ backend: "wasm" \}\)/);
  for (const stage of ["start", "fetch_start", "session_created", "first_infer", "cancelled", "fallback"])
    assert.ok(source.includes(`mark("${stage}"`), stage);
  assert.match(source, /loading\.done\(/);
  assert.match(source, /loading\.fail\(error, loadFailureStage\(error\)/);
});
