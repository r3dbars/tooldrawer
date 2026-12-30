import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import {
  CACHE_LEN,
  CAPTION_MAX_CHARS,
  CAPTION_MAX_SEC,
  HIDDEN_DIM,
  N_MELS,
  NUM_SPEAKERS,
  OVERLAP_MIN_SEC,
  SAMPLE_RATE,
  SPEAKER_PALETTE,
  SUBSAMPLE_FACTOR,
  alignTranscript,
  applySpeakerEdits,
  attachTranscript,
  computeMelChunk,
  createDiarizerState,
  diarizePcm,
  extractTurns,
  formatClock,
  formatClockTenths,
  formatSpeakers,
  formatSpeakersJson,
  formatSpeakersSrt,
  formatSpeakersTxt,
  formatSpeakersVtt,
  parseTranscript,
  prepareWindow,
  resamplePcmLinear,
  selectCacheFrames,
  updateDiarizerCache,
} from "../src/tools/identify-speakers/core.js";
import {
  MAX_MEDIA_FILE_BYTES,
  buildChatContextPayload,
  decodeMediaTo16k,
  installPcmFallbackPlayer,
} from "../src/tools/identify-speakers.js";
import { decodeWavTo16k, formatDurationShort } from "../src/tools/identify-speakers/player.js";
import { wavHeader } from "../src/tools/encode-wav.js";
import { resample as cliResample } from "../packages/tooldrawer/src/core/audio.mjs";
import {
  IDENTIFY_SPEAKERS_ASSETS,
  IDENTIFY_SPEAKERS_GRAPH_FILE,
} from "../src/tools/identify-speakers/assets.js";
import { createSpeakerWorker } from "../src/tools/identify-speakers/worker.js";
import {
  composeTwoSpeakerConversation,
  synthesizeTwoSpeakerPcm,
} from "../src/tools/identify-speakers/sample.js";

test("core.js is synced identically to packages/tooldrawer/src/shared/identify-speakers/core.js", async () => {
  const [webCore, pkgCore] = await Promise.all([
    readFile(new URL("../src/tools/identify-speakers/core.js", import.meta.url), "utf8"),
    readFile(new URL("../packages/tooldrawer/src/shared/identify-speakers/core.js", import.meta.url), "utf8"),
  ]);
  assert.equal(webCore, pkgCore);
});

test("no default exports in src/tools/identify-speakers/* or src/tools/identify-speakers.js", async () => {
  const files = [
    "../src/tools/identify-speakers.js",
    "../src/tools/identify-speakers/core.js",
    "../src/tools/identify-speakers/align.js",
    "../src/tools/identify-speakers/format.js",
    "../src/tools/identify-speakers/export.js",
    "../src/tools/identify-speakers/assets.js",
    "../src/tools/identify-speakers/player.js",
    "../src/tools/identify-speakers/worker.js",
    "../src/tools/identify-speakers/sample.js",
  ];
  for (const rel of files) {
    const src = await readFile(new URL(rel, import.meta.url), "utf8");
    assert.doesNotMatch(src, /\bexport\s+default\b/, `${rel} must not have a default export`);
  }
});

test("128-bin Slaney log-mel frontend produces expected shapes, silence floor, masked tail, and tone peak", () => {
  const frames = 10;
  const validFrames = 7;
  const silence = new Float32Array(2000);
  const winSilence = prepareWindow(silence, 0, frames);
  const melSilence = computeMelChunk(winSilence, frames, validFrames);

  assert.equal(melSilence.length, frames * N_MELS);
  const expectedFloor = Math.log(Math.pow(2, -24));
  for (let t = 0; t < validFrames; t++) {
    for (let m = 0; m < N_MELS; m++) {
      assert.ok(Math.abs(melSilence[t * N_MELS + m] - expectedFloor) < 1e-5);
    }
  }
  // Masked tail frames stay 0.
  for (let t = validFrames; t < frames; t++) {
    for (let m = 0; m < N_MELS; m++) {
      assert.equal(melSilence[t * N_MELS + m], 0);
    }
  }

  // A 1 kHz sine wave should peak in mid-low mel bins, well above silence floor.
  const tone = new Float32Array(SAMPLE_RATE);
  for (let i = 0; i < tone.length; i++) tone[i] = 0.5 * Math.sin((2 * Math.PI * 1000 * i) / SAMPLE_RATE);
  const winTone = prepareWindow(tone, 0, 20);
  const melTone = computeMelChunk(winTone, 20, 20);
  let maxVal = -Infinity;
  let maxBin = -1;
  for (let m = 0; m < N_MELS; m++) {
    const v = melTone[5 * N_MELS + m];
    if (v > maxVal) {
      maxVal = v;
      maxBin = m;
    }
  }
  assert.ok(maxVal > expectedFloor + 10, `expected strong peak, got ${maxVal}`);
  assert.ok(maxBin >= 20 && maxBin <= 55, `1 kHz tone should land in mid-low mel bin, got ${maxBin}`);
});

