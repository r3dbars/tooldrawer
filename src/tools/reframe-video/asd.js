// Who is speaking: scores one face's pictures against the sound with LR-ASD, and
// finds where anyone speaks at all with Silero. The speaker model reads mouth
// movement more than sound, so its scores only count where Silero hears a voice.
import { runOnce } from "./detectors.js";
import { CEPS, mfcc } from "./mfcc.js";

export const FPS = 25, RATE = 16000, HOP = 0.04;
// The square around a face that the TalkSet weights were trained on: `sideFactor`
// times the longer side of the box, moved down by `yShiftFactor` of it, with gray
// outside the picture. Another crop makes the scores useless.
export const TALKSET_CROP = Object.freeze({ sideFactor: 0.7, yShiftFactor: 0.2, padValue: 110, size: 112 });
// The same in the names readFaceCrops() takes.
export const CROP_SPEC = Object.freeze({ scale: TALKSET_CROP.sideFactor, drop: TALKSET_CROP.yShiftFactor, pad: TALKSET_CROP.padValue });

const AREA = TALKSET_CROP.size ** 2, PAD = 9, D = 128;
// How many seconds the scorer looks at together, and where each grid of looks starts,
// as a share of that. One grid blurs a new speaker's first words when they fall just
// before one of its edges.
const SPANS = [1, 2, 3, 4, 5, 6], STARTS = [0, 0.25, 0.5, 0.75], LOOKS = SPANS.length * STARTS.length;
// Fewer pictures than this in a row say nothing about a mouth.
const SHORTEST = 5;
// Sound samples Silero reads before it lets others have a turn: about 12 ms of work.
const TURN = 32768;

/** Raw score (above 0 means speaking) to 0..1, with 0.5 at raw 0. */
export const calibrate = raw => 1 / (1 + Math.exp(-raw));

// Features for the whole recording. MFCC frame 4 * f belongs to picture f, so
// there are always enough for `seconds` of video, silent past the end.
export const soundFeatures = (pcm, seconds) => mfcc(pcm, 4 * (Math.ceil(seconds * FPS) + FPS));

// Pictures the encoder reads in one go. A processor wastes less on the extra ones at
// the ends of a long piece, but that takes 140 MB more. So use it only where the
// browser says there is memory to spare. Phones, Safari and Firefox do not say, and
// `small` is the page's word for a tablet that passes for a computer. A graphics card
// gains nothing from a longer piece than 50, and keeps buffers for every length it has
// seen: 750 MB in a film with many short scenes. With 100 it was 1.4 GB.
const SHORT = 100, LONG = 200, ON_CARD = 50;
export const pieceLength = (n = globalThis.navigator, small = false) => !small && n?.deviceMemory >= 8 && !/Android|iPhone|iPad|iPod/.test(n.userAgent) ? LONG : SHORT;

// The looks at T pictures, as [first, length], in the order their scores are added up.
function looksAt(T) {
  const looks = [];
  for (const span of SPANS) for (const share of STARTS) {
    const size = span * FPS, edge = Math.round(share * size) || size;
    for (let next = edge; next < T + size; next += size) {
      const first = Math.max(0, next - size);
      looks.push([first, Math.min(T, next) - first]);
    }
  }
  return looks;
}

