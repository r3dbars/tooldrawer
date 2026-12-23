// Draws the Reframe Video sample in the browser: two people talking at a desk,
// then a camera cut to one of them. The voices come from recordings the site
// already serves, so there is no clip to download and nobody real is shown.
// Where the scenes and faces are is known, because this file put them there, so
// the sample opens without the models. The panel says so.
import { Output, BufferTarget, Mp4OutputFormat, WebMOutputFormat, CanvasSource, AudioBufferSource, canEncodeVideo, canEncodeAudio } from "mediabunny";
import { assetBase } from "../asset-base.js";

const RATE = 24000, FPS = 25, WIDTH = 1280, HEIGHT = 720, LENGTH = 10, CUT = 7.92;
const SPEECH = "/examples/speech/v1/";
// Both read "Quick update before Friday. The launch is still on track, but I need
// two more days for testing. Can we move the review to Tuesday?" `size` is the
// recording's length and each turn names a stretch of it, all in samples.
const VOICES = { left: { file: "af_heart-draft.mp3", size: 308400 }, right: { file: "am_michael-draft.mp3", size: 359400 } };
const TURNS = [
  { who: "left", at: 0.25, from: 6000, to: 41400 },
  { who: "left", at: 1.86, from: 57200, to: 90400 },
  { who: "right", at: 3.56, from: 115600, to: 167000 },
  { who: "left", at: 6, from: 157600, to: 197400 },
  { who: "right", at: 8.14, from: 70700, to: 109000 },
];
const FACE = { left: -58, right: 58, top: -66, bottom: 78, eyes: -4 };
const PEOPLE = {
  left: { skin: "#e6b08c", shade: "#d3946d", hair: "#4a2b20", top: "#2f8f83", fold: "#26776d", bob: true, beat: 0.6 },
  right: { skin: "#8d5a3c", shade: "#744628", hair: "#1c1715", top: "#d9962b", fold: "#b97c1c", bob: false, beat: 2.1 },
};
// Where each person sits in each shot: middle of the head, and how large.
const SEATS = [
  { start: 0, end: CUT, left: { x: 318, y: 292, k: 1.04, look: 1 }, right: { x: 962, y: 284, k: 1.08, look: -1 } },
  { start: CUT, end: LENGTH, right: { x: 742, y: 330, k: 1.95, look: -0.5 } },
];

const failed = (code, status) => Object.assign(new Error("Sample unavailable. Choose a file instead."), { code, status });
const spoken = ({ at, from, to }) => [at, at + (to - from) / RATE];
const speaking = (who, t) => TURNS.some(turn => turn.who === who && t >= spoken(turn)[0] && t < spoken(turn)[1]);

/** The conversation, 24 kHz mono, from the two recordings. */
export function sampleTalk(voices) {
  const pcm = new Float32Array(LENGTH * RATE), fade = 0.01 * RATE;
  for (const { who, at, from, to } of TURNS) {
    const start = Math.round(at * RATE), n = to - from;
    for (let i = 0; i < n; i++) pcm[start + i] = voices[who][from + i] * Math.min(1, i / fade, (n - i) / fade);
  }
  return pcm;
}

// Safari keeps the MP3 encoder's padding, which would shift every position.
function trimmed(pcm, size) {
  const extra = pcm.length - size;
  if (extra < -1200 || extra > 1728) throw failed("size_mismatch");
  return extra >= 1152 && pcm.length % 576 === 0 ? pcm.subarray(576) : pcm;
}

// The middle of a head. People sway a little, and nod while they talk.
function headAt(who, seat, t) {
  const { beat } = PEOPLE[who], talk = speaking(who, t) ? 1 : 0;
  return { x: seat.x + seat.k * 5 * Math.sin(t * 0.9 + beat), y: seat.y + seat.k * (2 * Math.sin(t * 1.3 + beat) + talk * 3 * Math.sin(t * 7 + beat)) };
}