test("AOSC + FIFO speaker cache grows FIFO, caps at CACHE_LEN=264, and fills empty slots with silence", () => {
  const profile = { chunk: 340, right: 40, fifo: 40, update: 300 };
  const state = createDiarizerState(profile);
  const silence = new Float32Array(HIDDEN_DIM).fill(7.5);

  // Chunk 1: 340 frames > fifo(40), candidates=300 > CACHE_LEN(264) -> AOSC trims to 264 + 40 remaining = 304.
  const encLen1 = 380;
  const allEmbeds1 = new Float32Array(encLen1 * HIDDEN_DIM);
  for (let f = 0; f < encLen1; f++) allEmbeds1[f * HIDDEN_DIM] = f + 1;
  const logits1 = new Float32Array(encLen1 * SUBSAMPLE_FACTOR * NUM_SPEAKERS).fill(-5);
  // Speaker 0 active on frames 0..49, speaker 1 active on frames 100..149.
  for (let f = 0; f < 50 * SUBSAMPLE_FACTOR; f++) logits1[f * NUM_SPEAKERS + 0] = 4.0;
  for (let f = 100 * SUBSAMPLE_FACTOR; f < 150 * SUBSAMPLE_FACTOR; f++) logits1[f * NUM_SPEAKERS + 1] = 4.0;

  updateDiarizerCache(state, allEmbeds1, logits1, silence, profile);
  assert.equal(state.cached, CACHE_LEN);
  assert.equal(state.saved.length, CACHE_LEN);
  assert.equal(state.context.length, (CACHE_LEN + 40) * HIDDEN_DIM);

  // At least one unused speaker slot was padded with silence (value 7.5).
  let silenceSlots = 0;
  let activeSlots = 0;
  for (let slot = 0; slot < CACHE_LEN; slot++) {
    const v = state.context[slot * HIDDEN_DIM];
    if (v === 7.5) silenceSlots++;
    else if (v >= 1 && v <= 300) activeSlots++;
  }
  assert.ok(activeSlots > 0, "expected active frames preserved in cache");
  assert.ok(silenceSlots > 0, "expected unused slots filled with silence embedding");

  // Direct selectCacheFrames check returns exact CACHE_LEN valid indices (grouped by speaker slot).
  const dummyProbs = Array.from({ length: 300 }, (_, i) => {
    const p = new Float32Array(NUM_SPEAKERS);
    p[i % 2] = 0.9;
    return p;
  });
  const sel = selectCacheFrames(dummyProbs);
  assert.equal(sel.length, CACHE_LEN);
  assert.ok(sel.every((idx) => Number.isInteger(idx) && idx >= 0 && idx <= dummyProbs.length));
  assert.ok(sel.some((idx) => idx < dummyProbs.length && idx % 2 === 0));
  assert.ok(sel.some((idx) => idx < dummyProbs.length && idx % 2 === 1));
  assert.ok(sel.includes(dummyProbs.length), "expected silence padding slots for inactive speakers");
});

test("diarizePcm streams multiple chunks with mock model, updates cache, and reports progress", async () => {
  // 35 seconds of audio triggers 2 chunks (chunk 1 commits 27.2s, chunk 2 commits remaining ~7.8s).
  const pcm = new Float32Array(35 * SAMPLE_RATE);
  let calls = 0;
  const ctxLens = [];
  const progresses = [];

  const result = await diarizePcm(
    pcm,
    async ({ frames, ctxLen, attentionMask, totalEnc }) => {
      calls++;
      ctxLens.push(ctxLen);
      assert.equal(attentionMask.length, totalEnc);
      const chunkEncLen = Math.ceil(frames / SUBSAMPLE_FACTOR);
      assert.equal(totalEnc, ctxLen + chunkEncLen);

      const logits = new Float32Array(totalEnc * SUBSAMPLE_FACTOR * NUM_SPEAKERS).fill(-4);
      const baseFrame = ctxLen * SUBSAMPLE_FACTOR;
      // Chunk 1: slot 3 speaks from 1s..6s; Chunk 2: slot 1 speaks from 0.5s..5s (27.7s..32.2s global).
      if (calls === 1) {
        for (let f = 100; f < 600; f++) logits[(baseFrame + f) * NUM_SPEAKERS + 3] = 5;
      } else {
        for (let f = 50; f < 500; f++) logits[(baseFrame + f) * NUM_SPEAKERS + 1] = 5;
      }
      return {
        logits,
        chunkEmbeds: new Float32Array(chunkEncLen * HIDDEN_DIM),
        silenceEmbeds: new Float32Array(HIDDEN_DIM),
      };
    },
    { onProgress: (p) => progresses.push(p) },
  );

  assert.equal(calls, 2);
  assert.equal(ctxLens[0], 0);
  assert.ok(ctxLens[1] > 0, "second chunk must receive cached speaker context");
  assert.equal(result.speakerCount, 2);
  // Arrival order: slot 3 appeared first -> speaker_1, slot 1 appeared second -> speaker_2.
  assert.equal(result.turns[0].speakerId, "speaker_1");
  assert.equal(result.turns[1].speakerId, "speaker_2");
  assert.ok(progresses.length >= 2 && progresses.at(-1) === 1);
});

test("extractTurns bridges short gaps, filters short blips, detects overlaps, caps maxSpeakers, and picks solo 3s voice sample", () => {
  // 15 seconds = 1500 frames @ 100 Hz.
  const T = 1500;
  const probs = new Float32Array(T * NUM_SPEAKERS);

  // Slot 5 speaks first: 0.50..1.50, gap 0.15s (<0.25 bridged!), 1.65..6.50.
  for (let t = 50; t < 150; t++) probs[t * NUM_SPEAKERS + 5] = 0.92;
  for (let t = 165; t < 650; t++) probs[t * NUM_SPEAKERS + 5] = 0.95;

  // Slot 2 speaks second: overlaps slot 5 during 5.00..6.50, then solo 6.50..12.00.
  for (let t = 500; t < 1200; t++) probs[t * NUM_SPEAKERS + 2] = 0.91;

  // Slot 7 tiny 0.10s blip (filtered out by minOnSec=0.25).
  for (let t = 1300; t < 1310; t++) probs[t * NUM_SPEAKERS + 7] = 0.99;

  // Slot 0 minor 0.6s turn at 13.5..14.1 (kept unless maxSpeakers=2).
  for (let t = 1350; t < 1410; t++) probs[t * NUM_SPEAKERS + 0] = 0.88;

  const full = extractTurns(probs, { durationSec: 15, minOnSec: 0.25, minOffSec: 0.25, speakerNames: [" Lee  Ray ", "Bob"] });
  assert.equal(full.speakerCount, 3);
  assert.deepEqual(
    full.speakers.map((s) => [s.id, s.label]),
    [
      ["speaker_1", "Lee Ray"],
      ["speaker_2", "Bob"],
      ["speaker_3", "Speaker 3"],
    ],
  );
  // Slot 5's 0.15s gap was bridged into one 0.50..6.50 turn.
  assert.equal(full.turns[0].start, 0.5);
  assert.equal(full.turns[0].end, 6.5);
  assert.equal(full.turns[0].overlap, true);
  assert.equal(full.turns[1].overlap, true);
  assert.equal(full.turns[2].overlap, false);

  // Speaker 1's solo region is 0.50..5.00 -> sample must lie inside solo region (<= 5.00), length ~3.0s.
  const s1 = full.speakers[0];
  assert.ok(s1.sampleStartSec >= 0.5 && s1.sampleEndSec <= 5.0, `s1 sample ${s1.sampleStartSec}-${s1.sampleEndSec} must be solo`);
  assert.ok(Math.abs(s1.sampleEndSec - s1.sampleStartSec - 3.0) < 0.05);

  // Speaker 2's solo region is 6.50..12.00 -> sample must lie >= 6.50, length ~3.0s.
  const s2 = full.speakers[1];
  assert.ok(s2.sampleStartSec >= 6.5 && s2.sampleEndSec <= 12.0, `s2 sample ${s2.sampleStartSec}-${s2.sampleEndSec} must be solo`);
  assert.ok(Math.abs(s2.sampleEndSec - s2.sampleStartSec - 3.0) < 0.05);

  // Capping maxSpeakers=2 drops minor slot 0.
  const capped = extractTurns(probs, { durationSec: 15, maxSpeakers: 2 });
  assert.equal(capped.speakerCount, 2);
});

