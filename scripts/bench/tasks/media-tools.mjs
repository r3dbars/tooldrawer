// Browser-side fixtures, real worker adapters and scorers for Find Video Moments,
// Identify Speakers and Remove Background Music.
// Each adapter runs the tool's real bundled Web Worker under /edit-video-runtime/
// and shares the panel's pure-JS core modules (src/tools/<tool>/core.js).
import { CLIP_SIZE, rankQueryMoments, rgbToClipTensor } from "/find-moments/core.js";
import { SAMPLE_RATE as SPEAKER_SAMPLE_RATE } from "/identify-speakers/core.js";
import { SCNET_SAMPLE_RATE } from "/remove-music/core.js";
import { synthesizeMusicBedStereo } from "/remove-music/sample.js";
import { decode, trimSilence } from "../tool-fixtures.mjs";
import {
  composeDialogue,
  mixSpeechAndMusic,
  planMomentsTimeline,
  scoreDiarizationCase,
  scoreMomentsCase,
  scoreRemoveMusicCase,
  splitCases,
} from "./media-tools-refs.mjs";

// ---- Worker RPC helper -----------------------------------------------------------------------

function createRpcWorker(url, onMessage) {
  const worker = new Worker(url, { type: "module" });
  const pending = new Map();
  let nextId = 1;

  const failAll = (error) => {
    const err = error instanceof Error ? error : new Error(String(error || "Worker failed"));
    for (const { reject } of pending.values()) reject(err);
    pending.clear();
  };

  worker.onmessage = ({ data }) => onMessage(data, pending);
  worker.onerror = (event) => failAll(new Error(event?.message || `Worker error in ${url}`));
  worker.onmessageerror = () => failAll(new Error(`Message decode error in ${url}`));

  return {
    request(payload) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, ...payload });
      });
    },
    terminate() {
      worker.terminate();
      failAll(new Error("Worker terminated"));
    },
  };
}

// ---- Find Video Moments ----------------------------------------------------------------------

async function imageToClipTensor(url) {
  const res = await fetch(url);
  if (!res.ok) throw Error(`Missing authorized visual fixture ${url} (HTTP ${res.status})`);
  const bitmap = await createImageBitmap(await res.blob());
  const canvas = document.createElement("canvas");
  canvas.width = CLIP_SIZE;
  canvas.height = CLIP_SIZE;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  try {
    g.fillStyle = "#ffffff";
    g.fillRect(0, 0, CLIP_SIZE, CLIP_SIZE);
    g.drawImage(bitmap, 0, 0, CLIP_SIZE, CLIP_SIZE);
    const { data } = g.getImageData(0, 0, CLIP_SIZE, CLIP_SIZE);
    return rgbToClipTensor(data, CLIP_SIZE, CLIP_SIZE);
  } finally {
    bitmap.close?.();
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function findMomentsCases() {
  const spec = await (await fetch("/references/find-moments.json")).json();
  const { runnable, missingFixtures } = splitCases(spec);
  const tensorCache = new Map();
  const frameLen = 3 * CLIP_SIZE * CLIP_SIZE;
  const out = [];

  for (const test of runnable) {
    const plan = planMomentsTimeline(test);
    const frames = new Float32Array(plan.framePlan.length * frameLen);
    for (let i = 0; i < plan.framePlan.length; i++) {
      const imgUrl = plan.framePlan[i].image;
      let tensor = tensorCache.get(imgUrl);
      if (!tensor) {
        tensor = await imageToClipTensor(imgUrl);
        tensorCache.set(imgUrl, tensor);
      }
      frames.set(tensor, i * frameLen);
    }
    out.push({
      name: plan.name,
      seed: plan.seed,
      input: {
        frames,
        count: plan.framePlan.length,
        timestamps: plan.framePlan.map((f) => f.t),
        durationSec: plan.durationSec,
        fps: plan.fps,
        queries: plan.queries.map((q) => q.prompt),
      },
      reference: {
        durationSec: plan.durationSec,
        fps: plan.fps,
        queries: plan.queries,
      },
    });
  }
  out.missingFixtures = missingFixtures;
  return out;
}

export async function findMomentsAdapter() {
  const base = location.origin + "/edit-video-runtime/";
  const rpc = createRpcWorker(base + "moments-worker.js", (data, pending) => {
    if (!data || typeof data !== "object" || data.type === "progress") return;
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.failure) entry.reject(new Error(data.failure.message || "Find Video Moments worker failed"));
    else entry.resolve(data.result);
  });
  await rpc.request({ type: "init", base });

  return async (input) => {
    const encodedFrames = await rpc.request({
      type: "encodeFrames",
      frames: new Float32Array(input.frames),
      count: input.count,
    });
    const encodedQueries = await rpc.request({
      type: "encodeText",
      queries: input.queries,
    });
    const dim = encodedFrames.dim;
    const frames = input.timestamps.map((t, i) => ({
      t,
      embedding: encodedFrames.embeddings.subarray(i * dim, (i + 1) * dim),
    }));
    const rankings = input.queries.map((query, q) =>
      rankQueryMoments(frames, encodedQueries.embeddings.subarray(q * dim, (q + 1) * dim), {
        top: 6,
        padSec: 2,
        minScore: 0.16,
        durationSec: input.durationSec,
        fps: input.fps,
        matchMode: "text",
        query,
      }),
    );
    return { rankings };
  };
}

export const findMomentsScore = (reference, output) => scoreMomentsCase(reference, output);

// ---- Identify Speakers -----------------------------------------------------------------------

export async function identifySpeakersCases() {
  const spec = await (await fetch("/references/identify-speakers.json")).json();
  const { runnable, missingFixtures } = splitCases(spec);
  const clipCache = new Map();
  const loadClip = async (clip) => {
    let pcm = clipCache.get(clip);
    if (!pcm) {
      pcm = await decode(`/examples/speech/v1/${clip}.mp3`, SPEAKER_SAMPLE_RATE);
      clipCache.set(clip, pcm);
    }
    return pcm;
  };

  const out = [];
  for (const test of runnable) {
    const utterances = [];
    for (const turn of test.turns) {
      const full = await loadClip(turn.clip);
      const from = Math.max(0, Math.round(turn.fromSec * SPEAKER_SAMPLE_RATE));
      const to = Math.min(full.length, Math.round(turn.toSec * SPEAKER_SAMPLE_RATE));
      const trimmed = trimSilence(full.slice(from, to), SPEAKER_SAMPLE_RATE);
      utterances.push({ speaker: turn.speaker, pcm: trimmed });
    }
    const { pcm, reference } = composeDialogue(test, utterances, SPEAKER_SAMPLE_RATE);
    out.push({ name: test.name, seed: test.seed, input: pcm, reference });
  }
  out.missingFixtures = missingFixtures;
  return out;
}

export async function identifySpeakersAdapter() {
  const base = location.origin + "/edit-video-runtime/";
  const rpc = createRpcWorker(base + "speakers-worker.js", (data, pending) => {
    if (!data || typeof data !== "object" || data.type === "progress") return;
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.failure) entry.reject(new Error(data.failure.message || "Identify Speakers worker failed"));
    else entry.resolve(data.result);
  });
  await rpc.request({ type: "preload", small: false });

  return (pcm) => rpc.request({ type: "diarize", pcm: new Float32Array(pcm), small: false });
}

