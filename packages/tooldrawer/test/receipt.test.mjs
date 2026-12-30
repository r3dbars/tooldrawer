import assert from "node:assert/strict";
import test from "node:test";
import { LOCAL_TOOLS } from "../src/catalog.mjs";
import { BATCH_REASONS, batchItemReceipt, batchReceipt, receiptFor, withoutBytes } from "../src/core/receipt.mjs";

const SECRET = "marmalade";
const saved = { bytes: 1234, sha256: "a".repeat(64) };
// The scalar fields each tool returns today. A receipt keeps all of them.
const RESULTS = {
  speak: {
    tool: "speak", path: "/out/a.wav", voice: "af_heart", voiceName: "Heart", speed: 1, durationSec: 2.5,
    sampleRate: 24000, ...saved, cachedModel: true, warmSession: true, replay: false,
    firstAudioMs: 120, wavMs: 400, generatedGroups: 2, reusedGroups: 0, characters: 40,
  },
  transcribe: {
    tool: "transcribe", inputPath: "/in/a.wav", outputPath: "/out/a.srt", model: "moonshine-tiny", durationSec: 9.1, ...saved,
  },
  cutout: {
    tool: "cutout", inputPath: "/in/a.jpg", path: "/out/a.png", width: 512, height: 512, originalWidth: 800, originalHeight: 600,
    background: "transparent", transparentRatio: 0.4, holesFound: 2, holesFilled: 1, trimmed: false, square: 512, ...saved, cachedModel: false,
  },
  "clean-audio": {
    tool: "clean-audio", inputPath: "/in/a.wav", path: "/out/a.wav", sampleRate: 48000, originalDurationSec: 9, durationSec: 8,
    shortenedPauses: true, pauseCuts: 0, removedSec: 1, inputRmsDb: -20, outputRmsDb: -22, ...saved,
  },
  upscale: { tool: "upscale", inputPath: "/in/a.png", path: "/out/a.png", width: 150, height: 100, detail: 0, ...saved },
  "edit-video": {
    tool: "edit-video", inputPath: "/in/a.mp4", path: "/out/a.mp4", originalDurationSec: 60, durationSec: 55, removedSec: 5,
    fillerCuts: 3, pauseCuts: 0, held: 0, ...saved,
  },
  "add-captions": {
    tool: "add-captions", inputPath: "/in/a.mp4", path: "/out/a.mp4", durationSec: 12, wordCount: 30, ...saved,
  },
  "reframe-video": {
    tool: "reframe-video", inputPath: "/in/a.mp4", path: "/out/a-vertical.mp4", width: 720, height: 1280,
    originalWidth: 1280, originalHeight: 720, durationSec: 60, shots: 3, speakerCuts: 2, layout: "mixed",
    wholePictureScenes: 1, sceneCount: 3, analysisCached: false, ...saved,
  },
  "find-moments": {
    tool: "find-moments", inputPath: "/in/demo.mp4", outputPath: "/out/moments.json", mode: "query", query: "red shoe",
    durationSec: 45, fps: 1, sampledFrames: 45, matchCount: 1, topScore: 0.31,
    moments: [{ rank: 1, start: 4, end: 9, peakSec: 6.5, score: 0.31, confidence: "high", reason: "Strong match" }],
    exportedClips: [{ rank: 1, path: "/out/clips/moment-01.mp4", start: 4, end: 9, bytes: 2048, sha256: "a".repeat(64) }],
    thumbnails: [{ rank: 1, path: "/out/thumbs/moment-01.jpg", peakSec: 6.5, bytes: 512, sha256: "b".repeat(64) }],
    indexCached: false, ...saved,
  },
  "identify-speakers": {
    tool: "identify-speakers", inputPath: "/in/interview.wav", path: "/out/interview-speakers.json", format: "json",
    durationSec: 120, speakerCount: 2, turnCount: 14, overlapCount: 1, transcriptAligned: true,
    speakers: [
      { id: "speaker_1", label: "Host", speakingSec: 65, share: 0.55, turnCount: 7, sampleStartSec: 1, sampleEndSec: 4 },
      { id: "speaker_2", label: "Guest", speakingSec: 53, share: 0.45, turnCount: 7, sampleStartSec: 10, sampleEndSec: 13 },
    ],
    ...saved,
  },
  "remove-music": {
    tool: "remove-music", inputPath: "/in/vlog.mp4", path: "/out/vlog-no-music.mp4", musicPath: "/out/vlog-music.wav",
    stem: "both", videoCopied: true, durationSec: 30, sampleRate: 44100, channels: 2,
    musicRemovedDb: 18.4, voiceRatio: 0.62, lowVoiceWarning: false, musicBytes: 4096, musicSha256: "b".repeat(64), ...saved,
  },
};

