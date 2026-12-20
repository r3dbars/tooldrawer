// Moonshine Tiny speech recognition with the same settings as the WebAssembly
// path (Transformers.js automatic-speech-recognition): 16 kHz mono input,
// greedy decoding from token 1, stopping at token 2, special tokens skipped.
// The token budget is 6 per second of audio, rounded up, and never below 8.
// Transformers.js floors to whole seconds, which leaves a clip under one
// second a single token; longer clips get the same or a slightly higher cap.
import { tensor } from "../kokoro-js/kernels.js";
import { runGraph, prepareGraph } from "./graph.js";

const RATE = 16000;
const START = 1;
const END = 2;
// The three stride-2+ convolutions need this many samples for one frame.
const MIN_SAMPLES = 895;
const MIN_NEW_TOKENS = 8;

// The most tokens a clip may decode, counting the start token.
export function maxLength(samples) {
  return 1 + Math.max(MIN_NEW_TOKENS, Math.ceil(samples / RATE * 6));
}

// From tokenizer.json: ids to pieces, and the special ids decoding skips.
export function readTokenizer(json) {
  const pieces = [];
  for (const [piece, id] of Object.entries(json.model.vocab)) pieces[id] = piece;
  const special = new Set();
  for (const token of json.added_tokens) {
    pieces[token.id] = token.content;
    if (token.special) special.add(token.id);
  }
  return { pieces, special };
}

const utf8 = new TextDecoder();
// SentencePiece's word marker. Built at run time so the shipped script stays
// ASCII and decodes the same under any page charset.
const MARK = String.fromCharCode(0x2581);
// The tokenizer's decoder chain: Replace "▁" with " ", ByteFallback, Fuse,
// then Strip one leading space.
export function decodeTokens(ids, { pieces, special }) {
  let text = "";
  let bytes = [];
  const flush = () => {
    if (bytes.length) text += utf8.decode(Uint8Array.from(bytes));
    bytes = [];
  };
  for (const id of ids) {
    if (special.has(id)) continue;
    const piece = (pieces[id] ?? "").replaceAll(MARK, " ");
    const byte = piece.length === 6 && piece.startsWith("<0x") && piece.endsWith(">") ? parseInt(piece.slice(3, 5), 16) : NaN;
    if (!Number.isNaN(byte)) bytes.push(byte);
    else {
      flush();
      text += piece;
    }
  }
  flush();
  return text.startsWith(" ") ? text.slice(1) : text;
}

function argmax(data, offset, length) {
  let best = 0, high = data[offset];
  for (let j = 1; j < length; j++) {
    const v = data[offset + j];
    if (v > high) {
      high = v;
      best = j;
    }
  }
  return best;
}

export function prepareModels({ encoder, decoder }) {
  prepareGraph(encoder);
  prepareGraph(decoder);
}

// A generator so a workerless card can yield between nodes (see runGraph).
// `onStep` receives {phase: "encode"} once, then {tokens} after each token.
export function* transcribe({ encoder, decoder, tokenizer }, pcm, budget, onStep) {
  if (pcm.length < MIN_SAMPLES) return { text: "", tokens: 0 };
  const encoded = yield* runGraph(encoder, { input_values: tensor([1, pcm.length], pcm) }, budget);
  const hidden = encoded.last_hidden_state;
  onStep?.({ phase: "encode" });
  const limit = maxLength(pcm.length);
  const ids = [START];
  const feeds = new Map([["encoder_hidden_states", hidden]]);
  const pastNames = decoder.inputs.filter(name => name.startsWith("past_key_values."));
  for (const name of pastNames) feeds.set(name, tensor([1, 8, 0, 36], new Float32Array(0)));
  for (;;) {
    feeds.set("input_ids", tensor([1, 1], Float32Array.of(ids.at(-1))));
    feeds.set("use_cache_branch", tensor([1], Float32Array.of(ids.length > 1 ? 1 : 0)));
    const out = yield* runGraph(decoder, feeds, budget);
    const logits = out.logits, vocab = logits.s.at(-1);
    const next = argmax(logits.d, logits.d.length - vocab, vocab);
    ids.push(next);
    onStep?.({ tokens: ids.length - 1 });
    if (next === END || ids.length >= limit) break;
    // The cached branch returns empty cross-attention values. Keep the
    // first step's, as the WebAssembly path does, and grow the self-attention cache.
    for (const name of pastNames) {
      if (ids.length === 2 || name.includes(".decoder.")) feeds.set(name, out[name.replace("past_key_values.", "present.")]);
    }
  }
  return { text: decodeTokens(ids, tokenizer), tokens: ids.length - 1 };
}