/** What the models would report for this clip, in the shape planVideo() reads. */
export function sampleAnalysis() {
  const tracks = SEATS.flatMap((seats, shot) => ["left", "right"].filter(who => seats[who]).map(who => {
    const seat = seats[who], { k } = seat, frames = [];
    for (let i = Math.round(seats.start * FPS); i < Math.round(seats.end * FPS); i += 2) {
      const t = i / FPS, { x, y } = headAt(who, seat, t), eye = dx => ({ x: x + k * (dx + 6 * seat.look), y: y + k * FACE.eyes });
      frames.push({
        t, eyes: [eye(-22), eye(22)], asdScore: speaking(who, t) ? 0.93 : 0.04,
        faceBox: { x: x + k * FACE.left, y: y + k * FACE.top, w: k * (FACE.right - FACE.left), h: k * (FACE.bottom - FACE.top) },
        personBox: { x: x - k * 150, y: y - k * 96, w: k * 300, h: Math.min(HEIGHT, y + k * 400) - y + k * 96 },
      });
    }
    return { id: who + shot, shot, kind: "person", score: 0.98, frames };
  }));
  const vad = Array.from({ length: LENGTH * FPS }, (_, i) => speaking("left", i / FPS) || speaking("right", i / FPS) ? 1 : 0);
  return {
    width: WIDTH, height: HEIGHT, duration: LENGTH, out: { w: 720, h: 1280 }, tracks,
    shots: SEATS.map(({ start, end }, id) => ({ id, start, end })), audio: { hop: 1 / FPS, vad },
    hasAudio: true, hasSound: true, speakerChecked: true,
  };
}

// How loud the speech is around one moment, from 0 to 1.
function loudness(pcm, t) {
  const at = Math.round(t * RATE), from = Math.max(0, at - 480), to = Math.min(pcm.length, at + 480);
  let sum = 0;
  for (let i = from; i < to; i++) sum += pcm[i] * pcm[i];
  return Math.min(1, Math.sqrt(sum / Math.max(1, to - from)) * 6);
}

const shape = (g, color, trace) => { g.fillStyle = color; g.beginPath(); trace(); g.fill(); };
const oval = (g, color, x, y, w, h = w, turn = 0) => shape(g, color, () => g.ellipse(x, y, w, h, turn, 0, 2 * Math.PI));
const slab = (g, color, x, y, w, h, r) => shape(g, color, () => g.roundRect(x, y, w, h, r));
// A brow or a closed mouth: `bend` lifts the ends of a smile, or drops those of a brow.
function curve(g, color, width, x, y, half, bend) {
  Object.assign(g, { strokeStyle: color, lineWidth: width, lineCap: "round" });
  g.beginPath();
  g.moveTo(x - half, y);
  g.quadraticCurveTo(x, y + bend, x + half, y);
  g.stroke();
}