const COMPACT_ARRAY_KEYS = new Set(["moments", "exportedClips", "thumbnails", "speakers"]);

const transcript = (lines) => {
  const segments = Array.from({ length: lines }, (_, i) => ({ start: i, end: i + 1, text: `${SECRET} two` }));
  const text = segments.map((s) => s.text).join(" ");
  return { ...RESULTS.transcribe, text, segments, srt: text, vtt: `WEBVTT\n${text}` };
};

test("every local tool has a receipt", () => {
  assert.deepEqual(LOCAL_TOOLS.map((tool) => tool.cliName).sort(), Object.keys(RESULTS).sort());
});

for (const [name, raw] of Object.entries(RESULTS)) {
  test(`${name}: keeps the saved path and every small fact`, () => {
    const path = raw.path ?? raw.outputPath;
    assert.deepEqual(receiptFor(name, raw), { ...raw, path, outputPath: path });
  });

  test(`${name}: drops contents, media and fields it does not know`, () => {
    const bulky = {
      text: SECRET, srt: SECRET, vtt: SECRET, formatted: SECRET, base64: SECRET, somethingNew: SECRET,
      segments: [{ start: 0, end: 1, text: SECRET }], timings: [1, 2], words: [SECRET], cuts: [{ text: SECRET }],
      turns: [{ id: "turn_1", speaker: SECRET, text: SECRET }], chapters: `00:00 ${SECRET}`, results: [{ query: SECRET }],
      buffer: Buffer.from(SECRET), wav: new Uint8Array(8), nested: { text: SECRET },
    };
    const receipt = receiptFor(name, { ...raw, ...bulky });
    assert.doesNotMatch(JSON.stringify(receipt), new RegExp(SECRET));
    for (const [key, value] of Object.entries(receipt)) {
      if (COMPACT_ARRAY_KEYS.has(key)) {
        assert.ok(Array.isArray(value), key);
        for (const item of value) {
          for (const [ik, iv] of Object.entries(item)) assert.notEqual(typeof iv, "object", `${key}.${ik}`);
        }
      } else {
        assert.notEqual(typeof value, "object", key);
      }
    }
    for (const key of Object.keys(bulky)) assert.ok(!(key in receipt), key);
  });

  test(`${name}: a known field holding the wrong type is left out`, () => {
    const receipt = receiptFor(name, { ...raw, bytes: [SECRET], sha256: { text: SECRET } });
    assert.ok(!("bytes" in receipt) && !("sha256" in receipt));
  });

  test(`${name}: has the fields the catalog requires of a saved file`, () => {
    const { required, oneOf } = LOCAL_TOOLS.find((tool) => tool.cliName === name).jsonSchema.output;
    const receipt = receiptFor(name, raw);
    const short = oneOf?.find((branch) => branch.title === "Short receipt");
    for (const key of [...required, ...(short?.required ?? [])]) assert.ok(key in receipt, key);
  });
}

test("the vertical video receipt counts scenes without returning the full list", () => {
  const scenes = [{ scene: null }, { scene: null }, { scene: 2 }];
  const { sceneCount: _, ...raw } = RESULTS["reframe-video"];
  const receipt = receiptFor("reframe-video", { ...raw, scenes });
  assert.equal(receipt.sceneCount, 3);
  assert.ok(!("scenes" in receipt));
});

test("a long transcript gives counts, and its receipt is no longer than a short one", () => {
  const short = receiptFor("transcribe", transcript(1));
  const long = receiptFor("transcribe", transcript(20_000));
  assert.deepEqual([short.segmentCount, short.wordCount], [1, 2]);
  assert.deepEqual([long.segmentCount, long.wordCount], [20_000, 40_000]);
  assert.ok(JSON.stringify(long).length - JSON.stringify(short).length < 10);
  assert.ok(JSON.stringify(long).length < 500);
});

test("a recording without speech says zero", () => {
  const receipt = receiptFor("transcribe", { ...RESULTS.transcribe, text: "", segments: [], srt: "", vtt: "WEBVTT\n" });
  assert.deepEqual([receipt.segmentCount, receipt.wordCount], [0, 0]);
  const warning = "No speech was found, so this file is empty.";
  assert.equal(receiptFor("transcribe", { ...RESULTS.transcribe, segments: [], warning }).warning, warning);
  assert.ok(!("warning" in receiptFor("transcribe", { ...RESULTS.transcribe, warning: SECRET })));
});