test("parseTranscript reads ToolDrawer JSON, chunks JSON, words JSON, SRT, and WebVTT", () => {
  const fromSegments = parseTranscript(
    JSON.stringify({ segments: [{ start: 0.5, end: 2.0, text: "Hello there." }] }),
    "demo.json",
  );
  assert.deepEqual(fromSegments, [{ start: 0.5, end: 2, text: "Hello there." }]);

  const fromChunks = parseTranscript(
    JSON.stringify({ chunks: [{ timestamp: [1.2, 3.4], text: " From chunks " }] }),
  );
  assert.deepEqual(fromChunks, [{ start: 1.2, end: 3.4, text: "From chunks" }]);

  const fromWords = parseTranscript(
    JSON.stringify({ words: [{ start: 0.1, end: 0.4, word: "Hi" }, { start: 0.5, end: 0.9, word: "everyone" }] }),
  );
  assert.equal(fromWords.length, 2);
  assert.equal(fromWords[1].text, "everyone");

  const srt = `1
00:00:01,000 --> 00:00:03,250
<i>First line</i>
second line

2
00:00:04,500 --> 00:00:06,000
Next cue
`;
  const fromSrt = parseTranscript(srt, "captions.srt");
  assert.deepEqual(fromSrt, [
    { start: 1, end: 3.25, text: "First line second line" },
    { start: 4.5, end: 6, text: "Next cue" },
  ]);

  const vtt = `WEBVTT

NOTE comment block

00:02.000 --> 00:04.500 align:start
<v Speaker 1>Welcome back.

00:01:05.100 --> 00:01:08.000
After one minute.
`;
  const fromVtt = parseTranscript(vtt, "captions.vtt");
  assert.deepEqual(fromVtt, [
    { start: 2, end: 4.5, text: "Welcome back." },
    { start: 65.1, end: 68, text: "After one minute." },
  ]);

  assert.throws(() => parseTranscript("not a transcript at all"), /Could not read timed cues/);
});

test("alignTranscript assigns by max overlap, falls back within 0.5s, and merges adjacent same-speaker blocks", () => {
  const turns = [
    { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 1.0, end: 6.0, durationSec: 5.0, overlap: false },
    { id: "turn_2", speakerId: "speaker_2", speaker: "Speaker 2", start: 6.2, end: 11.0, durationSec: 4.8, overlap: false },
  ];
  const transcript = [
    { start: 0.7, end: 0.9, text: "Near start" }, // 0.1s before turn_1 -> fallback to speaker_1
    { start: 1.1, end: 3.0, text: "Hello world." }, // inside turn_1 -> merges with above
    { start: 3.2, end: 5.8, text: "Still speaking." }, // inside turn_1 -> merges
    { start: 6.3, end: 8.5, text: "My turn now." }, // inside turn_2
    { start: 14.0, end: 15.0, text: "Far away." }, // >0.5s from any turn -> Unknown
  ];

  const aligned = alignTranscript(turns, transcript);
  assert.equal(aligned.length, 3);
  assert.equal(aligned[0].speakerId, "speaker_1");
  assert.equal(aligned[0].text, "Near start Hello world. Still speaking.");
  assert.equal(aligned[1].speakerId, "speaker_2");
  assert.equal(aligned[1].text, "My turn now.");
  assert.equal(aligned[2].speakerId, null);
  assert.equal(aligned[2].speaker, "Unknown");
});

test("applySpeakerEdits handles global rename, transitive merge, single-turn override, and preserves immutability", () => {
  const base = {
    durationSec: 20,
    speakerCount: 3,
    transcriptAligned: true,
    speakers: [
      { id: "speaker_1", label: "Speaker 1", color: "#3b82f6", speakingSec: 5, share: 0.3333, turnCount: 1, sampleStartSec: 1, sampleEndSec: 4 },
      { id: "speaker_2", label: "Speaker 2", color: "#d97706", speakingSec: 6, share: 0.4, turnCount: 1, sampleStartSec: 7, sampleEndSec: 10 },
      { id: "speaker_3", label: "Speaker 3", color: "#0d9488", speakingSec: 4, share: 0.2667, turnCount: 1, sampleStartSec: 14, sampleEndSec: 17 },
    ],
    turns: [
      { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 1, end: 6, durationSec: 5, overlap: false, text: "Hi" },
      { id: "turn_2", speakerId: "speaker_2", speaker: "Speaker 2", start: 7, end: 13, durationSec: 6, overlap: false, text: "Hey" },
      { id: "turn_3", speakerId: "speaker_3", speaker: "Speaker 3", start: 14, end: 18, durationSec: 4, overlap: false, text: "Wait" },
    ],
  };

  const edited = applySpeakerEdits(base, {
    renames: { speaker_1: "Host", speaker_2: "Guest" },
    merges: { speaker_3: "speaker_1" },
    turnOverrides: { turn_2: "speaker_1" },
  });

  // Base input is untouched.
  assert.equal(base.speakerCount, 3);
  assert.equal(base.turns[0].speaker, "Speaker 1");

  // All 3 turns now belong to Host (speaker_1), so speaker_2 and speaker_3 are removed.
  assert.equal(edited.speakerCount, 1);
  assert.equal(edited.speakers[0].id, "speaker_1");
  assert.equal(edited.speakers[0].label, "Host");
  assert.equal(edited.speakers[0].speakingSec, 15);
  assert.equal(edited.speakers[0].share, 1);
  assert.equal(edited.turns.every((t) => t.speaker === "Host"), true);
});

