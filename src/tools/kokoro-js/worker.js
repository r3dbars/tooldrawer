import { parseModel } from "./model.js";
import { synthesize } from "./graph.js";
import { phonemes, groups } from "./english.js";
import { packVoice } from "../voice-pcm.js";
import lock from "../model-files.json" with { type: "json" };

const files = lock["Kokoro-82M-v1.0-ONNX"].files;
const utf8 = new TextDecoder();
const assetSpecs = new Map();
const LEXICON_HOSTS = ["cdn.jsdelivr.net", "fastly.jsdelivr.net"];
const LEXICON_PATH = "/npm/cmu-pronouncing-dictionary@3.0.0/index.js";
const LEXICON_PREFIX = "export const dictionary = ";
const LEXICON_OPTIONS = {
  integrity: "sha256-74srl20uWAG3VB68x3FPU40f+g67KGRSWVNuJma9KUg=",
  credentials: "omit",
};
const DOWNLOAD_ERROR_RE = /download|fetch/i;

let graph, vocab, dictionary;
const voices = new Map();
const progress = (event) => self.postMessage({ progress: event });

function assetSpec(name) {
  let spec = assetSpecs.get(name);
  if (spec) return spec;
  const file = files[name];
  const hex = file.sha256;
  let bin = "";
  for (let i = 0; i < hex.length; i += 2) {
    bin += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16));
  }
  spec = {
    url: "https://models.tooldrawer.app/v1/" + hex + ".bin",
    options: {
      integrity: "sha256-" + btoa(bin),
      credentials: "omit",
    },
    bytes: file.bytes,
  };
  assetSpecs.set(name, spec);
  return spec;
}

// Native fetch integrity also works in opaque workers with no SubtleCrypto.
// No script, voiceover text or audio is sent to the model or dictionary host.
async function asset(name) {
  const spec = assetSpec(name);
  const response = await fetch(spec.url, spec.options);
  if (!response.ok) throw Error("Model download failed");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== spec.bytes) throw Error("Model download incomplete");
  return bytes;
}

// CMUdict data via cmu-pronouncing-dictionary (ISC). Read only the JSON object.
async function lexicon() {
  for (const host of LEXICON_HOSTS) {
    try {
      const res = await fetch("https://" + host + LEXICON_PATH, LEXICON_OPTIONS);
      if (res.ok) {
        const body = await res.text();
        const pos = body.indexOf(LEXICON_PREFIX);
        if (pos !== -1) return JSON.parse(body.slice(pos + LEXICON_PREFIX.length));
      }
    } catch {}
  }
  throw Error("Dictionary download failed");
}

async function run(input) {
  let voiceTask;
  if (!graph) {
    if (!input.prepare && input.voice && !voices.has(input.voice)) {
      voiceTask = asset("voices/" + input.voice + ".bin");
      voiceTask.catch(() => {});
    }
    const [model, tokens, dict] = await Promise.all([
      asset("onnx/model_quantized.onnx"),
      asset("tokenizer.json"),
      lexicon(),
    ]);
    vocab = JSON.parse(utf8.decode(tokens)).model.vocab;
    dictionary = dict;
    graph = parseModel(model);
    progress({ phase: "ready" });
  }
  if (input.prepare) return {};
  const { text, voice } = input;
  if (!voices.has(voice)) {
    const voiceBytes = await (voiceTask || asset("voices/" + voice + ".bin"));
    voices.set(voice, new Float32Array(voiceBytes.buffer));
  }
  const styles = voices.get(voice);
  const parts = groups(phonemes(text, dictionary, voice[0] === "b"), vocab);
  const partCount = parts.length;
  const nodeCount = graph.nodes.length;
  let samples;
  if (partCount === 1) {
    const ids = parts[0];
    const styleOffset = (ids.length - 2) * 256;
    samples = synthesize(graph, ids, styles.subarray(styleOffset, styleOffset + 256), (i) => {
      if (i % 100 === 0) progress({ phase: "synthesis", fraction: i / nodeCount });
    });
  } else {
    const audio = new Array(partCount);
    let total = 0;
    for (let index = 0; index < partCount; index++) {
      const ids = parts[index];
      const styleOffset = (ids.length - 2) * 256;
      const pcm = synthesize(graph, ids, styles.subarray(styleOffset, styleOffset + 256), (i) => {
        if (i % 100 === 0) progress({ phase: "synthesis", fraction: (index + i / nodeCount) / partCount });
      });
      audio[index] = pcm;
      total += pcm.length;
    }
    samples = new Float32Array(total);
    let offset = 0;
    for (let index = 0; index < partCount; index++) {
      const pcm = audio[index];
      samples.set(pcm, offset);
      offset += pcm.length;
    }
  }
  return packVoice(samples, 24000);
}

self.onmessage = async ({ data }) => {
  try {
    const result = await run(data.input);
    self.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
  } catch (error) {
    self.postMessage({
      error: DOWNLOAD_ERROR_RE.test(error.message) ? "Download failed" : "Speech failed",
    });
  }
};
self.postMessage({ started: true });
