import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import voiceControls from "../src/telemetry/controls/voice.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import { validEvent } from "../src/worker/observability.js";
import { ERROR_STAGES, editShape, errorFields } from "../src/telemetry/vocab.js";
import { voiceFailStage } from "../src/tools/voice.js";
import { modelError } from "../src/tools/engine.js";

const source = readFileSync(new URL("../src/tools/voice.js", import.meta.url), "utf8");
const deviceSource = readFileSync(new URL("../src/tools/device-speech.js", import.meta.url), "utf8");
const base = () => ({ tool: "voice", surface: "web", edition: "full", visit: randomUUID(), id: randomUUID() });

// Every label the voice tool can emit: press("name") plus both arms of a ternary.
function emittedLabels() {
  const names = new Set();
  for (const m of source.matchAll(/press\(([^,)]+)/g)) {
    for (const s of m[1].matchAll(/"([a-z0-9_]+)"/g)) names.add("voice." + s[1]);
  }
  for (const m of source.matchAll(/seekPress\("([a-z0-9_]+)"/g)) names.add("voice." + m[1]);
  // The device-voice fallback tags its buttons with data-td-control.
  for (const m of deviceSource.matchAll(/tdControl \|{0,2}= ([^;]+);/g)) {
    for (const s of m[1].matchAll(/"(voice\.[a-z0-9_]+)"/g)) names.add(s[1]);
  }
  return names;
}

test("voice control list is sorted, unique, merged and matches what the tool emits", () => {
  assert.deepEqual([...voiceControls].sort(), voiceControls);
  assert.equal(new Set(voiceControls).size, voiceControls.length);
  for (const id of voiceControls) assert.ok(CONTROL_SET.has(id), id);
  const emitted = emittedLabels();
  for (const id of emitted) assert.ok(voiceControls.includes(id), "missing from controls/voice.js: " + id);
  for (const id of voiceControls) assert.ok(emitted.has(id), "listed but never emitted: " + id);
});

test("every voice control validates with the fields the tool sends", () => {
  const shapes = {
    "voice.voice": { voice_id: "af_heart" },
    "voice.audition": { voice_id: "quick_luna", on: true },
    "voice.model": { requested: "auto", model: "small" },
    "voice.speed": { rate_pct: 150 },
    "voice.sentence_jump": { index: 3, count: 7, rate_pct: 100, position_s: 4 },
    "voice.scrub_drag": { drag: true, drag_ms: 840, position_s: 12, jump_s: 9, direction: "forward" },
    "voice.seek_key": { position_s: 2, jump_s: 5, direction: "backward" },
    "voice.text_edit": editShape("A tiny radio sat on the windowsill.", "A tiny radio."),
    "voice.generate": { voice_id: "bm_george", chars: 92 },
    "voice.voices": { on: false },
  };
  for (const id of voiceControls) {
    const event = { ...base(), event: "control", action: id, ...(shapes[id] ?? {}) };
    assert.ok(validEvent(event), id + " " + JSON.stringify(event));
    assert.equal(validEvent({ ...event, basic: true }), false, "controls never ride basic diagnostics");
  }
});

test("a text edit session sends sizes only", () => {
  const before = "Mara Quill read the letter aloud.";
  const after = "Mara Quill read the whole letter aloud twice.";
  const shape = editShape(before, after);
  assert.deepEqual(shape, { chars: after.length, chars_added: after.length - before.length, chars_removed: 0 });
  assert.ok(Object.values(shape).every(v => typeof v === "number"));
});

test("press() call sites never pass the script, only its length", () => {
  for (const m of source.matchAll(/press\([^;]*\);/g)) {
    const call = m[0];
    for (const name of ["curText", "raw", "editor.value", "sample.text", "s.text", "v.name"]) {
      const at = call.indexOf(name);
      if (at < 0) continue;
      const rest = call.slice(at + name.length);
      assert.match(rest, /^(\.trim\(\))?\.length/, "only a length of " + name + " may be sent: " + call);
    }
  }
});

test("the original error is reported before modelError() rewrites it", () => {
  const report = source.indexOf("failed(voiceFailStage(err");
  const message = source.indexOf("showError(modelError(err))");
  assert.ok(report > 0 && message > report);
  // No other path words an engine error before reporting it.
  assert.equal(source.match(/modelError\(\w/g).length, 1);
  assert.ok(!/Could not download/.test(source));
});

test("an error reported once is not reported again by the tool", () => {
  const body = source.slice(source.indexOf("function failed(stage, err, extra)"));
  const fn = body.slice(0, body.indexOf("\n  }\n") + 4);
  assert.match(fn, /if \(err\?\.\[REPORTED\]\) return;/);
  assert.ok(fn.indexOf("[REPORTED]) return") < fn.indexOf("reportError("));
  assert.ok(fn.indexOf("reportError(") < fn.indexOf("err[REPORTED] = true"));
  assert.match(source, /const REPORTED = Symbol\.for\("td\.reported"\)/);
});

test("voice does not emit the panel mode event (panel-app.js owns it)", () => {
  assert.ok(!/panelEvent\(/.test(source));
  assert.ok(!/metric\(\s*"panel"/.test(source));
});

test("voiceFailStage keeps the real cause behind the generic download message", () => {
  const offline = new TypeError("Failed to fetch");
  assert.equal(voiceFailStage(offline, "load"), "model_fetch");
  assert.match(modelError(offline), /Could not download the local model/);
  assert.equal(errorFields(offline).err_code, "fetch_failed");

  const safari = new TypeError("Load failed");
  assert.equal(voiceFailStage(safari, "load"), "model_fetch");

  assert.equal(voiceFailStage(Object.assign(new Error("HTTP 503"), { status: 503 }), "load"), "model_fetch");
  assert.equal(voiceFailStage(new DOMException("quota", "QuotaExceededError"), "load"), "model_cache");
  assert.equal(voiceFailStage(Object.assign(new Error("x"), { stage: "model_verify" }), "load"), "model_verify");
  assert.equal(voiceFailStage(Object.assign(new Error("x"), { stage: "not_a_stage" }), "infer"), "model_infer");
  assert.equal(voiceFailStage(Object.assign(new Error("slow"), { name: "VoiceFrameTimeout" }), "load"), "panel");
  assert.equal(voiceFailStage(new Error("Can't create a session"), "load"), "model_session");
  assert.equal(voiceFailStage(new RangeError("bad"), "output"), "output");
  assert.equal(voiceFailStage(new Error("Add some words first."), "run"), "run");
  assert.equal(voiceFailStage(null, "load"), "model_session");
  for (const err of [offline, safari, null, "text", {}]) {
    for (const phase of ["load", "infer", "output", "run"]) assert.ok(ERROR_STAGES.includes(voiceFailStage(err, phase)));
  }
});
