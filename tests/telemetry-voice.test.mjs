import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import voiceControls from "../src/telemetry/controls/voice.js";
import { CONTROL_SET } from "../src/telemetry/controls/index.js";
import { validEvent } from "../src/worker/event-schema.js";
import { ERROR_STAGES, editShape, errorFields } from "../src/telemetry/vocab.js";
import { voiceFailStage } from "../src/tools/voice.js";
import { modelError } from "../src/tools/engine.js";
import { onDiagnostic } from "../src/ui/metrics.js";
import { createVoiceHarness } from "./voice-harness.mjs";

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

// The engine sees the first failure, only the panel sees the second.
for (const [what, replies, report, says] of [
  ["a failed download", [{ error: "Failed to fetch", errorName: "TypeError" }],
    ["model_fetch", "TypeError", "fetch_failed"], /^The voice couldn’t download\. .*press Play again\.$/],
  ["a reply without sound", [{ progress: { phase: "ready", gpu: false } }, { result: {} }],
    ["model_infer", "TypeError", "unknown"], /^The voice stopped\. /],
]) test(what + " is reported once, with its real cause, and the person reads a plain sentence", async t => {
  const reports = [];
  t.after(onDiagnostic(e => { if (e.event === "error" && e.fields.model_id && !e.fields.fallback) reports.push(e); }));
  // Equal reports within two seconds count as one. Here each look at the clock takes three.
  let clock = 0;
  t.mock.method(performance, "now", () => clock += 3000);
  const { container, tool } = createVoiceHarness(t, { workerBehavior: worker => {
    for (const data of replies) worker.onmessage({ data });
  } });
  tool.applyInput({ text: "A tiny radio sat on the windowsill." });
  container.querySelector("#v-playBtn").click();
  const sentence = () => container.querySelector("#v-err").textContent;
  await t.waitFor(() => assert.ok(sentence(), "the panel never said that it failed"), { timeout: 10000 });
  assert.match(sentence(), says);
  assert.deepEqual(reports.map(e => [e.action, e.fields.err_name, e.fields.err_code]), [report]);
});

test("voice does not emit the panel mode event (panel-app.js owns it)", () => {
  assert.ok(!/panelEvent\(/.test(source));
  assert.ok(!/metric\(\s*"panel"/.test(source));
});

test("voiceFailStage keeps the engine's stage and names the rest by how far the run got", () => {
  const offline = new TypeError("Failed to fetch");
  assert.match(modelError(offline), /Could not download the local model/);
  assert.equal(errorFields(offline).err_code, "fetch_failed");

  assert.equal(voiceFailStage(Object.assign(new Error("x"), { stage: "model_verify" }), "load"), "model_verify");
  assert.equal(voiceFailStage(Object.assign(new Error("x"), { stage: "not_a_stage" }), "infer"), "model_infer");
  assert.equal(voiceFailStage(Object.assign(new Error("slow"), { name: "VoiceFrameTimeout" }), "load"), "panel");
  assert.equal(voiceFailStage(new Error("Can't create a session"), "load"), "model_session");
  assert.equal(voiceFailStage(new RangeError("bad"), "output"), "output");
  assert.equal(voiceFailStage(new Error("Add some words first."), "run"), "run");
  assert.equal(voiceFailStage(null, "load"), "model_session");
  for (const err of [offline, null, "text", {}]) {
    for (const phase of ["load", "infer", "output", "run"]) assert.ok(ERROR_STAGES.includes(voiceFailStage(err, phase)));
  }
});