function drawPerson(g, who, seat, t, voice) {
  const { skin, shade, hair, top, fold, bob, beat } = PEOPLE[who], { x, y } = headAt(who, seat, t), look = 6 * seat.look;
  g.save();
  // The shoulders stay put while the head moves.
  g.translate(seat.x, seat.y);
  g.scale(seat.k, seat.k);
  shape(g, top, () => { g.moveTo(-150, 420); g.bezierCurveTo(-158, 190, -118, 132, -34, 112); g.lineTo(34, 112); g.bezierCurveTo(118, 132, 158, 190, 150, 420); });
  shape(g, fold, () => { g.moveTo(-34, 112); g.quadraticCurveTo(0, 168, 34, 112); g.lineTo(46, 116); g.quadraticCurveTo(0, 196, -46, 116); });
  shape(g, shade, () => { g.moveTo(-28, 50); g.lineTo(28, 50); g.lineTo(34, 114); g.quadraticCurveTo(0, 156, -34, 114); });
  g.translate((x - seat.x) / seat.k, (y - seat.y) / seat.k);
  if (bob) slab(g, hair, -76, -94, 152, 182, [76, 76, 34, 34]);
  oval(g, shade, -59, 6, 10, 15);
  oval(g, shade, 59, 6, 10, 15);
  slab(g, skin, FACE.left, -78, 116, 156, [56, 56, 58, 58]);
  if (bob) shape(g, hair, () => { g.moveTo(-64, 6); g.bezierCurveTo(-72, -110, 72, -110, 64, 6); g.bezierCurveTo(56, -34, 30, -48, 8, -52); g.bezierCurveTo(-22, -46, -52, -34, -64, 6); });
  else {
    shape(g, hair, () => { g.moveTo(-61, -8); g.bezierCurveTo(-70, -112, 70, -112, 61, -8); g.bezierCurveTo(56, -46, 40, -54, 0, -54); g.bezierCurveTo(-40, -54, -56, -46, -61, -8); });
    shape(g, hair, () => { g.moveTo(-58, 14); g.bezierCurveTo(-58, 92, 58, 92, 58, 14); g.bezierCurveTo(46, 36, 30, 28, 0, 28); g.bezierCurveTo(-30, 28, -46, 36, -58, 14); });
  }
  const shut = (t + beat) % 3.1 < 0.12;
  for (const dx of [-22, 22]) {
    if (shut) slab(g, shade, dx + look - 9, FACE.eyes, 18, 3, 2);
    else {
      oval(g, "#fff", dx + look * 0.7, FACE.eyes, 10, 8);
      oval(g, "#1d1a1a", dx + look * 1.25, FACE.eyes, 5);
    }
    curve(g, hair, 5, dx + look * 0.7, FACE.eyes - 17 - voice * 4, 12, -6);
  }
  slab(g, shade, look * 1.2 - 4, 4, 8, 20, 4);
  // The mouth is the cue: it opens with the voice.
  if (voice > 0.04) oval(g, "#5c1f22", look * 0.8, 46, 17 - voice * 3, 3 + voice * 13);
  else curve(g, "#5c1f22", 5, look * 0.8, 43, 17, 9);
  if (voice > 0.25) slab(g, "#fff", look * 0.8 - 9, 46 - voice * 10, 18, 4, 2);
  g.restore();
}

// A microphone whose bars follow the voice, so the turn shows with the sound off.
function drawMic(g, x, y, k, color, levels) {
  g.save();
  g.translate(x, y);
  g.scale(k, k);
  slab(g, "#15171c", -5, 0, 10, 130, 4);
  slab(g, "#15171c", -44, 122, 88, 14, 7);
  slab(g, "#23262e", -27, -78, 54, 92, 27);
  levels.forEach((level, i) => slab(g, level > 0.03 ? color : "#59606e", -19 + i * 8.5, -36 - level * 24, 5, 8 + level * 48, 2.5));
  g.restore();
}

function draw(g, pcm, t) {
  const close = t >= CUT, seats = SEATS[+close], wall = g.createLinearGradient(0, 0, WIDTH, HEIGHT);
  wall.addColorStop(0, close ? "#4b3f63" : "#33415c");
  wall.addColorStop(1, close ? "#2b2540" : "#1f2a40");
  g.fillStyle = wall;
  g.fillRect(0, 0, WIDTH, HEIGHT);
  // Panels and shelves, so a move of the crop is easy to see.
  for (let i = 0; i < 9; i++) slab(g, "#ffffff0d", i * 150 + (close ? 40 : 14), 0, 118, HEIGHT, 0);
  if (close) {
    oval(g, "#ffcf7a26", 250, 190, 190);
    oval(g, "#ffcf7a", 250, 190, 62);
    slab(g, "#17131f", 245, 252, 10, 330, 4);
  } else {
    slab(g, "#12192a", 500, 96, 280, 172, 14);
    slab(g, "#f0b84a", 524, 122, 132, 16, 8);
    slab(g, "#8ea0bf", 524, 156, 232, 12, 6);
    slab(g, "#8ea0bf", 524, 182, 190, 12, 6);
    slab(g, "#2f8f83", 524, 216, 74, 26, 13);
    slab(g, "#7a4b2a", 600, 508, 80, 66, 10);
    for (const turn of [-0.8, -0.35, 0.1, 0.55, 1]) oval(g, "#3f9d63", 640 + 52 * turn, 468 - 26 * (1 - Math.abs(turn)), 15, 52, turn * 0.8);
  }
  const voice = who => speaking(who, t) ? loudness(pcm, t) : 0;
  for (const who of ["left", "right"]) if (seats[who]) drawPerson(g, who, seats[who], t, voice(who));
  slab(g, close ? "#3a2618" : "#5b3b24", -20, close ? 660 : 588, WIDTH + 40, 200, 0);
  slab(g, "#ffffff1a", -20, close ? 660 : 588, WIDTH + 40, 6, 0);
  for (const who of ["left", "right"]) {
    const seat = seats[who];
    if (!seat) continue;
    const levels = Array.from({ length: 5 }, (_, i) => { const at = t - (4 - i) * 0.05; return speaking(who, at) ? loudness(pcm, at) : 0; });
    drawMic(g, seat.x + (close ? 235 : 118) * Math.sign(seat.look), close ? 560 : 500, close ? 1.25 : 0.86, who === "left" ? "#58d3c3" : "#ffc861", levels);
  }
}

