// Builds the Edit Video sample in the browser: a short spoken update with two
// "ums" and one long pause, over a picture of someone at a microphone. Both come
// from files the site already serves, so there is no separate clip to download.
import { sha256Hex } from "../origin-assets.js";
import { assetBase } from "../asset-base.js";
import { resampleMono } from "../mono.js";

const RATE = 24000, FPS = 24, WIDTH = 960, HEIGHT = 540;
const SPEECH = "/examples/speech/v1/af_heart-draft.mp3", PICTURE = "/examples/podcast.webp";
// The length of the recording, as listed in its timing.json.
const LENGTH = 308400;
const PODCAST_LENGTH = 109800; // 4.575 seconds at 24 kHz

// Sample positions in the recording: "Quick update before Friday. | The launch
// is still on track, | but I need two more days for testing. | Can we move the
// review to Tuesday?"
const LINES = {
  opening: [5000, 43200],
  launch: [55400, 91200],
  days: [96400, 142800],
  question: [155500, 199200],
};
// The "um" inside "clumsy", from the sentence after those.
const UM = [260150, 263500];

const seconds = (n) => Math.round(n * RATE);

// Stretches a voiced sound without changing its pitch: overlapping grains, each
// moved by up to one voice period to where it best continues the last one.
export function stretch(sound, length) {
  const grain = 480, hop = 240, reach = 72;
  const out = new Float32Array(length + grain);
  const last = sound.length - grain - hop - reach;
  let from = 0;
  for (let at = 0; at < length; at += hop) {
    if (at) {
      const next = from + hop, target = Math.round(at / length * last);
      let best = -Infinity;
      for (let i = Math.max(0, target - reach); i <= target + reach; i++) {
        let dot = 0, power = 1e-9;
        for (let j = 0; j < hop; j++) {
          dot += sound[i + j] * sound[next + j];
          power += sound[i + j] ** 2;
        }
        const score = dot / Math.sqrt(power);
        if (score > best) {
          best = score;
          from = i;
        }
      }
    }
    for (let j = 0; j < grain; j++) out[at + j] += sound[from + j] * (0.5 - 0.5 * Math.cos(2 * Math.PI * (j + 0.5) / grain));
  }
  return out.subarray(0, length);
}

function hesitation(pcm, length) {
  const um = stretch(pcm.subarray(...UM), length).slice();
  const rise = seconds(0.03), fall = seconds(0.12);
  for (let i = 0; i < rise; i++) um[i] *= i / rise;
  for (let i = 0; i < fall; i++) um[length - 1 - i] *= i / fall;
  return um;
}

// The spoken track. Pure, so a test can check where each part lands.
export function sampleTrack(pcm) {
  const parts = [], marks = [];
  let at = 0;
  const gap = (time) => { at += seconds(time); };
  const add = (name, sound) => {
    parts.push([at, sound]);
    marks.push({ name, start: at / RATE, end: (at + sound.length) / RATE });
    at += sound.length;
  };
  const line = (name) => add(name, pcm.subarray(...LINES[name]));
  gap(0.1);
  line("opening");
  gap(0.3);
  line("launch");
  gap(0.2);
  add("um", hesitation(pcm, seconds(0.46)));
  gap(0.22);
  line("days");
  gap(2);
  add("um", hesitation(pcm, seconds(0.4)));
  gap(0.22);
  line("question");
  gap(0.4);
  const track = new Float32Array(at);
  for (const [start, sound] of parts) track.set(sound, start);
  return { pcm: track, sampleRate: RATE, marks };
}

// Safari keeps the MP3 encoder's padding, which would shift every position.
export function trimPadding(pcm, length = LENGTH) {
  const extra = pcm.length - length;
  if (extra < -1200 || extra > 1728) throw failed("size_mismatch");
  return extra >= 1152 && pcm.length % 576 === 0 ? pcm.subarray(576) : pcm;
}

