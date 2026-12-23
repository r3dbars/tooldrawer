// Builds the Edit Video sample in the browser: a short spoken update with two
// "ums" and one long pause, over a picture of someone at a microphone. Both come
// from files the site already serves, so there is no separate clip to download.
import { assetBase } from "../asset-base.js";

const RATE = 24000, FPS = 24, WIDTH = 960, HEIGHT = 540;
const SPEECH = "/examples/speech/v1/af_heart-draft.mp3", PICTURE = "/examples/podcast.webp";
// The length of the recording, as listed in its timing.json.
const LENGTH = 308400;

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
export function trimPadding(pcm) {
  const extra = pcm.length - LENGTH;
  if (extra < -1200 || extra > 1728) throw failed("size_mismatch");
  return extra >= 1152 && pcm.length % 576 === 0 ? pcm.subarray(576) : pcm;
}

const failed = (code, status) => Object.assign(new Error("Sample unavailable. Choose a file instead."), { code, status });

async function load(path, signal) {
  const res = await fetch(assetBase + path, { signal });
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

export async function sampleVideo(ctx, captions = false) {
  const { signal } = ctx;
  const [media, bytes, image] = await Promise.all([
    import("mediabunny"),
    load(captions ? "/examples/podcast.mp3" : SPEECH, signal).then((res) => res.arrayBuffer()),
    load(PICTURE, signal).then((res) => res.blob()),
  ]);
  signal.throwIfAborted();
  const { Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat, CanvasSource, AudioBufferSource, canEncodeVideo, canEncodeAudio } = media;

  const decoded = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(bytes);
  const data = decoded.getChannelData(0);
  const pcm = captions ? data : sampleTrack(trimPadding(data)).pcm;
  const length = pcm.length / RATE;
  // Browsers only write AAC at 44.1 or 48 kHz.
  const mixer = new OfflineAudioContext(1, Math.round(length * 48000), 48000);
  const player = mixer.createBufferSource();
  player.buffer = mixer.createBuffer(1, pcm.length, RATE);
  player.buffer.copyToChannel(pcm, 0);
  player.connect(mixer.destination);
  player.start();
  const sound = await mixer.startRendering();
  signal.throwIfAborted();

  const size = captions ? { width: 540, height: 960 } : { width: WIDTH, height: HEIGHT }, voice = { numberOfChannels: 1, sampleRate: 48000 };
  const mp4 = await canEncodeVideo("avc", size) && await canEncodeAudio("aac", voice);
  if (!mp4 && !(await canEncodeVideo("vp8", size) && await canEncodeAudio("opus", voice))) throw failed("not_supported");

  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) throw failed("out_of_memory");
  const picture = await createImageBitmap(image);
  const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target: new BufferTarget() });
  try {
    const video = new CanvasSource(canvas, { codec: mp4 ? "avc" : "vp8", bitrate: 1.5e6, keyFrameInterval: 2 });
    const audio = new AudioBufferSource({ codec: mp4 ? "aac" : "opus", bitrate: 96e3 });
    output.addVideoTrack(video, { frameRate: FPS });
    output.addAudioTrack(audio);
    await output.start();
    const frames = Math.floor(length * FPS);
    await Promise.all([
      audio.add(sound).then(() => audio.close()),
      (async () => {
        for (let i = 0; i < frames; i++) {
          signal.throwIfAborted();
          if (captions) g.drawImage(picture, 216, 0, 619, 1100, 0, 0, size.width, size.height);
          else draw(g, picture, pcm, i / FPS, length);
          await video.add(i / FPS, 1 / FPS);
          if (i % FPS === 0) ctx.status("Opening example…", i / frames);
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
  return new File([output.target.buffer], mp4 ? "Sample video.mp4" : "Sample video.webm", { type });
}
