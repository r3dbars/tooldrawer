import { parseModel } from "./model.js";
import { synthesize } from "./graph.js";
import { phonemes, groups } from "./english.js";
import { packVoice } from "../voice-pcm.js";
import lock from "../model-files.json" with { type: "json" };

const files = lock["Kokoro-82M-v1.0-ONNX"].files;
let graph, vocab, dictionary;
const voices = new Map();
const progress = (event) => self.postMessage({ progress: event });

// Native fetch integrity also works in opaque workers with no SubtleCrypto.
// No script, voiceover text or audio is sent to the model or dictionary host.
async function asset(name) {
  const file = files[name];
  const hash = btoa(String.fromCharCode(...file.sha256.match(/../g).map((c) => parseInt(c, 16))));
  const response = await fetch("https://models.tooldrawer.app/v1/" + file.sha256 + ".bin", {
    integrity: "sha256-" + hash,
    credentials: "omit",
  });
  if (!response.ok) throw Error("Model download failed");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== file.bytes) throw Error("Model download incomplete");
  return bytes;
}
// CMUdict data via cmu-pronouncing-dictionary (ISC). Read only the JSON object.
async function lexicon() {
  const path = "/npm/cmu-pronouncing-dictionary@3.0.0/index.js";
  const options = { integrity: "sha256-74srl20uWAG3VB68x3FPU40f+g67KGRSWVNuJma9KUg=", credentials: "omit" };
  for (const host of ["cdn.jsdelivr.net", "fastly.jsdelivr.net"]) {
    try {
      const res = await fetch("https://" + host + path, options);
      if (res.ok) return JSON.parse((await res.text()).split("export const dictionary = ")[1]);
    } catch {}
  }
  throw Error("Dictionary download failed");
}
async function run(input) {
  if (!graph) {
    const [model, tokens, dict] = await Promise.all([
      asset("onnx/model_quantized.onnx"),
      asset("tokenizer.json"),
      lexicon(),
    ]);
    vocab = JSON.parse(new TextDecoder().decode(tokens)).model.vocab;
    dictionary = dict;
    graph = parseModel(model);
    progress({ phase: "ready" });
  }
  if (input.prepare) return {};
  const { text, voice } = input;
  if (!voices.has(voice))
    voices.set(voice, new Float32Array((await asset("voices/" + voice + ".bin")).buffer));
  const styles = voices.get(voice);
  const parts = groups(phonemes(text, dictionary, voice[0] === "b"), vocab);
  const audio = parts.map((ids, index) => {
    const offset = (ids.length - 2) * 256;
    return synthesize(graph, ids, styles.subarray(offset, offset + 256), (i) => {
      if (i % 100 === 0)
        progress({ phase: "synthesis", fraction: (index + i / graph.nodes.length) / parts.length });
    });
  });
  const samples = new Float32Array(audio.reduce((sum, a) => sum + a.length, 0));
  let offset = 0;
  for (const pcm of audio) {
    samples.set(pcm, offset);
    offset += pcm.length;
  }
  return packVoice(samples, 24000);
}
self.onmessage = async ({ data }) => {
  try {
    const result = await run(data.input);
    self.postMessage({ result }, result.audio ? [result.audio.buffer, result.peaks.buffer] : []);
  } catch (error) {
    self.postMessage({
      error: /download|fetch/i.test(error.message) ? "Download failed" : "Speech failed",
    });
  }
};
self.postMessage({ started: true });