test("speech keeps its take ID, and its warning does not quote the script", () => {
  const receipt = receiptFor("speak", {
    ...RESULTS.speak, takeId: "take-1", warning: `This voice reads English text only. It skips ${SECRET}.`,
  });
  assert.equal(receipt.takeId, "take-1");
  assert.equal(receipt.warning, "This voice reads English text only. Some words were left out.");
  assert.ok(!("warning" in receiptFor("speak", RESULTS.speak)));
});

test("path wins over outputPath, and both name the same file", () => {
  const receipt = receiptFor("cutout", { ...RESULTS.cutout, path: "/out/real.png", outputPath: "/out/old.png" });
  assert.deepEqual([receipt.path, receipt.outputPath], ["/out/real.png", "/out/real.png"]);
});

test("the raw result is unchanged, and a receipt's receipt is the same", () => {
  const raw = transcript(3), before = structuredClone(raw);
  const receipt = receiptFor("transcribe", raw);
  assert.deepEqual(raw, before);
  assert.deepEqual(receiptFor("transcribe", receipt), receipt);
});

test("find-moments omits empty exportedClips and thumbnails arrays from receipts", () => {
  const receipt = receiptFor("find-moments", { ...RESULTS["find-moments"], exportedClips: [], thumbnails: [] });
  assert.ok(!("exportedClips" in receipt));
  assert.ok(!("thumbnails" in receipt));
});

test("identify-speakers omits UI hex color from speaker receipts", () => {
  const withColor = {
    ...RESULTS["identify-speakers"],
    speakers: RESULTS["identify-speakers"].speakers.map((s) => ({ ...s, color: "#3b82f6" })),
  };
  const receipt = receiptFor("identify-speakers", withColor);
  for (const s of receipt.speakers) assert.ok(!("color" in s));
});

test("an unknown tool or an unsaved result is a caller mistake", () => {
  assert.throws(() => receiptFor("toString", RESULTS.speak), TypeError);
  for (const raw of [undefined, null, {}, { ...RESULTS.transcribe, outputPath: null }]) {
    assert.throws(() => receiptFor("transcribe", raw), TypeError);
  }
});

test("a complete reply leaves out raw bytes and keeps the rest", () => {
  const result = { path: null, wav: Buffer.from("RIFF"), pcm: new Float32Array(2), raw: new ArrayBuffer(4), done() {}, missing: undefined,
    segments: [{ text: "Hello.", start: 0 }, new Uint8Array(1)], warning: "", nested: { ok: false, bytes: 4, data: new Uint8Array(1) } };
  assert.deepEqual(withoutBytes(result),
    { path: null, segments: [{ text: "Hello.", start: 0 }], warning: "", nested: { ok: false, bytes: 4 } });
});

test("a batch receipt keeps counts, firstFailure and compact items", () => {
  const raw = {
    ok: false, total: 2, succeeded: 1, failed: 1, skipped: 0, pending: 0,
    manifestPath: "/out/tooldrawer-batch.json", outputDir: "/out",
    firstFailure: { file: "bad.wav", path: "/in/bad.wav", step: "transcribe", code: "invalid_input", reason: "corrupt_input" },
    items: [
      {
        inputPath: "/in/ok.wav", status: "succeeded", reason: "ok", skipped: false, elapsedMs: 10,
        outputs: [{ tool: "transcribe", path: "/out/ok.txt", bytes: 4, sha256: "ab" }],
        text: SECRET,
      },
      {
        inputPath: "/in/bad.wav", status: "failed", reason: "corrupt_input",
        error: { step: "transcribe", code: "invalid_input", reason: "corrupt_input", message: "Could not read this recording." },
      },
    ],
  };
  const receipt = receiptFor("batch", raw);
  assert.equal(receipt.tool, "batch");
  assert.equal(receipt.path, raw.manifestPath);
  assert.equal(receipt.manifestPath, raw.manifestPath);
  assert.deepEqual(receipt.firstFailure, raw.firstFailure);
  assert.equal(receipt.items.length, 2);
  assert.equal(receipt.items[0].reason, "ok");
  assert.ok(!("text" in receipt.items[0]));
  assert.doesNotMatch(JSON.stringify(receipt), new RegExp(SECRET));
  assert.deepEqual(batchReceipt(raw), receipt);
  assert.deepEqual(receiptFor("batch", receipt), receipt);
});

test("every batch reason is a fixed label the item receipt keeps", () => {
  assert.equal(BATCH_REASONS.length, new Set(BATCH_REASONS).size);
  for (const reason of BATCH_REASONS) {
    assert.equal(batchItemReceipt({ status: "failed", reason }).reason, reason);
  }
  assert.equal(batchItemReceipt({ status: "failed", reason: "not_a_reason" }).reason, undefined);
});