export async function reframeSampleVideo({ signal, status = () => {} } = {}) {
  const recordings = await Promise.all(Object.values(VOICES).map(async ({ file, size }) => {
    const res = await fetch(assetBase + SPEECH + file, { signal });
    if (!res.ok) throw failed(undefined, res.status);
    const sound = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(await res.arrayBuffer());
    return trimmed(sound.getChannelData(0), size);
  }));
  signal?.throwIfAborted();
  const pcm = sampleTalk({ left: recordings[0], right: recordings[1] });
  // Browsers only write AAC at 44.1 or 48 kHz.
  const mixer = new OfflineAudioContext(1, LENGTH * 48000, 48000), player = mixer.createBufferSource();
  player.buffer = mixer.createBuffer(1, pcm.length, RATE);
  player.buffer.copyToChannel(pcm, 0);
  player.connect(mixer.destination);
  player.start();
  const sound = await mixer.startRendering();
  signal?.throwIfAborted();

  const size = { width: WIDTH, height: HEIGHT }, voice = { numberOfChannels: 1, sampleRate: 48000 };
  const mp4 = await canEncodeVideo("avc", size) && await canEncodeAudio("aac", voice);
  if (!mp4 && !(await canEncodeVideo("vp8", size) && await canEncodeAudio("opus", voice))) throw failed("not_supported");
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) throw failed("out_of_memory");
  const output = new Output({ format: mp4 ? new Mp4OutputFormat() : new WebMOutputFormat(), target: new BufferTarget() });
  try {
    const video = new CanvasSource(canvas, { codec: mp4 ? "avc" : "vp8", bitrate: 3e6, keyFrameInterval: 1 });
    const audio = new AudioBufferSource({ codec: mp4 ? "aac" : "opus", bitrate: 96e3 });
    output.addVideoTrack(video, { frameRate: FPS });
    output.addAudioTrack(audio);
    await output.start();
    const frames = LENGTH * FPS;
    await Promise.all([
      audio.add(sound).then(() => audio.close()),
      (async () => {
        for (let i = 0; i < frames; i++) {
          signal?.throwIfAborted();
          draw(g, pcm, i / FPS);
          await video.add(i / FPS, 1 / FPS);
          if (i % FPS === 0) status("Opening example…", i / frames);
        }
        video.close();
      })(),
    ]);
    signal?.throwIfAborted();
    await output.finalize();
  } catch (error) {
    await output.cancel().catch(() => {});
    throw error;
  } finally {
    canvas.width = canvas.height = 0;
  }
  const file = new File([output.target.buffer], mp4 ? "Sample video.mp4" : "Sample video.webm", { type: mp4 ? "video/mp4" : "video/webm" });
  return Object.assign(file, { _reframeAnalysis: sampleAnalysis() });
}