export const identifySpeakersScore = (reference, output) => scoreDiarizationCase(reference, output);

// ---- Remove Background Music -----------------------------------------------------------------

export async function removeMusicCases() {
  const spec = await (await fetch("/references/remove-music.json")).json();
  const { runnable, missingFixtures } = splitCases(spec);
  const clipCache = new Map();
  const loadClip = async (clip) => {
    let pcm = clipCache.get(clip);
    if (!pcm) {
      pcm = await decode(`/examples/speech/v1/${clip}.mp3`, SCNET_SAMPLE_RATE);
      clipCache.set(clip, pcm);
    }
    return pcm;
  };

  const out = [];
  for (const test of runnable) {
    const rate = test.sampleRate || SCNET_SAMPLE_RATE;
    const bed = synthesizeMusicBedStereo(rate, test.durationSec);
    const segments = [];
    for (const seg of test.segments) {
      const full = await loadClip(seg.clip);
      const from = Math.max(0, Math.round(seg.fromSec * rate));
      const to = Math.min(full.length, Math.round(seg.toSec * rate));
      const trimmed = trimSilence(full.slice(from, to), rate);
      segments.push({ atSec: seg.atSec, pcm: trimmed });
    }
    const { input, reference } = mixSpeechAndMusic(test, segments, bed.mixL, bed.mixR, rate);
    out.push({ name: test.name, seed: test.seed, input, reference });
  }
  out.missingFixtures = missingFixtures;
  return out;
}

export function removeMusicAdapter() {
  const base = location.origin + "/edit-video-runtime/";
  const rpc = createRpcWorker(base + "music-worker.js", (data, pending) => {
    if (!data || typeof data !== "object" || data.type === "progress") return;
    const entry = pending.get(data.id);
    if (!entry) return;
    pending.delete(data.id);
    if (data.type === "error" || data.failure) {
      entry.reject(new Error(data.failure?.message || "Remove Background Music worker failed"));
    } else {
      entry.resolve(data.result);
    }
  });

  return (input) => rpc.request({
    type: "separate",
    mixL: new Float32Array(input.mixL),
    mixR: new Float32Array(input.mixR),
    sampleRate: input.sampleRate || SCNET_SAMPLE_RATE,
    small: false,
  });
}

export const removeMusicScore = (reference, output) => scoreRemoveMusicCase(reference, output);
