import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { EMPTY_WAV, INCOMPLETE_AUDIO, INCOMPLETE_WAV, INVALID_WAV } from "../src/tools/wav-input.js";
import { NO_AUDIO_TRACK } from "../src/tools/mp4-audio.js";
import { decodeFailure } from "../src/tools/transcribe-chunks.js";
import { errorFields } from "../src/telemetry/vocab.js";
import transcribeControls from "../src/telemetry/controls/transcribe.js";
import { CONTROL_SET, INVALID_CONTROLS } from "../src/telemetry/controls/index.js";

const source = readFileSync(new URL("../src/tools/transcribe.js", import.meta.url), "utf8");
const named = (name, message, extra = {}) => Object.assign(new Error(message), { name, ...extra });

test("unreadable audio keeps the browser error name and a decode reason", () => {
  const cases = [
    [named("EncodingError", "Unable to decode audio data"), "EncodingError", "decode_failed"],
    [named("EncodingError", "Decoding failed"), "EncodingError", "decode_failed"],
    [named("EncodingError", EMPTY_WAV), "EncodingError", "empty_input"],
    [named("EncodingError", INCOMPLETE_WAV), "EncodingError", "truncated"],
    [named("EncodingError", INCOMPLETE_AUDIO), "EncodingError", "truncated"],
    [named("EncodingError", INVALID_WAV), "EncodingError", "decode_failed"],
    [named("EncodingError", NO_AUDIO_TRACK), "EncodingError", "empty_input"],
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
  assert.ok(calls.length > 10, "the pattern no longer finds these calls");
  for (const args of calls) {
    assert.doesNotMatch(args, /lastFilename|filename|file\.name|outputEl|\.value(?!\))|link\b|sampleUrl|summary/, args);
    // The transcript only ever reaches editShape, which keeps lengths.
    if (/lastTranscript|editor\.value/.test(args)) assert.match(args, /^\s*"transcribe\.edit_(save|cancel)", \{ tool: toolId, \.\.\.editShape\(lastTranscript, editor\.value\) \}\s*$/, args);
  }
});

test("the engine alone times the speech model load", () => {
  // One model_load timeline per load: createEngine("transcribe") times it.
  assert.doesNotMatch(source, /modelTimer/);
  assert.match(source, /createEngine\("transcribe", \{ tool: "transcribe" \}\)/);
  const engine = readFileSync(new URL("../src/tools/engine.js", import.meta.url), "utf8");
  assert.match(engine, /kind === "transcribe" \? "moonshine"/);
  for (const stage of ["start", "first_infer", "cancelled", "fallback"]) assert.ok(engine.includes(`mark("${stage}"`), stage);
});