const failed = (code, status) => Object.assign(new Error("Sample unavailable. Choose a file instead."), { code, status });

async function load(path, { signal, sampleCache }) {
  const res = await fetch(assetBase + path, { signal, cache: sampleCache });
  if (!res.ok) throw failed(undefined, res.status);
  return res;
}

// How loud the speech is around one moment, from 0 to 1.
function loudness(pcm, time) {
  const at = Math.round(time * RATE), from = Math.max(0, at - 480), to = Math.min(pcm.length, at + 480);
  let sum = 0;
  for (let i = from; i < to; i++) sum += pcm[i] * pcm[i];
  return Math.min(1, Math.sqrt(sum / Math.max(1, to - from)) * 5);
}

// The picture drifts closer and the bars follow the voice, so a pause looks like
// a pause and a cut is easy to spot.
function draw(g, picture, pcm, time, length) {
  const width = picture.width * (1 - 0.06 * time / length), height = width * HEIGHT / WIDTH;
  g.drawImage(picture, (picture.width - width) / 2, picture.height * 0.33 - height / 2, width, height, 0, 0, WIDTH, HEIGHT);
  g.fillStyle = "#fff";
  for (let i = 0; i < 9; i++) {
    const bar = 8 + 74 * loudness(pcm, time - (8 - i) * 0.05);
    g.fillRect(600 + i * 18, 110 - bar / 2, 9, bar);
  }
}

// Seconds on the uncut podcast recording, checked against the speech boundaries
// in scripts/bench/references/add-captions.json.
// Only this invocation receives the accompanying JSON.
export async function captionSample(ctx) {
  const video = await sampleVideo(ctx, true);
  const words = [
    ["We", 0.30, 0.41], ["started", 0.41, 0.76], ["this", 0.76, 0.91],
    ["podcast", 0.95, 1.49], ["in", 1.49, 1.60], ["a", 1.60, 1.68],
    ["closet.", 1.69, 2.24], ["Now", 2.99, 3.18], ["we", 3.18, 3.31],
    ["have", 3.31, 3.51], ["a", 3.51, 3.57], ["studio.", 3.57, 4.14],
  ].map(([text, start, end]) => ({ text, start, end }));
  return [video, new File([JSON.stringify({ words })], "Sample.json", { type: "application/json" })];
}

// Word onsets measured by running the editor on the v1 sample as an
// upload, in seconds relative to each excerpt. The track sets cut edges.
const WORDS = {
  opening: [["Quick", 0.06], ["update", 0.28], ["before", 0.68], ["Friday.", 0.9]],
  launch: [["The", 0.08], ["launch", 0.18], ["is", 0.51], ["still", 0.63], ["on", 0.87], ["track,", 1]],
  days: [["but", 0], ["I", 0.11], ["need", 0.26], ["two", 0.49], ["more", 0.68], ["days", 0.84], ["for", 1.17], ["testing.", 1.29]],
  question: [["can", 0.1], ["we", 0.26], ["move", 0.36], ["the", 0.63], ["review", 0.72], ["to", 1.03], ["Tuesday?", 1.14]],
};

export function samplePieces(marks) {
  const pieces = [];
  for (const { name, start, end } of marks) {
    const last = pieces.at(-1);
    // Leave a short breath on both sides of the shortened pause.
    const afterPause = last && start - last.end > 1;
    if (afterPause) pieces.push({ text: "", pause: true, start: last.end + 0.06, end: start - 0.06 });
    if (name === "um") {
      pieces.push({ text: afterPause ? "Um," : "um,", filler: true, start, end });
      continue;
    }
    const words = WORDS[name];
    words.forEach(([text, offset], i) => {
      pieces.push({ text, start: start + offset, end: words[i + 1] ? start + words[i + 1][1] : end });
    });
  }
  return pieces;
}

// Only the generated File gets timings. Even an upload of the identical
// bytes with the same name goes through speech analysis.
const samples = new WeakMap();
export const sampleTimings = file => samples.get(file);

