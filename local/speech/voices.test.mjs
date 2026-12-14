import test from "node:test";
import assert from "node:assert/strict";
import { resolveVoice, voiceIds } from "./voices.mjs";

const EXPECTED_VOICES = [
  "af_heart",
  "af_bella",
  "af_nova",
  "af_sky",
  "am_michael",
  "am_adam",
  "bf_emma",
  "bm_george",
];

test("voiceIds exports all 8 Kokoro voices in canonical order", () => {
  assert.ok(Array.isArray(voiceIds));
  assert.deepEqual([...voiceIds], EXPECTED_VOICES);
});

test("defaults to af_heart for missing, empty, or generic default requests", () => {
  for (const input of [
    undefined,
    null,
    "",
    "   \t\n ",
    "default",
    "DEFAULT",
    "auto",
    "recommended",
    "default voice",
    "good voice",
    "natural voice",
  ]) {
    assert.equal(resolveVoice(input), "af_heart", `expected af_heart for ${JSON.stringify(input)}`);
  }
});

test("resolves all 8 exact Kokoro IDs with case and separator tolerance", () => {
  for (const id of EXPECTED_VOICES) {
    assert.equal(resolveVoice(id), id);
    assert.equal(resolveVoice(id.toUpperCase()), id);
    assert.equal(resolveVoice(`  ${id}  `), id);
    assert.equal(resolveVoice(id.replace("_", "-")), id);
    assert.equal(resolveVoice(id.replace("_", " ")), id);
    assert.equal(resolveVoice(`${id} voice`), id);
  }
});

test("resolves friendly names and name aliases", () => {
  const cases = [
    ["Heart", "af_heart"],
    ["heart voice", "af_heart"],
    ["Heart (Warm)", "af_heart"],
    ["Bella", "af_bella"],
    ["bella's voice", "af_bella"],
    ["Nova", "af_nova"],
    ["Sky", "af_sky"],
    ["Michael", "am_michael"],
    ["American Michael", "am_michael"],
    ["Adam", "am_adam"],
    ["Emma", "bf_emma"],
    ["British Emma", "bf_emma"],
    ["Emma, UK female", "bf_emma"],
    ["George", "bm_george"],
    ["British George", "bm_george"],
  ];

  for (const [input, expected] of cases) {
    assert.equal(resolveVoice(input), expected, `input: ${input}`);
  }
});

test("resolves natural English voice requests across all 8 voices", () => {
  const cases = [
    // af_heart
    ["good female voice", "af_heart"],
    ["a good female voice", "af_heart"],
    ["warm female", "af_heart"],
    ["warm, friendly female voice!", "af_heart"],
    ["female", "af_heart"],
    ["american female", "af_heart"],
    ["us female voice", "af_heart"],
    ["u.s. woman's voice", "af_heart"],
    ["united states female narrator", "af_heart"],
    ["american english female", "af_heart"],
    ["warm", "af_heart"],

    // af_bella
    ["soft female", "af_bella"],
    ["soft-spoken female", "af_bella"],
    ["gentle female voice", "af_bella"],
    ["calm, soothing woman", "af_bella"],
    ["soft voice", "af_bella"],

    // af_nova
    ["bright female", "af_nova"],
    ["energetic female voice", "af_nova"],
    ["upbeat woman", "af_nova"],
    ["bright", "af_nova"],

    // af_sky
    ["airy female", "af_sky"],
    ["light female voice", "af_sky"],
    ["breezy female", "af_sky"],
    ["airy voice", "af_sky"],

    // am_michael
    ["male", "am_michael"],
    ["good male voice", "am_michael"],
    ["american male", "am_michael"],
    ["deep male", "am_michael"],
    ["deep american male narrator", "am_michael"],
    ["low male voice", "am_michael"],
    ["warm male", "am_michael"],
    ["deep voice", "am_michael"],

    // am_adam
    ["crisp male", "am_adam"],
    ["crisp male voice", "am_adam"],
    ["direct male", "am_adam"],
    ["clear male voice", "am_adam"],
    ["bright male", "am_adam"],
    ["crisp", "am_adam"],

    // bf_emma
    ["british female", "bf_emma"],
    ["british female voice", "bf_emma"],
    ["uk female", "bf_emma"],
    ["u.k. female", "bf_emma"],
    ["united kingdom woman", "bf_emma"],
    ["british english female", "bf_emma"],
    ["female with an english accent", "bf_emma"],
    ["clear british female", "bf_emma"],
    ["warm british female", "bf_emma"],
    ["clear female", "bf_emma"],
    ["british voice", "bf_emma"],

    // bm_george
    ["british male", "bm_george"],
    ["british male voice", "bm_george"],
    ["uk male", "bm_george"],
    ["u.k. man's voice", "bm_george"],
    ["male with a british accent", "bm_george"],
    ["classic british male", "bm_george"],
    ["classic male", "bm_george"],
    ["british storyteller", "bm_george"],
    ["storyteller", "bm_george"],
    ["deep british male", "bm_george"],
  ];

  for (const [input, expected] of cases) {
    assert.equal(resolveVoice(input), expected, `input: ${input}`);
  }
});

test("rejects unknown, unsupported, and conflicting voice requests clearly", () => {
  const unsupported = [
    "af_sarah",
    "am_fenrir",
    "bf_isabella",
    "bm_lewis",
    "zf_xiaobei",
    "bm_heart",
    "af_george",
    "quick_luna",
    "luna",
    "samantha",
    "alloy",
    "shimmer",
    "french",
    "french female",
    "spanish male",
    "australian female",
    "irish male",
    "japanese voice",
    "robot",
    "robot male",
    "pirate voice",
    "child voice",
    "whisper female",
    "not female",
    "male female",
    "british american",
    "uk us female",
    "british bella",
    "us emma",
    "male emma",
    "female adam",
    "heart and bella",
    "voice",
    "please",
    "---",
  ];

  for (const input of unsupported) {
    assert.throws(
      () => resolveVoice(input),
      (err) => {
        assert.ok(err instanceof Error);
        assert.match(err.message, /Unsupported voice/);
        assert.ok(err.message.includes(input), `error should mention input "${input}": ${err.message}`);
        assert.ok(err.message.includes("af_heart"), `error should list supported voices: ${err.message}`);
        return true;
      },
      `expected rejection for ${JSON.stringify(input)}`
    );
  }
});

test("rejects non-string inputs clearly", () => {
  for (const input of [123, true, false, {}, []]) {
    assert.throws(
      () => resolveVoice(input),
      (err) => {
        assert.ok(err instanceof TypeError);
        assert.match(err.message, /must be a string/i);
        assert.ok(err.message.includes("af_heart"));
        return true;
      },
      `expected TypeError for ${JSON.stringify(input)}`
    );
  }
});
