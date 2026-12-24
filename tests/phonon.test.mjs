import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { deflateRawSync } from "node:zlib";
import { compactChat } from "../scripts/compact-chat.mjs";
import { PHONON_VOICES, PHONON_VOICES_REV } from "../src/tools/phonon-voices.js";
import { phononRuntime } from "../src/tools/phonon.js";
import { decodeKokoroCompact } from "../src/tools/kokoro-compact.js";
import { VOICE_IDS, MODEL_IDS } from "../src/telemetry/vocab.js";
import { LABELS } from "../src/tools/kokoro-js/forward.js";

const hex = data => createHash("sha256").update(data).digest("hex");

test("PHONON_VOICES pins all 42 Apache-2.0 English voices, telemetry labels and audition MP3s", () => {
  assert.equal(PHONON_VOICES.length, 42);
  assert.match(PHONON_VOICES_REV, /^[a-f0-9]{40}$/);
  assert.ok(MODEL_IDS.includes("phonon"));
  assert.ok(LABELS.phonon?.model_rev?.startsWith("phonon-31m-en-"));
  assert.equal(LABELS.phonon?.runtime, "phonon-0-10-0");

  for (const key of ["id", "name", "sample", "voiceId", "file", "seed"]) {
    assert.equal(new Set(PHONON_VOICES.map(v => v[key])).size, PHONON_VOICES.length, key + " repeats");
  }
  for (const v of PHONON_VOICES) {
    assert.match(v.id, /^phonon_[a-z0-9_]+$/);
    assert.ok(VOICE_IDS.includes(v.id), v.id + " missing from VOICE_IDS");
    assert.match(v.sha256, /^[a-f0-9]{64}$/, v.id + " invalid sha256");
    assert.ok(["us", "uk", "char"].includes(v.group), v.id + " invalid group");
    assert.ok(["US", "UK", "Char"].includes(v.reg), v.id + " invalid reg");
    assert.equal(v.engine, "phonon");
    assert.ok(existsSync(new URL(`../public/examples/voices/names/${v.sample}-name.mp3`, import.meta.url)),
      `missing audition MP3 for ${v.name} (${v.sample})`);
  }
});

test("phononRuntime stays self-contained for worker serialization and pins exact assets", () => {
  assert.doesNotThrow(() => new vm.Script(`(${phononRuntime.toString()})`));
  // The chat build moves repeated text into constants that a worker cannot reach.
  assert.equal(compactChat(phononRuntime.toString()), phononRuntime.toString(),
    "the chat build would break this worker: write the cache name tooldrawer-compact-v1 inside phononRuntime");
  const { phononAssets } = phononRuntime(false);
  const assets = phononAssets();
  assert.match(assets.weights.url, /gradium\/phonon-31m-en\/resolve\/92741c5b07d085ff840e26fea8ce43110b87852f\/model\.q8\.gguf$/);
  assert.equal(assets.weights.bytes, 64512352);
  assert.match(assets.weights.sha256, /^[a-f0-9]{64}$/);
  assert.equal(assets.weights.compact.bytes, 29061086);
  assert.match(assets.weights.compact.sha256, /^[a-f0-9]{64}$/);
  assert.match(assets.weights.compact.decoded, /^[a-f0-9]{64}$/);
  assert.notEqual(assets.weights.compact.decoded, assets.weights.sha256);
  assert.match(assets.voicesRoot, /gradium\/phonon-voices\/resolve\/48cc4f312168a83651a71485b58640f09ad4bc36\/$/);
});

