import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseModel } from "../src/tools/kokoro-js/model.js";
import { phonemes, groups } from "../src/tools/kokoro-js/english.js";

const enc = new TextEncoder();

function varint(n) {
  const out = [];
  if (n < 0) {
    let v = BigInt.asUintN(64, BigInt(n));
    while (v >= 0x80n) {
      out.push(Number((v & 0x7fn) | 0x80n));
      v >>= 7n;
    }
    out.push(Number(v));
    return Uint8Array.from(out);
  }
  let v = n >>> 0;
  while (v >= 0x80) {
    out.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  out.push(v);
  return Uint8Array.from(out);
}

function concat(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

const tagVarint = (field, val) => concat([varint((field << 3) | 0), varint(val)]);
const tagBytes = (field, bytes) => concat([varint((field << 3) | 2), varint(bytes.length), bytes]);
const tagStr = (field, str) => tagBytes(field, enc.encode(str));
function tagFloat(field, val) {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setFloat32(0, val, true);
  return concat([varint((field << 3) | 5), b]);
}

test("parseModel handles all ONNX tensor kinds, alignments, attributes, UTF-8 names, and non-zero byteOffset", () => {
  const f32 = new Float32Array([1.25, -0.5, 0, 42.75]);
  const i32 = new Int32Array([-100, 0, 123456, 2147483647]);
  const i64 = new BigInt64Array([
    0n,
    -1n,
    -2147483648n,
    2147483647n,
    4294967296n,
    -4294967296n,
    9007199254740991n,
    -9007199254740991n,
    9223372036854775807n,
    -9223372036854775808n,
  ]);
  const u8 = Uint8Array.of(0, 127, 255);
  const i8 = Int8Array.of(-128, -1, 127);

  const longName = "w_" + "a".repeat(140);
  const utf8Name = "weight_αβγ_π";

  // Build 4 f32 and 4 i32 initializers where each wrapped entry has length 1 mod 4
  // so consecutive raw_data offsets visit all 4 residues (0, 1, 2, 3 mod 4) for any base byteOffset!
  const inits = [];
  const f32Names = [];
  const i32Names = [];
  function makeStep1Tensor(baseName, kind, rawBytes) {
    for (let pad = 0; pad < 4; pad++) {
      const name = baseName + "p".repeat(pad);
      const wrapped = tagBytes(
        5,
        concat([tagVarint(1, 4), tagVarint(2, kind), tagStr(8, name), tagBytes(9, rawBytes)]),
      );
      if (wrapped.length % 4 === 1) return { name, wrapped };
    }
    throw Error("unreachable");
  }
  for (let idx = 0; idx < 4; idx++) {
    const f = makeStep1Tensor(`f32_${idx}`, 1, new Uint8Array(f32.buffer));
    f32Names.push(f.name);
    inits.push(f.wrapped);
  }
  for (let idx = 0; idx < 4; idx++) {
    const t = makeStep1Tensor(`i32_${idx}`, 6, new Uint8Array(i32.buffer));
    i32Names.push(t.name);
    inits.push(t.wrapped);
  }
  inits.push(
    tagBytes(5, concat([tagVarint(1, 10), tagVarint(2, 7), tagStr(8, "i64_raw"), tagBytes(9, new Uint8Array(i64.buffer))])),
    tagBytes(5, concat([tagVarint(1, 3), tagVarint(2, 2), tagStr(8, utf8Name), tagBytes(9, u8)])),
    tagBytes(5, concat([tagVarint(1, 3), tagVarint(2, 3), tagStr(8, longName), tagBytes(9, new Uint8Array(i8.buffer))])),
    // Non-raw packed float_data, unpacked float_data, packed int32_data, unpacked int64_data, empty raw
    tagBytes(5, concat([tagVarint(1, 4), tagVarint(2, 1), tagStr(8, "packed_f4"), tagBytes(4, new Uint8Array(f32.buffer))])),
    tagBytes(5, concat([tagVarint(1, 2), tagVarint(2, 1), tagStr(8, "unpacked_f4"), tagFloat(4, 3.5), tagFloat(4, -2.25)])),
    tagBytes(
      5,
      concat([tagVarint(1, 3), tagVarint(2, 6), tagStr(8, "packed_i5"), tagBytes(5, concat([varint(-2), varint(0), varint(300)]))]),
    ),
    tagBytes(5, concat([tagVarint(1, 2), tagVarint(2, 7), tagStr(8, "unpacked_i7"), tagVarint(7, -1), tagVarint(7, 500)])),
    tagBytes(5, concat([tagVarint(1, 0), tagVarint(2, 1), tagStr(8, "empty_raw"), tagBytes(9, new Uint8Array(0))])),
  );

  // Tensor attribute for ConstantOfShape
  const attrTensor = concat([tagVarint(1, 1), tagVarint(2, 1), tagBytes(9, new Uint8Array(new Float32Array([7.5]).buffer))]);
  const nodes = [
    tagBytes(
      1,
      concat([
        tagStr(1, f32Names[0]),
        tagStr(1, ""),
        tagStr(2, "mid"),
        tagStr(4, "Conv"),
        tagBytes(5, concat([tagStr(1, "alpha"), tagFloat(2, 0.0)])),
        tagBytes(5, concat([tagStr(1, "axis"), tagVarint(3, -1)])),
        tagBytes(5, concat([tagStr(1, "zero"), tagVarint(3, 0)])),
        tagBytes(5, concat([tagStr(1, "pads"), tagVarint(8, 1), tagVarint(8, 2)])),
        tagBytes(5, concat([tagStr(1, "mode"), tagStr(4, "")])),
        tagBytes(5, concat([tagStr(1, "label"), tagStr(4, "linéar")])),
        tagBytes(5, concat([tagStr(1, "value"), tagBytes(5, attrTensor)])),
      ]),
    ),
    tagBytes(1, concat([tagStr(1, "mid"), tagStr(1, f32Names[0]), tagStr(2, "out"), tagStr(4, "Add")])),
  ];

  const graphBody = concat([
    tagStr(2, "test_graph"),
    ...nodes,
    ...inits,
    tagBytes(13, concat([tagStr(1, "unused_value_info"), tagBytes(2, new Uint8Array(16))])),
  ]);
  const model = concat([tagVarint(1, 8), tagStr(2, "producer"), tagBytes(7, graphBody)]);

  // Test both byteOffset = 0 and byteOffset = 3
  for (const offset of [0, 3]) {
    const storage = new Uint8Array(model.length + offset);
    storage.set(model, offset);
    const slice = storage.subarray(offset);
    const parsed = parseModel(slice);

    let f32ZeroCopyCount = 0;
    let i32ZeroCopyCount = 0;
    for (let idx = 0; idx < 4; idx++) {
      const tf = parsed.initial.get(f32Names[idx]);
      assert.ok(tf.d instanceof Float32Array);
      assert.deepEqual([...tf.d], [...f32]);
      if (tf.d.buffer === slice.buffer) f32ZeroCopyCount++;

      const ti = parsed.initial.get(i32Names[idx]);
      assert.ok(ti.d instanceof Int32Array);
      assert.deepEqual([...ti.d], [...i32]);
      if (ti.d.buffer === slice.buffer) i32ZeroCopyCount++;
    }
    assert.equal(f32ZeroCopyCount, 1, "exactly 1 of 4 mod-4 raw f32 tensors should be zero-copy");
    assert.equal(i32ZeroCopyCount, 1, "exactly 1 of 4 mod-4 raw i32 tensors should be zero-copy");

    const expectedI64 = Float32Array.from(i64, Number);
    const actualI64 = parsed.initial.get("i64_raw");
    assert.ok(actualI64.d instanceof Float32Array);
    assert.deepEqual([...actualI64.d], [...expectedI64]);

    assert.deepEqual([...parsed.initial.get(utf8Name).d], [...u8]);
    assert.ok(parsed.initial.get(utf8Name).d instanceof Uint8Array);
    assert.deepEqual([...parsed.initial.get(longName).d], [...i8]);
    assert.ok(parsed.initial.get(longName).d instanceof Int8Array);

    assert.deepEqual([...parsed.initial.get("packed_f4").d], [...f32]);
    assert.deepEqual([...parsed.initial.get("unpacked_f4").d], [3.5, -2.25]);
    assert.deepEqual([...parsed.initial.get("packed_i5").d], [-2, 0, 300]);
    assert.deepEqual([...parsed.initial.get("unpacked_i7").d], [-1, 500]);
    assert.equal(parsed.initial.get("empty_raw").d.length, 0);

    assert.equal(parsed.nodes.length, 2);
    assert.equal(parsed.nodes[0].op, "Conv");
    assert.deepEqual(parsed.nodes[0].attrs, {
      alpha: 0,
      axis: -1,
      zero: 0,
      pads: [1, 2],
      mode: "",
      label: "linéar",
      value: 7.5,
    });
    assert.deepEqual(parsed.nodes[0].inputs, [f32Names[0], ""]);
    assert.deepEqual(parsed.nodes[0].outputs, ["mid"]);
    assert.equal(parsed.last.get(f32Names[0]), 1);
    assert.equal(parsed.last.get("mid"), 1);
    assert.equal(parsed.last.get(""), 0);
  }
});

test("parseModel rejects unexpected wire types and unknown tensor kinds", () => {
  // Wire type 1 (64-bit fixed) at ModelProto root
  const badWire = Uint8Array.of((1 << 3) | 1, 0, 0, 0, 0, 0, 0, 0, 0);
  assert.throws(() => parseModel(badWire), /Unexpected Kokoro graph field/);

  // Unknown tensor data_type = 99 with raw_data
  const badTensor = tagBytes(5, concat([tagVarint(1, 1), tagVarint(2, 99), tagStr(8, "bad"), tagBytes(9, Uint8Array.of(1))]));
  const model = tagBytes(7, badTensor);
  assert.throws(() => parseModel(model), /Unknown weight type/);
});

test("english phonemes and groups preserve exact behavior across accents, Unicode, numbers, and boundaries", () => {
  const dict = {
    over: "OW1 V ER0",
    world: "W ER1 L D",
    go: "G OW1",
    about: "AH0 B AW1 T",
    cafe: "K AH0 F EY1",
    naive: "N AY0 IY1 V",
    "don't": "D OW1 N T",
    zero: "Z IH1 R OW0",
    one: "W AH1 N",
    two: "T UW1",
    three: "TH R IY1",
    four: "F AO1 R",
    five: "F AY1 V",
    six: "S IH1 K S",
    seven: "S EH1 V AH0 N",
    eight: "EY1 T",
    nine: "N AY1 N",
    ten: "T EH1 N",
    fourteen: "F AO1 R T IY1 N",
    fifteen: "F IH1 F T IY1 N",
    thirty: "TH ER1 T IY0",
    hundred: "HH AH1 N D R AH0 D",
    thousand: "TH AW1 Z AH0 N D",
    million: "M IH1 L Y AH0 N",
    point: "P OY1 N T",
    percent: "P ER0 S EH1 N T",
  };

  // Same dict object must keep US and UK caches isolated
  assert.equal(phonemes("Go over the world.", dict, false), "ɡˈO ˈOvɚ ðə wˈɜːɹld.");
  assert.equal(phonemes("Go over the world.", dict, true), "ɡˈəʊ ˈəʊvə ðə wˈɜːld.");
  assert.equal(phonemes("Go over the world.", dict, false), "ɡˈO ˈOvɚ ðə wˈɜːɹld.");

  // Acronyms, brand words, contractions, Unicode NFKD, superscripts, fullwidth, punctuation
  assert.equal(phonemes("Kokoro & ToolDrawer: 3.14%, don’t!", dict), "kˈOkəɹO ænd tˈuːl dɹˌɔɹ: θɹˈi pˈɔɪnt wˈʌn fˈɔɹ pɚsˈɛnt, dˈOnt!");
  assert.equal(phonemes("café naïve e\u0301 3² 3．14 10％", dict), "kəfˈA nIˈiv i θˈɜːɹti tˈuː θɹˈi pˈɔɪnt wˈʌn fˈɔɹ tˈɛn pɚsˈɛnt");
  assert.equal(phonemes("007 1000000 1234567890", dict), "zˈɪɹO zˈɪɹO sˈɛvən wˈʌn mˈɪljən wˈʌn tˈuː θɹˈi fˈɔɹ fˈIv sˈɪks sˈɛvən ˈAt nˈIn zˈɪɹO");
  assert.equal(phonemes("AI MCP GPT TTS CPU GPU URL API USB UI", dict), "A I ɛm si pi ʤi pi ti ti ti ɛs si pi ju ʤi pi ju ju ɑɹ ɛl A pi I ju ɛs bi ju I");
  assert.equal(phonemes("constructor oov's", {}), "si O ɛn ɛs ti ɑɹ ju si ti O ɑɹ O O vi ɛs");
  assert.equal(phonemes("...hello...world...", dict), "... Aʧ i ɛl ɛl O... wˈɜːɹld...");
  assert.equal(phonemes("   ", dict), "");

  // Distinct dicts must not share cache entries
  const dictA = { cat: "K AE1 T" };
  const dictB = { cat: "K AA1 T" };
  assert.equal(phonemes("cat", dictA), "kˈæt");
  assert.equal(phonemes("cat", dictB), "kˈɑt");

  // Groups edge cases: exact 200 boundary, double spaces, leading/trailing spaces, surrogate pairs, error cases
  const vocab = { a: 1, b: 2, " ": 3, "😀": 4 };
  assert.deepEqual(groups("a  b", vocab), [[0, 1, 3, 3, 2, 0]]);
  assert.deepEqual(groups(" a b ", vocab), [[0, 1, 3, 2, 3, 0]]);
  assert.deepEqual(groups("a 😀 b", vocab), [[0, 1, 3, 4, 3, 2, 0]]);
  assert.deepEqual(groups("a".repeat(200), vocab), [[0, ...Array(200).fill(1), 0]]);
  assert.deepEqual(groups("a".repeat(200) + " b", vocab), [[0, ...Array(200).fill(1), 0], [0, 2, 0]]);
  assert.deepEqual(groups("a".repeat(198) + " ab", vocab), [[0, ...Array(198).fill(1), 0], [0, 1, 2, 0]]);
  assert.deepEqual(groups("a".repeat(197) + " ab", vocab), [[0, ...Array(197).fill(1), 3, 1, 2, 0]]);
  assert.deepEqual(groups("a", {}), []);
  assert.throws(() => groups("...", vocab), /Missing English words/);
  assert.throws(() => groups("a".repeat(201), vocab), /Word too long/);
});

test("worker fetches requested voice in parallel on cold start while preserving integrity, progress, and failure semantics", async () => {
  const root = path.resolve(import.meta.dirname, "..");
  const lock = JSON.parse(fs.readFileSync(path.join(root, "src/tools/model-files.json"), "utf8"));
  const files = lock["Kokoro-82M-v1.0-ONNX"].files;

  function expectedSri(hex) {
    return "sha256-" + btoa(String.fromCharCode(...hex.match(/../g).map((c) => parseInt(c, 16))));
  }

  // Build valid minimal 1-node Add ONNX model padded to exact model_quantized.onnx byte count
  const bias = new Float32Array(256).fill(0.25);
  const graphField = tagBytes(
    7,
    concat([
      tagBytes(1, concat([tagStr(1, "style"), tagStr(1, "bias"), tagStr(2, "waveform"), tagStr(4, "Add")])),
      tagBytes(
        5,
        concat([
          tagVarint(1, 1),
          tagVarint(1, 256),
          tagVarint(2, 1),
          tagStr(8, "bias"),
          tagBytes(9, new Uint8Array(bias.buffer)),
        ]),
      ),
    ]),
  );
  const modelTarget = files["onnx/model_quantized.onnx"].bytes;
  const padTag = varint((6 << 3) | 2);
  let padLen = modelTarget - graphField.length - padTag.length - 4;
  let padLenVar = varint(padLen);
  while (graphField.length + padTag.length + padLenVar.length + padLen !== modelTarget) {
    padLen = modelTarget - graphField.length - padTag.length - padLenVar.length;
    padLenVar = varint(padLen);
  }
  const modelBytes = new Uint8Array(modelTarget);
  modelBytes.set(graphField, 0);
  modelBytes.set(padTag, graphField.length);
  modelBytes.set(padLenVar, graphField.length + padTag.length);

  const vocabObj = { " ": 1, ".": 2, ð: 3, ə: 4, ɹ: 5, ˈ: 6, ɛ: 7, d: 8, k: 9, I: 10, t: 11 };
  let tokJson = JSON.stringify({ model: { vocab: vocabObj } });
  tokJson += " ".repeat(files["tokenizer.json"].bytes - enc.encode(tokJson).length);
  const tokBytes = enc.encode(tokJson);

  const voiceBytes = new Uint8Array(files["voices/af_heart.bin"].bytes);
  new Float32Array(voiceBytes.buffer).fill(0.15);

  const modelUrl = "https://models.tooldrawer.app/v1/" + files["onnx/model_quantized.onnx"].sha256 + ".bin.gz";
  const tokUrl = "https://models.tooldrawer.app/v1/" + files["tokenizer.json"].sha256 + ".bin";
  const voiceUrl = "https://models.tooldrawer.app/v1/" + files["voices/af_heart.bin"].sha256 + ".bin.gz";
  const dictJs = 'export const dictionary = {"red":"R EH1 D","kite":"K AY1 T"}'.padEnd(4699401);

  const origSelf = globalThis.self;
  const origFetch = globalThis.fetch;

  try {
    // Scenario 1: Cold-start synthesis starts voice fetch BEFORE model download resolves
    const events = [];
    const seenOptions = new Map();
    let resolveModel;
    let voiceStartedBeforeModelResolved = false;
    let modelResolved = false;

    globalThis.self = {
      postMessage(msg) {
        events.push(msg);
      },
      onmessage: null,
    };
    globalThis.fetch = async (url, options) => {
      seenOptions.set(url, options);
      if (url === modelUrl) {
        await new Promise((r) => {
          resolveModel = () => {
            modelResolved = true;
            r();
          };
          setTimeout(resolveModel, 25);
        });
        return { ok: true, arrayBuffer: async () => modelBytes.buffer.slice(0) };
      }
      if (url === tokUrl) return { ok: true, arrayBuffer: async () => tokBytes.buffer.slice(0) };
      if (url === voiceUrl) {
        if (!modelResolved) voiceStartedBeforeModelResolved = true;
        return { ok: true, arrayBuffer: async () => voiceBytes.buffer.slice(0) };
      }
      if (url.startsWith("https://cdn.jsdelivr.net/")) return { ok: false, status: 503 };
      if (url.startsWith("https://fastly.jsdelivr.net/")) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(dictJs).buffer };
      throw Error("Unexpected URL: " + url);
    };

    await import(`../src/tools/kokoro-js/worker.js?case=parallel_${Date.now()}`);
    assert.deepEqual(events[0], { started: true });

    await globalThis.self.onmessage({ data: { input: { text: "The red kite.", voice: "af_heart" } } });
    assert.equal(voiceStartedBeforeModelResolved, true, "voice fetch should start in parallel with model fetch");
    assert.deepEqual(seenOptions.get(modelUrl), {
      cache: "force-cache",
      integrity: expectedSri(files["onnx/model_quantized.onnx"].sha256),
      credentials: "omit",
    });
    assert.deepEqual(seenOptions.get(tokUrl), {
      integrity: expectedSri(files["tokenizer.json"].sha256),
      credentials: "omit",
    });
    assert.deepEqual(seenOptions.get(voiceUrl), {
      cache: "force-cache",
      integrity: expectedSri(files["voices/af_heart.bin"].sha256),
      credentials: "omit",
    });
    assert.deepEqual(events[1], { progress: { phase: "buffered-download", compressed: true } });
    const ready = events[2].progress;
    assert.equal(ready.phase, "ready");
    assert.equal(ready.mb, modelTarget / 1e6);
    assert.ok(ready.download_ms >= 0 && ready.init_ms >= 0 && ready.load_ms >= ready.download_ms);
    const singleResult = events.at(-1).result;
    assert.equal(singleResult.sampling_rate, 24000);
    assert.equal(singleResult.audio.length, 512);
    assert.equal(singleResult.peaks.length, 3);

    // Multi-part synthesis on the same warm worker (2 parts -> 512 samples -> 1024 bytes)
    events.length = 0;
    const longText = Array(80).fill("red kite").join(" ");
    await globalThis.self.onmessage({ data: { input: { text: longText, voice: "af_heart" } } });
    const multiResult = events.at(-1).result;
    assert.equal(multiResult.sampling_rate, 24000);
    assert.ok(multiResult.audio.length > 512, "multi-part synthesis should concatenate PCM chunks");

    // Scenario 2: Cold-start voice failure still emits ready and preserves graph for retry
    const failEvents = [];
    const voiceAttempts = [];
    globalThis.self = {
      postMessage(msg) {
        failEvents.push(msg);
      },
      onmessage: null,
    };
    let modelFetchCount = 0;
    globalThis.fetch = async (url) => {
      if (url === modelUrl) {
        modelFetchCount++;
        return { ok: true, arrayBuffer: async () => modelBytes.buffer.slice(0) };
      }
      if (url === tokUrl) return { ok: true, arrayBuffer: async () => tokBytes.buffer.slice(0) };
      if (url === voiceUrl || url === voiceUrl.slice(0, -3) || url.endsWith("/voices/af_heart.bin")) {
        voiceAttempts.push(url);
        if (voiceAttempts.length <= 3) return { ok: false, status: 500 };
        return { ok: true, arrayBuffer: async () => voiceBytes.buffer.slice(0) };
      }
      if (url.includes("cmu-pronouncing-dictionary")) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(dictJs).buffer };
      throw Error("Unexpected URL: " + url);
    };

    await import(`../src/tools/kokoro-js/worker.js?case=voicefail_${Date.now()}`);
    await globalThis.self.onmessage({ data: { input: { text: "The red kite.", voice: "af_heart" } } });
    assert.deepEqual(failEvents.map(e=>e.progress?.phase ?? e),
      [{ started: true }, "buffered-download", "ready", { error: "Download failed" }]);

    // Retry reuses already-loaded graph without re-fetching model
    failEvents.length = 0;
    await globalThis.self.onmessage({ data: { input: { text: "The red kite.", voice: "af_heart" } } });
    assert.equal(voiceAttempts.length, 4);
    assert.deepEqual(voiceAttempts.slice(0, 2), [voiceUrl, voiceUrl.slice(0, -3)]);
    assert.ok(voiceAttempts[2].startsWith("https://huggingface.co/") && voiceAttempts[2].endsWith("/voices/af_heart.bin"));
    assert.equal(voiceAttempts[3], voiceUrl);
    assert.equal(modelFetchCount, 1);
    assert.equal(failEvents.at(-1).result.audio.length, 512);

    // Scenario 3: prepare: true never fetches a voice file
    const prepUrls = [];
    globalThis.self = { postMessage() {}, onmessage: null };
    globalThis.fetch = async (url) => {
      prepUrls.push(url);
      if (url === modelUrl) return { ok: true, arrayBuffer: async () => modelBytes.buffer.slice(0) };
      if (url === tokUrl) return { ok: true, arrayBuffer: async () => tokBytes.buffer.slice(0) };
      if (url.includes("cmu-pronouncing-dictionary")) return { ok: true, arrayBuffer: async () => new TextEncoder().encode(dictJs).buffer };
      throw Error("Unexpected URL: " + url);
    };
    await import(`../src/tools/kokoro-js/worker.js?case=prepare_${Date.now()}`);
    await globalThis.self.onmessage({ data: { input: { prepare: true, voice: "af_heart" } } });
    assert.equal(prepUrls.includes(voiceUrl), false);
  } finally {
    globalThis.self = origSelf;
    globalThis.fetch = origFetch;
  }
});
