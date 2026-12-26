import assert from "node:assert/strict";
import test from "node:test";
import { wavHeader } from "../../src/tools/encode-wav.js";
import { subtitleWords } from "../../packages/tooldrawer/src/core/subtitle-input.mjs";
import { timedNarration } from "./pipeline.mjs";

const first = "1\n00:00:00,001 --> 00:00:00,003\n¡Hola!";
const pair = first + "\n\n2\n00:00:00,004 --> 00:00:00,006\nAdiós.";
const memory = new Map([["¡Hola!", "Hello!"], ["Adiós.", "Goodbye."]]);
const options = {
  from: "es", to: "en",
  translate: text => ({ language: "en", text: memory.get(text) }),
  speak: () => clip(24),
};

function clip(frames, value = 1, rate = 24000) {
  return Buffer.concat([Buffer.from(wavHeader(frames * 2, rate)), Buffer.alloc(frames * 2, value)]);
}

test("reopens the English SRT and matches every PCM byte, including gaps, padding and exact fit", async () => {
  const spoken = [];
  const result = await timedNarration(pair, {
    ...options,
    async speak(text, { number, language }) {
      spoken.push([text, language]);
      return number === 1 ? clip(48) : clip(24, 2);
    },
  });
  assert.equal(result.status, "ready");
  assert.deepEqual(spoken, [["Hello!", "en"], ["Goodbye.", "en"]]);
  assert.deepEqual(subtitleWords(result.srt), [
    { start: 0.001, end: 0.003, text: "Hello!" },
    { start: 0.004, end: 0.006, text: "Goodbye." },
  ]);
  assert.deepEqual(Buffer.from(result.wav), Buffer.concat([
    Buffer.from(wavHeader(288, 24000)), Buffer.alloc(48), Buffer.alloc(96, 1),
    Buffer.alloc(48), Buffer.alloc(48, 2), Buffer.alloc(48),
  ]));
});

test("a single extra frame cannot use a gap or push another line, including the final line", async () => {
  const result = await timedNarration(pair, {
    ...options, speak: (_, { number }) => clip(number === 1 ? 49 : 96),
  });
  assert.equal(result.status, "overflow");
  assert.equal(result.wav, null);
  assert.deepEqual(result.timings.map(t => [t.start, t.overflow, t.overMs]), [[24, 1, 1], [96, 48, 2]]);
  assert.equal(subtitleWords(result.srt).length, 2);
});

test("WebVTT normalizes line breaks, style and accents and stays sample accurate late in a clip", async () => {
  const source = "\uFEFFWEBVTT\r\n\r\nNOTE ignore\r\n\r\nkey\r\n01:01.001 --> 01:01.999 align:start\r\n<i>Adio\u0301s.</i>";
  const result = await timedNarration(source, options);
  assert.match(result.srt, /00:01:01,001 --> 00:01:01,999\nGoodbye\./);
  assert.equal(result.timings[0].start, 61001 * 24);
  assert.equal(result.wav.length, 61999 * 48 + 44);
});

test("invalid timelines, missing separators and script or language switches fail before translation", async () => {
  let calls = 0;
  for (const source of [
    "", first.replace("00,003", "00,001"), first.replace("00,003", "60,003"),
    pair.replace("00,004", "00,002"), pair.replace("\n\n", "\n"),
    first.replace("00:00:00,003", "00:10:00,001"),
    pair.replace("Adiós.", "<lang fr>Au revoir.</lang>"), pair + " 世界",
    first.replace("¡Hola!", " "), first.replace("¡Hola!", "a".repeat(501)),
  ]) {
    await assert.rejects(timedNarration(source, { ...options, translate() { calls++; } }));
  }
  assert.equal(calls, 0);
});

test("no inferred locale, reverse pair, source echo, missing translation or silent script loss", async () => {
  let calls = 0;
  const speak = () => { calls++; return clip(24); };
  for (const [from, to] of [["en", "es"], ["es", "fr"], ["auto", "en"], ["es-MX", "en"], [undefined, "en"]]) {
    await assert.rejects(timedNarration(first, { ...options, from, to, speak }), /Spanish to English/);
  }
  for (const invalid of [null, { language: "fr", text: "Salut" },
    ...[undefined, "", "Adiós.", "Hi 世界", "Hi\n\n2", "<lang es>Hola</lang>", "…"].map(text => ({ language: "en", text }))]) {
    const translate = (text, { number }) => number === 1 ? options.translate(text) : invalid;
    await assert.rejects(timedNarration(pair, { ...options, translate, speak }), /translation for cue 2/);
  }
  assert.equal(calls, 0);
});

test("rejects blank, wrong-rate, odd, truncated and silent speech", async () => {
  for (const wav of [clip(0), clip(24, 1, 16000), clip(24).subarray(1), clip(24).subarray(0, -2), clip(24, 0)]) {
    await assert.rejects(timedNarration(first, { ...options, speak: () => wav }), /speech/);
  }
});

test("back-to-back cues share a boundary without overwriting a sample", async () => {
  const result = await timedNarration(pair.replace("00,004", "00,003"), {
    ...options, speak: (_, { number }) => clip(48, number),
  });
  const boundary = 44 + 3 * 24 * 2;
  assert.deepEqual([...result.wav.slice(boundary - 2, boundary + 2)], [1, 1, 2, 2]);
});

test("a translation memory miss never sends the Spanish fallback to speech", async () => {
  await assert.rejects(timedNarration(pair.replace("Adiós.", "À bientôt."), {
    ...options, speak: () => assert.fail("Unexpected speech"),
  }), /translation for cue 2/);
});