// Count in PCM samples so the last picture covers even a partial frame.
// The caption portrait is still, so hold it for up to a second at a time.
export function* sampleFrames(samples, captions) {
  const step = captions ? RATE : RATE / FPS;
  for (let at = 0; at < samples; at += step) {
    yield [at / RATE, Math.min(step, samples - at) / RATE];
  }
}

export async function sampleVideo(ctx, captions = false) {
  const { signal } = ctx;
  const [media, bytes, image] = await Promise.all([
    import("mediabunny"),
    load(captions ? "/examples/podcast.mp3" : SPEECH, ctx).then((res) => res.arrayBuffer()),
    load(PICTURE, ctx).then((res) => res.blob()),
  ]);
  signal.throwIfAborted();
  const { Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat, CanvasSource, AudioBufferSource, canEncodeVideo, canEncodeAudio } = media;

  // Prepared words belong only to these recordings, even if a replacement
  // has the same decoded length. Verify before decode detaches the buffer.
  const expected = captions
    ? "28f8e182bf2ebbb66d5aae7b7c99935e93cd4ab0427f7565bad5f15dc73bdb14"
    : "f1163543645bcbb748dc29413b1b54dd01dd5e72260437cff9c3b057ac75b049";
  if (await sha256Hex(bytes) !== expected) throw failed("hash_mismatch");
  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes);
  const data = decoded.getChannelData(0);
  const track = captions ? null : sampleTrack(trimPadding(data));
  const pcm = track?.pcm ?? trimPadding(data, PODCAST_LENGTH).subarray(0, PODCAST_LENGTH);
  const length = pcm.length / RATE;
  // Browsers only write AAC at 44.1 or 48 kHz.
  const sound = await resampleMono(pcm, RATE, 48000);
  signal.throwIfAborted();

  const size = captions ? { width: 540, height: 960 } : { width: WIDTH, height: HEIGHT }, voice = { numberOfChannels: 1, sampleRate: 48000 };
  const mp4 = await canEncodeVideo("avc", size) && await canEncodeAudio("aac", voice);
  if (!mp4 && !(await canEncodeVideo("vp8", size) && await canEncodeAudio("opus", voice))) throw failed("not_supported");

  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  // The encoder reads back every moving frame. Keep that canvas cheap to
  // read without reducing the frame rate or the resolution of the sample.
  const g = canvas.getContext("2d", { alpha: false, willReadFrequently: !captions });
  if (!g) throw failed("out_of_memory");
  const picture = await createImageBitmap(image);
  const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target: new BufferTarget() });
  try {
    const video = new CanvasSource(canvas, { codec: mp4 ? "avc" : "vp8", bitrate: 1.5e6, keyFrameInterval: 2 });
    const audio = new AudioBufferSource({ codec: mp4 ? "aac" : "opus", bitrate: 96e3 });
    output.addVideoTrack(video, { frameRate: FPS });
    output.addAudioTrack(audio);
    await output.start();
    if (captions) g.drawImage(picture, 216, 0, 619, 1100, 0, 0, size.width, size.height);
    await Promise.all([
      audio.add(sound).then(() => audio.close()),
      (async () => {
        for (const [time, duration] of sampleFrames(pcm.length, captions)) {
          signal.throwIfAborted();
          if (!captions) draw(g, picture, pcm, time, length);
          await video.add(time, duration);
          if (Number.isInteger(time)) ctx.status("Opening sample…", time / length);
        }
        video.close();
      })(),
    ]);
    signal.throwIfAborted();
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    picture.close();
    canvas.width = canvas.height = 0;
  }
  const type = mp4 ? "video/mp4" : "video/webm";
  const file = new File([output.target.buffer], mp4 ? "Sample video.mp4" : "Sample video.webm", { type });
  if (track) samples.set(file, samplePieces(track.marks));
  return file;
}