test("decodeKokoroCompact decodes kind 5 (BF16) and kind 6 (GGUF Q8_0) records", async () => {
  const decode = new Function("return " + decodeKokoroCompact.toString())();
  // Build a minimal TDK1 payload with one kind 5 (4 BF16 values) and one kind 6 (1 Q8_0 block = 34 bytes).
  // Use single-symbol alphabet (freq = [8192], base = 2) so all decoded symbols equal 2.
  const skel = Buffer.from("HEAD");
  const side = Buffer.alloc(48);
  // kind 5 side: steps u8 minifloat (1 row, k=120 -> f16[120<<7] = 1.0), freq u16 [8192], blocks u32 [8]
  side[0] = 120; // k<<7 = 15360 = 0x3c00 = 1.0 in fp16!
  side.writeUInt16LE(8192, 4);
  side.writeUInt32LE(8, 8);
  // kind 6 side: scales [0x00, 0x3c] (1.0 fp16), freq u16 [8192], blocks u32 [8]
  side[12] = 0x00;
  side[13] = 0x3c;
  side.writeUInt16LE(8192, 16);
  side.writeUInt32LE(8, 20);

  const rec5 = [5, 4, 4, 4, 1, 2, 1, 0, 4, 8, 1, 0];
  const rec6 = [6, 4, 1, 3, -5, 1, 12, 16, 20, 1, 8];
  const header = { skel: skel.length, side: side.length, onnx: 4 + 8 + 34, t: [rec5, rec6] };
  const jbytes = Buffer.from(JSON.stringify(header));
  const jlen = Buffer.alloc(4);
  jlen.writeUInt32LE(jbytes.length);
  const meta = deflateRawSync(Buffer.concat([jlen, jbytes, skel, side]));
  const words = new Uint16Array(16);
  // Initial rANS states = LOW (0x00008000) for all 4 lanes in both blocks
  for (let i = 0; i < 8; i++) { words[i * 2] = 0; words[i * 2 + 1] = 32768; }
  const wire = Buffer.concat([Buffer.from("TDK1"), Buffer.alloc(4), meta, Buffer.from(words.buffer)]);
  wire.writeUInt32LE(meta.length, 4);

  const out = await decode(new Uint8Array(wire));
  assert.equal(out.length, 4 + 8 + 34);
  assert.equal(Buffer.from(out.subarray(0, 4)).toString(), "HEAD");
  // kind 5: 4 values of 2.0 in BF16 (0x4000 little-endian -> [0x00, 0x40])
  for (let i = 0; i < 4; i++) {
    assert.equal(out[4 + i * 2], 0x00);
    assert.equal(out[4 + i * 2 + 1], 0x40);
  }
  // kind 6: 2-byte scale [0x00, 0x3c] followed by 32 bytes of (-5 * 3) & 255 = 241
  assert.equal(out[12], 0x00);
  assert.equal(out[13], 0x3c);
  for (let i = 0; i < 32; i++) assert.equal(out[14 + i], (-15) & 255);
});