test("formatters produce valid JSON, SRT, VTT, and TXT with and without transcript", () => {
  const withoutText = {
    durationSec: 65,
    speakerCount: 2,
    transcriptAligned: false,
    speakers: [
      { id: "speaker_1", label: "Speaker 1", color: "#3b82f6", speakingSec: 20, share: 0.5, turnCount: 1, sampleStartSec: 2, sampleEndSec: 5 },
      { id: "speaker_2", label: "Speaker 2", color: "#d97706", speakingSec: 20, share: 0.5, turnCount: 1, sampleStartSec: 38, sampleEndSec: 41 },
    ],
    turns: [
      { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 2, end: 22, durationSec: 20, overlap: false },
      { id: "turn_2", speakerId: "speaker_2", speaker: "Speaker 2", start: 38, end: 59, durationSec: 21, overlap: true },
    ],
  };

  const txtPlain = formatSpeakersTxt(withoutText);
  assert.match(txtPlain, /00:02 - 00:22 Speaker 1/);
  assert.match(txtPlain, /00:38 - 00:59 Speaker 2 \[overlap\]/);

  const srtPlain = formatSpeakersSrt(withoutText);
  assert.match(srtPlain, /00:00:38,000 --> 00:00:59,000\nSpeaker 2/);

  const vttPlain = formatSpeakersVtt(withoutText);
  assert.ok(vttPlain.startsWith("WEBVTT\n\n"));
  assert.match(vttPlain, /00:00:38\.000 --> 00:00:59\.000\nSpeaker 2/);

  const withText = attachTranscript(withoutText, [
    { start: 38.1, end: 58.9, text: "Testing aligned text." },
  ]);
  assert.match(formatSpeakersTxt(withText), /^00:38 Speaker 2: Testing aligned text\./);
  assert.match(formatSpeakersSrt(withText), /Speaker 2: Testing aligned text\./);
  assert.match(formatSpeakersVtt(withText), /<v Speaker 2>Testing aligned text\./);

  const parsedJson = JSON.parse(formatSpeakersJson(withText));
  assert.equal(parsedJson.transcriptAligned, true);
  assert.equal(parsedJson.turns[0].text, "Testing aligned text.");
  assert.equal(formatSpeakers(withText, "text"), formatSpeakersTxt(withText));
  assert.equal(formatClock(3665), "1:01:05");
});

test("worker factory loads externalData model_q4.onnx_data and runs diarization", async () => {
  assert.equal(IDENTIFY_SPEAKERS_ASSETS.length, 2);
  let capturedOptions = null;
  const mockOrt = {
    Tensor: class {
      constructor(type, data, dims) {
        this.type = type;
        this.data = data;
        this.dims = dims;
      }
    },
    InferenceSession: {
      async create(bytes, options) {
        capturedOptions = { bytes, options };
        return {
          async run({ input_features, attention_mask }) {
            const frames = input_features.dims[1];
            const totalEnc = attention_mask.dims[1];
            const logits = new Float32Array(totalEnc * SUBSAMPLE_FACTOR * NUM_SPEAKERS).fill(-5);
            for (let f = 10; f < Math.min(200, frames); f++) logits[f * NUM_SPEAKERS + 0] = 4;
            return {
              logits: { data: logits },
              chunk_embeds: { data: new Float32Array(Math.ceil(frames / SUBSAMPLE_FACTOR) * HIDDEN_DIM) },
              silence_embeds: { data: new Float32Array(HIDDEN_DIM) },
            };
          },
          async release() {},
        };
      },
    },
  };

  const progressEvents = [];
  const handle = createSpeakerWorker({
    runtime: async () => mockOrt,
    fetchAsset: async (file, _signal, progress) => {
      progress?.(1);
      return file === IDENTIFY_SPEAKERS_GRAPH_FILE ? new Uint8Array([1, 2, 3]) : new Uint8Array([4, 5, 6, 7]);
    },
    post: (msg) => progressEvents.push(msg),
  });

  const res = await handle({ id: 1, type: "diarize", pcm: new Float32Array(SAMPLE_RATE * 3) });
  assert.ok(capturedOptions);
  assert.equal(capturedOptions.options.externalData[0].path, "model_q4.onnx_data");
  assert.equal(capturedOptions.options.externalData[0].data.length, 4);
  assert.equal(res.speakerCount, 1);
  assert.ok(progressEvents.some((e) => e.stage === "analyze"));
  await handle({ id: 2, type: "release" });

  // One bar for the whole job: it never falls back, and only a real download takes a large share.
  for (const saved of [true, false]) {
    const seen = [];
    const run = createSpeakerWorker({
      runtime: async () => mockOrt,
      fetchAsset: async (_file, _signal, progress, note) => {
        note?.({ stage: saved ? "cache_hit" : "cache_miss" });
        for (const f of [0.2, 0.6, 1]) progress(f);
        return new Uint8Array(4);
      },
      post: (msg) => Number.isFinite(msg.fraction) && seen.push([msg.stage, msg.fraction]),
    });
    await run({ id: 1, type: "diarize", pcm: new Float32Array(SAMPLE_RATE * 3) });
    seen.forEach(([, f], i) => assert.ok(!i || f >= seen[i - 1][1], `fell back from ${seen[i - 1]?.[1]} to ${f}`));
    const loaded = seen.findLast(([stage]) => stage === "download")[1];
    assert.ok(saved ? loaded < 0.2 : loaded > 0.5, `${loaded} after ${saved ? "reading" : "downloading"} the model`);
    assert.ok(seen.at(-1)[1] <= 0.98);
  }
});