// `reader` runs the encoder on the graphics card, if there is one, and `piece` is how
// many pictures it gets at once.
export async function createSpeakerModel(ort, { front, back }, sessionOpts, { reader = ort, small = false, piece = reader === ort ? pieceLength(undefined, small) : ON_CARD } = {}) {
  const encoder = await reader.InferenceSession.create(front, sessionOpts);
  let scorer;
  try { scorer = await ort.InferenceSession.create(back, sessionOpts); } catch (error) { await encoder.release(); throw error; }
  const tensor = (data, dims) => new ort.Tensor("float32", data, dims);
  let pixels = new Float32Array(0); // Used again for every piece. The runtime copies it.

  // Raw scores for pictures without a break. `first` is the video frame number of
  // the first. Reading in pieces with 9 extra frames each side gives the same
  // numbers as one pass and keeps memory flat. With 8 it does not.
  async function score(features, faces, first) {
    const T = faces.length / AREA, audio = new Float32Array(T * D), video = new Float32Array(T * D);
    for (let at = 0; at < T; at += piece) {
      const from = Math.max(0, at - PAD), to = Math.min(T, at + piece + PAD), end = Math.min(T, at + piece), n = to - from;
      const sound = new Float32Array(n * 4 * CEPS), start = (first + from) * 4 * CEPS;
      sound.set(features.subarray(start, start + sound.length));
      if (pixels.length < n * AREA) pixels = new Float32Array(Math.min(T, piece + 2 * PAD) * AREA);
      const pictures = pixels.subarray(0, n * AREA);
      pictures.set(faces.subarray(from * AREA, to * AREA));
      await runOnce(encoder, { mfcc: tensor(sound, [1, n * 4, CEPS]), faces: tensor(pictures, [1, n, 112, 112]) }, out => {
        audio.set(out.audio.data.subarray((at - from) * D, (end - from) * D), at * D);
        video.set(out.video.data.subarray((at - from) * D, (end - from) * D), at * D);
      });
    }
    // One long look names bystanders as speakers. The mean of many looks does not.
    // Looks of one length go through together: the same numbers in far fewer calls.
    const looks = looksAt(T), alike = new Map(), total = new Float32Array(T);
    for (const look of looks) alike.set(look[1], [...alike.get(look[1]) ?? [], look]);
    for (const [n, group] of alike) {
      const pack = x => {
        const all = new Float32Array(group.length * n * D);
        group.forEach(([from], k) => all.set(x.subarray(from * D, (from + n) * D), k * n * D));
        return tensor(all, [group.length, n, D]);
      };
      await runOnce(scorer, { audio: pack(audio), video: pack(video) }, ({ logits: { data } }) => {
        group.forEach((look, k) => { look.push(Float64Array.from({ length: n }, (_, i) => data[2 * (k * n + i) + 1] - data[2 * (k * n + i)])); });
      });
    }
    // Added up look by look, since the order can change the last digit.
    for (const [from, n, raw] of looks) for (let i = 0; i < n; i++) total[from + i] += raw[i] / LOOKS;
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
// state along. Takes -1..1 floats or 16-bit samples. One value for every 40 ms: how
// sure it is of a voice. turn(work) lets others use the runtime between two parts of a
// long recording. open(create) starts the model, so the caller can report how that went.
export async function runSileroVad(ort, sileroBytes, pcm, sessionOpts, onProgress = () => {}, turn = work => work(), open = create => create()) {
  const session = await turn(() => open(() => ort.InferenceSession.create(sileroBytes, sessionOpts))), scale = pcm instanceof Int16Array ? 1 / 32768 : 1;
  const voice = [], hop = HOP * RATE, count = Math.ceil(pcm.length / hop), vad = [];
  try {
    const sr = new ort.Tensor("int64", BigInt64Array.of(BigInt(RATE)), []);
    let state = new ort.Tensor("float32", new Float32Array(256), [2, 1, 128]);
    try {
      for (let part = 0; part < pcm.length; part += TURN) {
        if (part % (8 * TURN) === 0) onProgress(part / pcm.length);
        await turn(async () => {
          for (let i = part; i < Math.min(pcm.length, part + TURN); i += 512) {
            const x = new Float32Array(576);
            for (let k = 0, at = i - 64; k < 576; k++, at++) if (at >= 0 && at < pcm.length) x[k] = pcm[at] * scale;
            const input = new ort.Tensor("float32", x, [1, 576]);
            let output, stateN;
            try {
              ({ output, stateN } = await session.run({ state, sr, input }));
              voice.push(output.data[0]);
            } finally {
              input.dispose?.();
              output?.dispose?.();
              state.dispose?.();
            }
            state = stateN;
          }
        });
      }
    } finally {
      sr.dispose?.();
      state?.dispose?.();
    }
  } finally {
    await turn(() => session.release());
  }
  for (let k = 0; k < count; k++) vad.push(voice[Math.min(voice.length - 1, Math.floor((k + 0.5) * hop / 512))]);
  onProgress(1);
  return { hop: HOP, vad };
}

// The parts of a shot worth scoring. The planner ignores scores where nobody speaks,
// so a silence longer than `quiet` seconds is left out, but for half a second on each
// side. A shot without one is scored whole: moving where the looks start by a few
// pictures can tip a close call. Takes and gives seconds.
export function speechSpans(vad, start, end, { on = 0.35, quiet = 2, margin = 0.5 } = {}) {
  const first = Math.max(0, Math.ceil(start * FPS - 0.01)), stop = Math.ceil(end * FPS - 0.01), heard = [];
  for (let f = first; f < stop; f++) if (vad[f] >= on) {
    const last = heard.at(-1);
    if (last && f - last.to <= quiet * FPS) last.to = f + 1;
    else heard.push({ from: f, to: f + 1 });
  }
  if (!heard.length) return [];
  if (heard[0].from - first <= quiet * FPS) heard[0].from = first;
  if (stop - heard.at(-1).to <= quiet * FPS) heard.at(-1).to = stop;
  // Two margins never meet: a longer silence keeps them apart.
  return heard.map(({ from, to }) => ({ start: Math.max(first, from - margin * FPS) / FPS, end: Math.min(stop, to + margin * FPS) / FPS }));
}