test("serialized phononRuntime decodes compact weights and falls back to original on mirror 404", async () => {
  const { phononAssets } = phononRuntime(false);
  const assets = phononAssets();
  const tokBytes = new Uint8Array([1, 2, 3]);
  const cfgBytes = new Uint8Array([4, 5, 6]);
  const origBytes = new Uint8Array([7, 8, 9, 10]);
  const tdkBytes = new Uint8Array([11, 12]);
  const decBytes = new Uint8Array([13, 14, 15, 16]);
  const voiceBytes = new Uint8Array([17, 18, 19]);

  // Patch asset sizes/digests in a serialized copy for a fast unit test without 64 MB buffers.
  const patched = phononRuntime.toString()
    .replaceAll(String(assets.weights.bytes), String(origBytes.length))
    .replaceAll(assets.weights.sha256, hex(origBytes))
    .replaceAll(String(assets.weights.compact.bytes), String(tdkBytes.length))
    .replaceAll(assets.weights.compact.sha256, hex(tdkBytes))
    .replaceAll(assets.weights.compact.decoded, hex(decBytes))
    .replaceAll(String(assets.tokenizer.bytes), String(tokBytes.length))
    .replaceAll(assets.tokenizer.sha256, hex(tokBytes))
    .replaceAll(String(assets.config.bytes), String(cfgBytes.length))
    .replaceAll(assets.config.sha256, hex(cfgBytes))
    .replace(/\bimport\(/g, "__import(");

  const runCase = async ({ compactOk }) => {
    const store = new Map();
    const records = [];
    const seenWeights = [];
    const stubWasm = {
      default: async () => {},
      Model: {
        load: async (w) => {
          seenWeights.push(hex(w));
          let done = false;
          return {
            sample_rate: () => 24000,
            add_voice: () => 0,
            flush: async () => {},
            start_generation: () => { done = false; return 1; },
            next_chunk: () => done ? undefined : (done = true, 4),
            generation_step: async () => {
              if (done === "sent") return undefined;
              done = "sent";
              return new Float32Array([0.1, -0.1, 0.2]);
            },
            stop_generation: () => {},
          };
        },
      },
    };
    const compactUrl = "https://models.tooldrawer.app/v1/" + hex(tdkBytes) + ".bin";
    const stubFetch = async (url) => {
      if (url === compactUrl) {
        return compactOk ? new Response(tdkBytes) : new Response(null, { status: 404 });
      }
      if (url === assets.weights.url) return new Response(origBytes);
      if (url === assets.tokenizer.url) return new Response(tokBytes);
      if (url === assets.config.url) return new Response(cfgBytes);
      if (url === assets.voicesRoot + "voices/test.safetensors") return new Response(voiceBytes);
      return new Response(null, { status: 404 });
    };
    const stubCaches = {
      open: async () => ({
        match: async u => store.has(u) ? store.get(u).clone() : undefined,
        put: async (u, r) => { store.set(u, r.clone()); },
        delete: async u => { store.delete(u); },
      }),
    };
    const fn = new Function("fetch", "caches", "__import", `return (${patched});`)(
      stubFetch, stubCaches, async () => stubWasm,
    );
    const speak = await fn(true, r => records.push(r), async () => decBytes).phonon();
    const pcm = await speak("Hello world.", { id: "phonon_test", file: "voices/test.safetensors", sha256: hex(voiceBytes) });
    // The app does not supply a decoder pending mirror approval. Even a
    // verified compact cache from an earlier experiment must be ignored.
    const original = await fn(true).phonon();
    assert.equal(original.compact, "off");
    assert.equal(seenWeights[1], hex(origBytes));
    const cached = await fn(true).phonon();
    assert.equal(cached.compact, "off");
    assert.equal(seenWeights[2], hex(origBytes));
    return { speak, pcm, seenWeights, records };
  };

  const compactRun = await runCase({ compactOk: true });
  assert.equal(compactRun.speak.compact, "used");
  assert.equal(compactRun.seenWeights[0], hex(decBytes));
  assert.equal(compactRun.pcm.length, 3);

  const fallbackRun = await runCase({ compactOk: false });
  assert.equal(fallbackRun.speak.compact, "download");
  assert.equal(fallbackRun.seenWeights[0], hex(origBytes));
  assert.equal(fallbackRun.pcm.length, 3);
});

const stagedTdk = "dist/model-onboard/phonon-31m-en/84b14b2c257b9284cab71009aa540f67bae0f096460ca2fb5ddd8680291ed75d.bin";
test("staged Phonon 31M compact .tdk decodes bit-identically to its pinned SHA-256", { skip: !existsSync(stagedTdk) && `save the pinned compact Phonon model as ${stagedTdk} first` }, async () => {
  const { phononAssets } = phononRuntime(false);
  const { weights } = phononAssets();
  const tdk = new Uint8Array(readFileSync(stagedTdk));
  assert.equal(tdk.length, weights.compact.bytes);
  assert.equal(hex(tdk), weights.compact.sha256);
  const decode = new Function("return " + decodeKokoroCompact.toString())();
  const decoded = await decode(tdk);
  assert.equal(decoded.length, weights.bytes);
  assert.equal(hex(decoded), weights.compact.decoded);
});
