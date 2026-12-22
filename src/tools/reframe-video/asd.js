// Who is speaking: scores one face's pictures against the sound with LR-ASD, and
// finds where anyone speaks at all with Silero. The speaker model reads mouth
// movement more than sound, so its scores only count where Silero hears a voice.
import { CEPS, mfcc } from "./mfcc.js";

export const FPS = 25, RATE = 16000, HOP = 0.04;
// The square around a face that the TalkSet weights were trained on: `sideFactor`
// times the longer side of the box, moved down by `yShiftFactor` of it, with gray
// outside the picture. Another crop makes the scores useless.
export const TALKSET_CROP = Object.freeze({ sideFactor: 0.7, yShiftFactor: 0.2, padValue: 110, size: 112 });
// The same in the names readFaceCrops() takes.
export const CROP_SPEC = Object.freeze({ scale: TALKSET_CROP.sideFactor, drop: TALKSET_CROP.yShiftFactor, pad: TALKSET_CROP.padValue });

const AREA = TALKSET_CROP.size ** 2, CHUNK = 100, PAD = 12, D = 128;
// How many seconds the scorer looks at together, and where each grid of looks starts,
// as a share of that. One grid blurs a new speaker's first words when they fall just
// before one of its edges.
const SPANS = [1, 2, 3, 4, 5, 6], STARTS = [0, 0.25, 0.5, 0.75];
// Fewer pictures than this in a row say nothing about a mouth.
const SHORTEST = 5;

/** Raw score (above 0 means speaking) to 0..1, with 0.5 at raw 0. */
export const calibrate = raw => 1 / (1 + Math.exp(-raw));

// Features for the whole recording. MFCC frame 4 * f belongs to picture f, so
// there are always enough for `seconds` of video, silent past the end.
export const soundFeatures = (pcm, seconds) => mfcc(pcm, 4 * (Math.ceil(seconds * FPS) + FPS));

export async function createSpeakerModel(ort, { front, back }, sessionOpts) {
  const encoder = await ort.InferenceSession.create(front, sessionOpts);
  let scorer;
  try { scorer = await ort.InferenceSession.create(back, sessionOpts); } catch (error) { await encoder.release(); throw error; }
  const tensor = (data, dims) => new ort.Tensor("float32", data, dims);

  // Raw scores for pictures without a break. `first` is the video frame number of
  // the first. Reading in pieces with 12 extra frames each side gives the same
  // numbers as one pass and keeps memory flat.
  async function score(features, faces, first) {
    const T = faces.length / AREA, audio = new Float32Array(T * D), video = new Float32Array(T * D);
    for (let at = 0; at < T; at += CHUNK) {
      const from = Math.max(0, at - PAD), to = Math.min(T, at + CHUNK + PAD), end = Math.min(T, at + CHUNK), n = to - from;
      const sound = new Float32Array(n * 4 * CEPS), start = (first + from) * 4 * CEPS;
      sound.set(features.subarray(start, start + sound.length));
      const out = await encoder.run({
        mfcc: tensor(sound, [1, n * 4, CEPS]), faces: tensor(Float32Array.from(faces.subarray(from * AREA, to * AREA)), [1, n, 112, 112]),
      });
      audio.set(out.audio.data.subarray((at - from) * D, (end - from) * D), at * D);
      video.set(out.video.data.subarray((at - from) * D, (end - from) * D), at * D);
    }
    // One long look names bystanders as speakers. The mean of many looks does not.
    const total = new Float32Array(T);
    for (const span of SPANS) for (const share of STARTS) {
      const size = span * FPS, edge = Math.round(share * size) || size;
      for (let next = edge; next < T + size; next += size) {
        const at = Math.max(0, next - size), end = Math.min(T, next), part = x => tensor(x.slice(at * D, end * D), [1, end - at, D]);
        const { logits } = await scorer.run({ audio: part(audio), video: part(video) });
        for (let i = at; i < end; i++) total[i] += (logits.data[2 * (i - at) + 1] - logits.data[2 * (i - at)]) / (SPANS.length * STARTS.length);
      }
    }
    return total;
  }
  return {
    score,
    // 0..1 for each picture of a window, NaN where `present` says there was no face.
    async scoreWindow(features, { crops, present }, startFrame) {
      const out = new Float32Array(present.length).fill(NaN);
      for (const { from, to } of runsOf(present)) if (to - from >= SHORTEST) {
        const raw = await score(features, crops.subarray(from * AREA, to * AREA), startFrame + from);
        for (let i = 0; i < raw.length; i++) out[from + i] = calibrate(raw[i]);
      }
      return out;
    },
    release: () => Promise.all([encoder.release(), scorer.release()]),
  };
}

export function runsOf(present) {
  const runs = [];
  for (let i = 0; i < present.length; i++) if (present[i]) {
    if (i && present[i - 1]) runs.at(-1).to = i + 1;
    else runs.push({ from: i, to: i + 1 });
  }
  return runs;
}

// Silero reads 512 new samples at a time after the 64 before them, and carries its
// state along. Takes -1..1 floats or 16-bit samples. One value for every 40 ms:
// how sure it is of a voice, and how loud the sound is from 0 to 1.
export async function runSileroVad(ort, sileroBytes, pcm, sessionOpts, onProgress = () => {}) {
  const session = await ort.InferenceSession.create(sileroBytes, sessionOpts), scale = pcm instanceof Int16Array ? 1 / 32768 : 1;
  const voice = [], hop = HOP * RATE, count = Math.ceil(pcm.length / hop), vad = [], rms = [];
  try {
    const sr = new ort.Tensor("int64", BigInt64Array.of(BigInt(RATE)), []);
    let state = new ort.Tensor("float32", new Float32Array(256), [2, 1, 128]);
    for (let i = 0; i < pcm.length; i += 512) {
      const x = new Float32Array(576);
      for (let k = 0, at = i - 64; k < 576; k++, at++) if (at >= 0 && at < pcm.length) x[k] = pcm[at] * scale;
      const { output, stateN } = await session.run({ state, sr, input: new ort.Tensor("float32", x, [1, 576]) });
      state = stateN;
      voice.push(output.data[0]);
      if (i % 262144 === 0) onProgress(i / pcm.length);
    }
  } finally {
    await session.release();
  }
  for (let k = 0; k < count; k++) {
    let sum = 0;
    const end = Math.min(pcm.length, (k + 1) * hop);
    for (let i = k * hop; i < end; i++) sum += (pcm[i] * scale) ** 2;
    rms.push(Math.sqrt(sum / (end - k * hop)));
    vad.push(voice[Math.min(voice.length - 1, Math.floor((k + 0.5) * hop / 512))]);
  }
  onProgress(1);
  return { hop: HOP, vad, rms };
}