test("the speaker sample alternates four complete sentences without repeating a line", async () => {
  const timing = JSON.parse(await readFile(new URL("../public/examples/speech/v1/timing.json", import.meta.url)));
  // Mark the first and last words inside each sentence's quiet margins.
  // The sign identifies the voice and the magnitude identifies the line.
  function draft(name, sign) {
    const pcm = new Float32Array(15 * SAMPLE_RATE);
    let at = 0;
    for (const [i, length] of timing[name].entries()) {
      pcm[Math.round((at + 0.25) * SAMPLE_RATE)] = sign * (i + 1);
      at += length / 24000;
      pcm[Math.round((at - 0.35) * SAMPLE_RATE)] = sign * (i + 1);
    }
    return pcm;
  }
  const pcm = composeTwoSpeakerConversation(draft("af_heart-draft", 1), draft("am_michael-draft", -1));
  assert.deepEqual([...pcm.filter(Boolean)], [1, 1, -2, -2, 3, 3, -4, -4]);
});

test("sample synthesizer and resampler produce non-empty 16 kHz PCM", () => {
  const synth = synthesizeTwoSpeakerPcm(SAMPLE_RATE);
  assert.equal(synth.length, 12.5 * SAMPLE_RATE);
  let peak = 0;
  for (let i = 0; i < synth.length; i++) peak = Math.max(peak, Math.abs(synth[i]));
  assert.ok(peak > 0.05 && peak <= 1.0);

  const conv = composeTwoSpeakerConversation(synth, synth, SAMPLE_RATE);
  assert.equal(conv.length, Math.round(13.5 * SAMPLE_RATE));

  const resampled = resamplePcmLinear(new Float32Array(48000), 48000, 16000);
  assert.equal(resampled.length, 16000);
});

test("SPEAKER_PALETTE uses Okabe-Ito 8-color palette and CSS preserves focus ring and mobile touch targets", async () => {
  assert.deepEqual(
    [...SPEAKER_PALETTE],
    ["#0072B2", "#E69F00", "#009E73", "#CC79A7", "#D55E00", "#56B4E9", "#B58900", "#64748B"],
  );
  const css = await readFile(new URL("../src/tools/identify-speakers/identify-speakers.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.is-chip-name:focus\s*\{[^}]*outline:\s*none/s);
  assert.match(css, /@media\s*\(max-width:\s*640px\),\s*\(pointer:\s*coarse\)/);
  assert.match(css, /font-size:\s*16px/);
  for (let i = 1; i <= SPEAKER_PALETTE.length; i++) assert.match(css, new RegExp(`--is-speaker-${i}:`), `speaker ${i} needs a colour`);
});

test("extractTurns maxSpeakers=2 on a 3-speaker timeline reassigns speech instead of punching silent holes", () => {
  // 15 seconds = 1500 frames @ 100 Hz.
  const T = 1500;
  const probs = new Float32Array(T * NUM_SPEAKERS);

  // Slot 0 (kept #1): 0.0..5.0s (5.0s)
  for (let t = 0; t < 500; t++) probs[t * NUM_SPEAKERS + 0] = 0.92;
  // Slot 1 (kept #2): 5.0..9.5s (4.5s)
  for (let t = 500; t < 950; t++) probs[t * NUM_SPEAKERS + 1] = 0.9;
  // Slot 2 (dropped): 10.0..12.0s (2.0s) where kept slot 1 has 0.25 prob (>= 0.12) -> reassigns to slot 1!
  for (let t = 1000; t < 1200; t++) {
    probs[t * NUM_SPEAKERS + 2] = 0.88;
    probs[t * NUM_SPEAKERS + 1] = 0.25;
    probs[t * NUM_SPEAKERS + 0] = 0.03;
  }
  // Slot 2 (dropped): 12.5..14.0s (1.5s) where kept slots have < 0.12 prob -> reassigns to correlated kept slot (slot 1)!
  for (let t = 1250; t < 1400; t++) {
    probs[t * NUM_SPEAKERS + 2] = 0.85;
    probs[t * NUM_SPEAKERS + 1] = 0.04;
    probs[t * NUM_SPEAKERS + 0] = 0.01;
  }

  const uncapped = extractTurns(probs, { durationSec: 15, maxSpeakers: 8 });
  assert.equal(uncapped.speakerCount, 3);

  const capped = extractTurns(probs, { durationSec: 15, maxSpeakers: 2 });
  assert.equal(capped.speakerCount, 2);

  // Speech during 10.0..12.0 and 12.5..14.0 must be preserved (no silent hole punched!).
  const covered10to12 = capped.turns.some((t) => t.start <= 10.05 && t.end >= 11.95);
  const covered125to14 = capped.turns.some((t) => t.start <= 12.55 && t.end >= 13.95);
  assert.equal(covered10to12, true, "dropped speaker turn 10..12s must be reassigned, not deleted");
  assert.equal(covered125to14, true, "dropped speaker turn 12.5..14s must be reassigned, not deleted");

  const totalSpoken = capped.speakers.reduce((acc, s) => acc + s.speakingSec, 0);
  assert.ok(totalSpoken >= 12.9, `expected >= 12.9s preserved speech, got ${totalSpoken}`);

  // Specifically, 10..12s had slot 1 at 0.25 (>= 0.12), so it must belong to speaker_2 (slot 1).
  const turnAt11 = capped.turns.find((t) => t.start <= 11 && t.end >= 11);
  assert.equal(turnAt11?.speakerId, "speaker_2");
});

test("alignTranscript emits caption-sized SRT/VTT cues, sanitizes speaker names, and keeps paragraph JSON/TXT", () => {
  const base = {
    durationSec: 30,
    speakerCount: 2,
    speakers: [
      { id: "speaker_1", label: "Dr. <Alice>\nSmith", color: SPEAKER_PALETTE[0], speakingSec: 24, share: 0.8, turnCount: 1, sampleStartSec: 0, sampleEndSec: 3 },
      { id: "speaker_2", label: "Bob > Host", color: SPEAKER_PALETTE[1], speakingSec: 6, share: 0.2, turnCount: 1, sampleStartSec: 24, sampleEndSec: 27 },
    ],
    turns: [
      { id: "turn_1", speakerId: "speaker_1", speaker: "Dr. <Alice>\nSmith", start: 0, end: 24, durationSec: 24, overlap: false },
      { id: "turn_2", speakerId: "speaker_2", speaker: "Bob > Host", start: 24.1, end: 29.5, durationSec: 5.4, overlap: false },
    ],
  };

  // Six 4-second segments for Speaker 1 merge into one 24s paragraph turn in JSON/TXT,
  // but must remain readable caption-sized cues (<= 6s, <= 84 chars) in SRT/VTT.
  const segments = [
    { start: 0.0, end: 4.0, text: "Welcome everyone to our quarterly product engineering review session." },
    { start: 4.1, end: 8.0, text: "First we will walk through the latency improvements we shipped this week." },
    { start: 8.1, end: 12.0, text: "Our browser inference path now stays completely local on every laptop." },
    { start: 12.1, end: 16.0, text: "Memory usage dropped significantly once we disposed intermediate tensors." },
    { start: 16.1, end: 20.0, text: "Next we want to cover subtitle readability for long speaker monologues." },
    { start: 20.1, end: 23.9, text: "Nobody wants a twenty-four second wall of text covering their video." },
    { start: 24.2, end: 29.0, text: "Agreed, short caption cues make transcripts far easier to follow." },
  ];

  const aligned = attachTranscript(base, segments);
  // JSON/TXT preserve clean merged paragraph turns (2 turns total).
  assert.equal(aligned.turns.length, 2);
  const parsedJson = JSON.parse(formatSpeakersJson(aligned));
  assert.equal(parsedJson.turns.length, 2);
  assert.ok(parsedJson.turns[0].text.includes("Welcome everyone") && parsedJson.turns[0].text.includes("wall of text"));

  // SRT/VTT expand into >= 7 caption-sized cues, each <= 6s and <= 84 chars of caption text.
  const srt = formatSpeakersSrt(aligned);
  const vtt = formatSpeakersVtt(aligned);
  const srtBlocks = srt.trim().split(/\n\n+/);
  assert.ok(srtBlocks.length >= 7, `expected >= 7 SRT cues, got ${srtBlocks.length}`);
  for (const cue of aligned.turns.flatMap((t) => t.cues || [])) {
    assert.ok(cue.end - cue.start <= CAPTION_MAX_SEC + 0.01, `cue too long: ${cue.end - cue.start}s`);
    assert.ok(cue.text.length <= CAPTION_MAX_CHARS, `cue text too long: ${cue.text.length} chars`);
  }

  // Speaker names must have [\r\n<>]+ sanitized so WebVTT <v ...> tags are never corrupted.
  assert.match(vtt, /<v Dr\. Alice Smith>/);
  assert.match(vtt, /<v Bob Host>/);
  assert.doesNotMatch(vtt, /<v [^>]*[\r\n<]/);
  assert.match(srt, /Dr\. Alice Smith: Welcome everyone/);
  assert.match(srt, /Bob Host: Agreed/);
});

test("OVERLAP_MIN_SEC is 0.25s, aligned overlap reflects output turns, and TXT never shows identical start/end", () => {
  assert.equal(OVERLAP_MIN_SEC, 0.25);

  // 70ms handoff between speakers should NOT be flagged as overlap; 400ms overlap SHOULD be flagged.
  const T = 600;
  const probs = new Float32Array(T * NUM_SPEAKERS);
  for (let t = 0; t < 207; t++) probs[t * NUM_SPEAKERS + 0] = 0.9; // 0.00..2.07
  for (let t = 200; t < 400; t++) probs[t * NUM_SPEAKERS + 1] = 0.9; // 2.00..4.00 (0.07s handoff -> NOT overlap)
  for (let t = 360; t < 550; t++) probs[t * NUM_SPEAKERS + 2] = 0.9; // 3.60..5.50 (0.40s overlap with slot 1 -> YES overlap)

  const res = extractTurns(probs, { durationSec: 6 });
  assert.equal(res.turns[0].overlap, false, "70ms handoff must not trigger overlap");
  assert.equal(res.turns[1].overlap, true);
  assert.equal(res.turns[2].overlap, true);

  // Aligned non-overlapping segments must report overlap=false even if underlying raw diarization turns overlapped.
  const aligned = alignTranscript(res.turns, [
    { start: 2.1, end: 3.5, text: "First speaker finishes cleanly." },
    { start: 3.7, end: 5.2, text: "Second speaker starts after." },
  ]);
  assert.equal(aligned.length, 2);
  assert.equal(aligned[0].overlap, false);
  assert.equal(aligned[1].overlap, false);

  // Sub-second turn within same integer second (20.1..20.6) must NOT render "00:20 - 00:20".
  const txt = formatSpeakersTxt({
    turns: [
      { id: "turn_1", speakerId: "speaker_1", speaker: "Speaker 1", start: 20.1, end: 20.6, durationSec: 0.5, overlap: false },
    ],
  });
  assert.equal(txt.trim(), "00:20.1 - 00:20.6 Speaker 1");
  assert.equal(formatClockTenths(65.4), "01:05.4");
});

test("decodeMediaTo16k enforces 500 MB file size guard and avoids unconditional buffer.slice(0)", async () => {
  let readCalled = false;
  await assert.rejects(
    () =>
      decodeMediaTo16k({
        size: MAX_MEDIA_FILE_BYTES + 1,
        async arrayBuffer() {
          readCalled = true;
          return new ArrayBuffer(0);
        },
      }),
    (err) => err?.code === "too_large" && /500 MB/.test(err.message),
  );
  assert.equal(readCalled, false, "oversized files must fail before arrayBuffer()");

  // Primary decode path must pass buffer directly without calling slice(0).
  const prevAudioCtx = globalThis.AudioContext;
  let sliceCalled = false;
  const fakeBuf = new ArrayBuffer(16);
  fakeBuf.slice = () => {
    sliceCalled = true;
    return new ArrayBuffer(16);
  };
  globalThis.AudioContext = class {
    async decodeAudioData(buf) {
      assert.equal(buf, fakeBuf);
      return {
        sampleRate: SAMPLE_RATE,
        numberOfChannels: 1,
        length: 4,
        getChannelData: () => new Float32Array([0.1, 0.2, 0.3, 0.4]),
      };
    }
    async close() {}
  };
  try {
    const pcm = await decodeMediaTo16k({
      size: 16,
      async arrayBuffer() {
        return fakeBuf;
      },
    });
    assert.equal(sliceCalled, false, "primary decode path must not duplicate buffer via slice(0)");
    assert.equal(pcm.length, 4);
  } finally {
    if (prevAudioCtx === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = prevAudioCtx;
  }
});

test("decodeWavTo16k matches Node WAV scaling, stereo averaging, windowed-sinc resampling, and limits", async () => {
  // 16 kHz stereo 16-bit PCM WAV with an extra LIST chunk before data.
  const samples = new Int16Array([32767, -32768, 16384, -16384, 1, 1, 0, -1]);
  const listBody = new Uint8Array([0x49, 0x4e, 0x46, 0x4f, 0x00]); // odd length (5) to test pad byte
  const header = new Uint8Array(44 + 8 + listBody.length + 1 + samples.byteLength);
  const view = new DataView(header.buffer);
  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) header[off + i] = s.charCodeAt(i);
  };
  writeStr(0, "RIFF");
  view.setUint32(4, header.byteLength - 8, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 2, true); // stereo
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  writeStr(36, "LIST");
  view.setUint32(40, listBody.length, true);
  header.set(listBody, 44);
  const dataOff = 44 + listBody.length + 1;
  writeStr(dataOff, "data");
  view.setUint32(dataOff + 4, samples.byteLength, true);
  header.set(new Uint8Array(samples.buffer), dataOff + 8);

  const mono = await decodeWavTo16k(header.buffer);
  assert.ok(mono instanceof Float32Array);
  assert.equal(mono.length, 4);
  const expected = new Float32Array([
    (32767 / 32768 + -32768 / 32768) / 2,
    (16384 / 32768 + -16384 / 32768) / 2,
    (1 / 32768 + 1 / 32768) / 2,
    (0 + -1 / 32768) / 2,
  ]);
  assert.deepEqual(mono, expected);

  // 48 kHz mono and 44.1 kHz stereo WAVs match CLI audio.mjs windowed-sinc resample bit-for-bit
  // across multi-block (>65536 frames) streams and preserve exact resampled duration.
  for (const [rate, channels, frames] of [[48000, 1, 70000], [44100, 2, 4410]]) {
    const i16 = new Int16Array(frames * channels);
    const monoSrc = new Float32Array(frames);
    for (let f = 0; f < frames; f++) {
      const a = ((f * 251) % 65536) - 32768;
      const b = channels === 2 ? (((f * 131 + 1000) % 65536) - 32768) : a;
      i16[f * channels] = a;
      if (channels === 2) i16[f * channels + 1] = b;
      monoSrc[f] = Math.max(-1, Math.min(1, (channels === 2 ? a / 32768 + b / 32768 : a / 32768) / channels));
    }
    const wavBuf = Buffer.concat([Buffer.from(wavHeader(i16.byteLength, rate, channels)), Buffer.from(i16.buffer)]);
    const got = await decodeWavTo16k(wavBuf.buffer.slice(wavBuf.byteOffset, wavBuf.byteOffset + wavBuf.byteLength));
    assert.equal(got.length, Math.round((frames * SAMPLE_RATE) / rate));

    async function* blocks() {
      for (let at = 0; at < monoSrc.length; at += 65536) {
        yield monoSrc.subarray(at, Math.min(monoSrc.length, at + 65536));
      }
    }
    const cliParts = [];
    for await (const chunk of cliResample(blocks(), rate, SAMPLE_RATE)) cliParts.push(chunk);
    const cliOut = new Float32Array(cliParts.reduce((s, c) => s + c.length, 0));
    let w = 0;
    for (const c of cliParts) {
      cliOut.set(c, w);
      w += c.length;
    }
    assert.deepEqual(got, cliOut, `${rate} Hz ${channels}ch WAV must match CLI resample bit-for-bit`);
  }

  // Truncated WAV returns null instead of partially decoding.
  const trunc = Buffer.concat([Buffer.from(wavHeader(32, SAMPLE_RATE, 1)), Buffer.alloc(8)]);
  assert.equal(await decodeWavTo16k(trunc.buffer.slice(trunc.byteOffset, trunc.byteOffset + trunc.byteLength)), null);

  // The full path must not hand the same bytes to a more permissive decoder.
  await assert.rejects(decodeMediaTo16k(new File([trunc], "copy.wav")), {
    name: "EncodingError", message: /WAV file is incomplete/,
  });

  // Pathological low-rate WAV whose resampled length would exceed the 12-hour memory cap fails cleanly.
  const hugeFrames = 50000;
  const lowRateHeader = Buffer.from(wavHeader(hugeFrames, 1, 1));
  // Override bits=8, blockAlign=1, byteRate=1 so 50,000 bytes = 50,000s (~13.9 hours > 12h cap).
  lowRateHeader.writeUInt32LE(1, 28);
  lowRateHeader.writeUInt16LE(1, 32);
  lowRateHeader.writeUInt16LE(8, 34);
  const lowRateWav = Buffer.concat([lowRateHeader, Buffer.alloc(hugeFrames, 128)]);
  await assert.rejects(
    () => decodeWavTo16k(lowRateWav.buffer.slice(lowRateWav.byteOffset, lowRateWav.byteOffset + lowRateWav.byteLength)),
    (err) => err?.code === "too_large" && /12 hours/.test(err.message),
  );
});

test("decodeMediaTo16k decodes 16 kHz and 48 kHz WAV directly and uses 16 kHz OfflineAudioContext otherwise", async () => {
  // 1. 16 kHz WAV bypasses Web Audio completely for exact Node parity.
  const i16 = new Int16Array([0, 1, -1, 16384, -32768, 32767]);
  const wav = Buffer.concat([Buffer.from(wavHeader(i16.byteLength, SAMPLE_RATE, 1)), Buffer.from(i16.buffer)]);
  const wavAb = wav.buffer.slice(wav.byteOffset, wav.byteOffset + wav.byteLength);

  // 2. 48 kHz WAV also decodes directly via matching windowed-sinc resampler without Web Audio.
  const i16_48 = new Int16Array(480);
  const wav48 = Buffer.concat([Buffer.from(wavHeader(i16_48.byteLength, 48000, 1)), Buffer.from(i16_48.buffer)]);
  const wav48Ab = wav48.buffer.slice(wav48.byteOffset, wav48.byteOffset + wav48.byteLength);

  const prevOffline = globalThis.OfflineAudioContext;
  const prevAudio = globalThis.AudioContext;
  let audioCtxCalls = 0;
  let offlineArgs = null;
  globalThis.AudioContext = class {
    constructor() {
      audioCtxCalls++;
    }
  };
  globalThis.OfflineAudioContext = class {
    constructor(ch, len, rate) {
      offlineArgs = { ch, len, rate };
    }
    async decodeAudioData() {
      return {
        sampleRate: offlineArgs.rate,
        numberOfChannels: 1,
        length: 3,
        getChannelData: () => new Float32Array([0.25, -0.25, 0.5]),
      };
    }
  };
  try {
    const direct = await decodeMediaTo16k({
      size: wavAb.byteLength,
      async arrayBuffer() {
        return wavAb;
      },
    });
    assert.equal(audioCtxCalls, 0, "16 kHz PCM WAV must not open AudioContext");
    assert.equal(offlineArgs, null, "16 kHz PCM WAV must not invoke OfflineAudioContext");
    assert.deepEqual(
      direct,
      new Float32Array([0, 1 / 32768, -1 / 32768, 16384 / 32768, -1, 32767 / 32768]),
    );

    const direct48 = await decodeMediaTo16k({
      size: wav48Ab.byteLength,
      async arrayBuffer() {
        return wav48Ab;
      },
    });
    assert.equal(audioCtxCalls, 0, "48 kHz PCM WAV must not open AudioContext");
    assert.equal(offlineArgs, null, "48 kHz PCM WAV must not invoke OfflineAudioContext");
    assert.equal(direct48.length, 160);

    // 3. Non-WAV input decodes via OfflineAudioContext(1, 1, 16000), never device-rate AudioContext.
    const nonWav = new Uint8Array([0x49, 0x44, 0x33, 0x03, 0, 0, 0, 0, 0, 0]).buffer;
    const fromOffline = await decodeMediaTo16k({
      size: nonWav.byteLength,
      async arrayBuffer() {
        return nonWav;
      },
    });
    assert.equal(audioCtxCalls, 0, "non-WAV must prefer OfflineAudioContext over device-rate AudioContext");
    assert.deepEqual(offlineArgs, { ch: 1, len: 1, rate: SAMPLE_RATE });
    assert.deepEqual(fromOffline, new Float32Array([0.25, -0.25, 0.5]));
  } finally {
    if (prevOffline === undefined) delete globalThis.OfflineAudioContext;
    else globalThis.OfflineAudioContext = prevOffline;
    if (prevAudio === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = prevAudio;
  }
});

test("a very short speaker is said to talk for under a second, never 0s", () => {
  assert.equal(formatDurationShort(0.3), "Under 1s");
  assert.equal(formatDurationShort(0), "0s");
  assert.equal(formatDurationShort(0.6), "1s");
  assert.equal(formatDurationShort(112), "1m 52s");
});

test("buildChatContextPayload caps turns at 40 and summarizes long meetings", () => {
  const turns = Array.from({ length: 55 }, (_, i) => ({
    id: `turn_${i + 1}`,
    speakerId: i % 2 === 0 ? "speaker_1" : "speaker_2",
    speaker: i % 2 === 0 ? "Host" : "Guest",
    start: i * 5,
    end: i * 5 + 4,
    durationSec: 4,
    overlap: false,
    text: `Turn number ${i + 1}.`,
  }));
  const payload = buildChatContextPayload({
    durationSec: 275,
    speakerCount: 2,
    speakers: [
      { id: "speaker_1", label: "Host", speakingSec: 112, share: 0.51, turnCount: 28 },
      { id: "speaker_2", label: "Guest", speakingSec: 108, share: 0.49, turnCount: 27 },
    ],
    turns,
  });
  assert.equal(payload.structured.totalTurns, 55);
  assert.equal(payload.structured.truncated, true);
  assert.equal(payload.structured.turns.length, 40);
  assert.match(payload.summary, /2 speakers · 55 turns/);
  assert.match(payload.summary, /- Host: 1m 52s \(51%, 28 turns\)/);
  assert.match(payload.summary, /15 more turns \(55 total\)/);
});

test("installPcmFallbackPlayer drives play, pause, seek, and cleanup over Web Audio", async () => {
  const prevAudioCtx = globalThis.AudioContext;
  let closed = false;
  let startedAt = null;
  globalThis.AudioContext = class {
    constructor() {
      this.state = "running";
      this.currentTime = 10;
      this.destination = {};
    }
    createBuffer(channels, length, rate) {
      return { channels, length, rate, copyToChannel() {} };
    }
    createBufferSource() {
      return {
        playbackRate: { value: 1 },
        connect() {},
        disconnect() {},
        start(_when, offset) {
          startedAt = offset;
        },
        stop() {},
      };
    }
    async suspend() {
      this.state = "suspended";
    }
    async resume() {
      this.state = "running";
    }
    async close() {
      closed = true;
      this.state = "closed";
    }
  };
  try {
    const events = [];
    const cleanups = [];
    const fakeMedia = {
      dataset: {},
      controls: true,
      removeAttribute() {},
      load() {},
      dispatch(type) {
        events.push(type);
      },
    };
    const ok = installPcmFallbackPlayer(
      { cleanup: (fn) => cleanups.push(fn) },
      fakeMedia,
      new Float32Array(SAMPLE_RATE * 4),
      SAMPLE_RATE,
    );
    assert.equal(ok, true);
    assert.equal(fakeMedia.duration, 4);
    assert.equal(fakeMedia.paused, true);
    fakeMedia.currentTime = 1.5;
    await fakeMedia.play();
    assert.equal(fakeMedia.paused, false);
    assert.equal(startedAt, 1.5);
    fakeMedia.pause();
    assert.equal(fakeMedia.paused, true);
    assert.ok(events.includes("loadedmetadata"));
    assert.ok(events.includes("play"));
    assert.ok(events.includes("pause"));
    for (const fn of cleanups) fn();
    assert.equal(closed, true);
  } finally {
    if (prevAudioCtx === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = prevAudioCtx;
  }
});
