// Generates a ~9-second synthetic multi-scene sample video 100% offline in the
// browser for "Try a sample":
//   0–3s: Bright red sneaker on a light studio table (quiet ambient tone)
//   3–6s: Dark coding screen & green growth bar chart (energetic chord burst)
//   6–9s: Sunny golden beach with yellow sun, ocean, and palm tree (warm tone)
// No default exports.
import {
  Output,
  BufferTarget,
  Mp4OutputFormat,
  WebMOutputFormat,
  CanvasSource,
  AudioBufferSource,
  canEncodeVideo,
  canEncodeAudio,
} from "mediabunny";

const WIDTH = 640;
const HEIGHT = 360;
const FPS = 12;
const DURATION_SEC = 9;
const SAMPLE_RATE = 48000;

function drawRedSneakerScene(g, t) {
  // Clean light studio background with subtle floor horizon.
  const bg = g.createLinearGradient(0, 0, 0, HEIGHT);
  bg.addColorStop(0, "#f7f4ee");
  bg.addColorStop(0.68, "#ede7dc");
  bg.addColorStop(1, "#dfd6c7");
  g.fillStyle = bg;
  g.fillRect(0, 0, WIDTH, HEIGHT);

  // Subtle plinth shadow.
  const lift = Math.sin(t * 2.4) * 5;
  g.fillStyle = "rgba(40, 28, 18, 0.16)";
  g.beginPath();
  g.ellipse(WIDTH * 0.5, 294, 178, 22, 0, 0, Math.PI * 2);
  g.fill();

  g.save();
  g.translate(WIDTH * 0.5, 225 + lift);
  g.rotate(-0.08 + Math.sin(t * 1.8) * 0.03);

  // White chunky midsole.
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.roundRect(-162, 16, 326, 42, [16, 22, 14, 16]);
  g.fill();
  g.strokeStyle = "#d5cec2";
  g.lineWidth = 3;
  g.stroke();

  // Rubber outsole strip.
  g.fillStyle = "#262326";
  g.beginPath();
  g.roundRect(-162, 48, 326, 12, [0, 0, 10, 10]);
  g.fill();

  // Bright red sneaker upper.
  g.fillStyle = "#d92626";
  g.beginPath();
  g.moveTo(-152, 22);
  g.lineTo(-148, -68);
  g.quadraticCurveTo(-116, -98, -74, -56);
  g.quadraticCurveTo(-36, -24, 10, -68);
  g.lineTo(54, -22);
  g.quadraticCurveTo(118, -14, 158, 10);
  g.quadraticCurveTo(168, 18, 160, 26);
  g.lineTo(-152, 26);
  g.closePath();
  g.fill();

  // Darker crimson heel overlay.
  g.fillStyle = "#aa1717";
  g.beginPath();
  g.moveTo(-152, 22);
  g.lineTo(-148, -66);
  g.quadraticCurveTo(-110, -78, -94, 22);
  g.closePath();
  g.fill();

  // Crisp white side stripe swoosh.
  g.fillStyle = "#ffffff";
  g.beginPath();
  g.moveTo(-78, -8);
  g.quadraticCurveTo(-12, 14, 88, -12);
  g.quadraticCurveTo(8, 28, -86, 8);
  g.closePath();
  g.fill();

  // White laces across tongue.
  g.strokeStyle = "#ffffff";
  g.lineWidth = 6;
  g.lineCap = "round";
  for (let i = 0; i < 4; i++) {
    const lx = -12 + i * 20;
    const ly = -52 + i * 11;
    g.beginPath();
    g.moveTo(lx - 10, ly - 5);
    g.lineTo(lx + 12, ly + 6);
    g.stroke();
  }

  // Collar highlight.
  g.fillStyle = "#ff5c5c";
  g.beginPath();
  g.roundRect(-142, -74, 42, 12, 6);
  g.fill();

  g.restore();
}

function drawCodeChartScene(g, t) {
  const localT = Math.max(0, t - 3);
  // Dark developer / analytics screen.
  g.fillStyle = "#0e131f";
  g.fillRect(0, 0, WIDTH, HEIGHT);

  // Subtle grid lines.
  g.strokeStyle = "rgba(148, 163, 184, 0.12)";
  g.lineWidth = 1;
  for (let y = 70; y < HEIGHT - 30; y += 44) {
    g.beginPath();
    g.moveTo(36, y);
    g.lineTo(WIDTH - 36, y);
    g.stroke();
  }

  // Window chrome bar.
  g.fillStyle = "#192236";
  g.fillRect(24, 20, WIDTH - 48, 34);
  const dots = ["#ef4444", "#f59e0b", "#22c55e"];
  dots.forEach((color, idx) => {
    g.fillStyle = color;
    g.beginPath();
    g.arc(46 + idx * 18, 37, 5, 0, Math.PI * 2);
    g.fill();
  });

  // Left half: code terminal lines.
  g.fillStyle = "#131b2c";
  g.fillRect(24, 54, 260, HEIGHT - 76);
  const codeLines = [
    ["#60a5fa", 76, 130],
    ["#34d399", 96, 175],
    ["#cbd5e1", 116, 150],
    ["#fbbf24", 136, 195],
    ["#34d399", 156, 120],
    ["#60a5fa", 184, 160],
    ["#cbd5e1", 204, 185],
    ["#a78bfa", 224, 140],
    ["#34d399", 244, 170],
    ["#cbd5e1", 264, 110],
    ["#fbbf24", 292, 165],
  ];
  for (const [color, y, w] of codeLines) {
    g.fillStyle = color;
    g.beginPath();
    g.roundRect(42, y, w, 9, 4);
    g.fill();
  }

  // Right half: bold ascending green bar chart.
  g.fillStyle = "#131b2c";
  g.fillRect(300, 54, 316, HEIGHT - 76);
  const heights = [58, 92, 126, 164, 204, 236];
  const grow = Math.min(1, 0.55 + localT * 0.25);
  heights.forEach((h, i) => {
    const bh = h * grow;
    const bx = 324 + i * 46;
    const by = 320 - bh;
    const grad = g.createLinearGradient(bx, by, bx, 320);
    grad.addColorStop(0, "#4ade80");
    grad.addColorStop(1, "#15803d");
    g.fillStyle = grad;
    g.beginPath();
    g.roundRect(bx, by, 30, bh, [6, 6, 0, 0]);
    g.fill();
  });

  // Glowing upward trend line.
  g.strokeStyle = "#facc15";
  g.lineWidth = 4;
  g.beginPath();
  heights.forEach((h, i) => {
    const x = 339 + i * 46;
    const y = 312 - h * grow;
    if (i === 0) g.moveTo(x, y);
    else g.lineTo(x, y);
  });
  g.stroke();
}

function drawSunnyBeachScene(g, t) {
  const localT = Math.max(0, t - 6);
  // Bright blue summer sky.
  const sky = g.createLinearGradient(0, 0, 0, 220);
  sky.addColorStop(0, "#2589e8");
  sky.addColorStop(1, "#8fd3ff");
  g.fillStyle = sky;
  g.fillRect(0, 0, WIDTH, 220);

  // Radiant golden yellow sun.
  const sunX = 128;
  const sunY = 86;
  const halo = g.createRadialGradient(sunX, sunY, 20, sunX, sunY, 90);
  halo.addColorStop(0, "rgba(255, 238, 128, 0.95)");
  halo.addColorStop(1, "rgba(255, 238, 128, 0)");
  g.fillStyle = halo;
  g.beginPath();
  g.arc(sunX, sunY, 90, 0, Math.PI * 2);
  g.fill();

  g.fillStyle = "#ffe042";
  g.beginPath();
  g.arc(sunX, sunY, 42, 0, Math.PI * 2);
  g.fill();

  // Turquoise ocean with gentle wave bands.
  const sea = g.createLinearGradient(0, 195, 0, 275);
  sea.addColorStop(0, "#0284c7");
  sea.addColorStop(1, "#14b8a6");
  g.fillStyle = sea;
  g.fillRect(0, 195, WIDTH, 85);

  g.strokeStyle = "rgba(255, 255, 255, 0.55)";
  g.lineWidth = 3;
  for (let row = 0; row < 3; row++) {
    const wy = 216 + row * 20;
    const shift = Math.sin(localT * 3 + row) * 14;
    g.beginPath();
    for (let x = -20; x <= WIDTH + 20; x += 40) {
      g.moveTo(x + shift, wy);
      g.quadraticCurveTo(x + 15 + shift, wy - 6, x + 30 + shift, wy);
    }
    g.stroke();
  }

  // Warm sandy beach curve.
  g.fillStyle = "#f2cf8d";
  g.beginPath();
  g.moveTo(0, 268);
  g.quadraticCurveTo(WIDTH * 0.48, 244, WIDTH, 278);
  g.lineTo(WIDTH, HEIGHT);
  g.lineTo(0, HEIGHT);
  g.closePath();
  g.fill();

  // Curved palm tree trunk on the right.
  const sway = Math.sin(localT * 2.2) * 8;
  g.strokeStyle = "#7c4a21";
  g.lineWidth = 22;
  g.lineCap = "round";
  g.beginPath();
  g.moveTo(510, 345);
  g.quadraticCurveTo(474, 210, 442 + sway, 128);
  g.stroke();

  // Palm fronds.
  const topX = 442 + sway;
  const topY = 128;
  const fronds = [
    [-110, -24, -60, -48],
    [-92, 26, -54, -10],
    [98, -32, 54, -52],
    [106, 22, 58, -14],
    [8, -76, 4, -50],
  ];
  g.strokeStyle = "#16a34a";
  g.lineWidth = 14;
  for (const [dx, dy, cx, cy] of fronds) {
    g.beginPath();
    g.moveTo(topX, topY);
    g.quadraticCurveTo(topX + cx, topY + cy, topX + dx, topY + dy);
    g.stroke();
  }
}

function drawFrame(g, t) {
  if (t < 3) drawRedSneakerScene(g, t);
  else if (t < 6) drawCodeChartScene(g, t);
  else drawSunnyBeachScene(g, t);
}

function buildAudioSamples() {
  const totalSamples = DURATION_SEC * SAMPLE_RATE;
  const data = new Float32Array(totalSamples);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / SAMPLE_RATE;
    const edgeFade = Math.min(1, t / 0.12, (DURATION_SEC - t) / 0.12);
    let sample = 0;
    if (t < 3) {
      // Quiet mellow sine chord in scene 1.
      sample = 0.06 * (Math.sin(2 * Math.PI * 261.63 * t) + 0.5 * Math.sin(2 * Math.PI * 329.63 * t));
    } else if (t < 6) {
      // Energetic rhythmic pulse in scene 2 so highlight energy detector fires cleanly.
      const beat = 0.65 + 0.35 * Math.sin(2 * Math.PI * 4 * (t - 3));
      sample = 0.32 * beat * (
        Math.sin(2 * Math.PI * 440 * t) * 0.55 +
        Math.sin(2 * Math.PI * 554.37 * t) * 0.3 +
        Math.sin(2 * Math.PI * 659.25 * t) * 0.25
      );
    } else {
      // Warm moderate chord in scene 3.
      sample = 0.14 * (
        Math.sin(2 * Math.PI * 349.23 * t) * 0.6 +
        Math.sin(2 * Math.PI * 440 * t) * 0.4
      );
    }
    data[i] = Math.max(-0.95, Math.min(0.95, sample * edgeFade));
  }
  return data;
}

async function encodeViaMediaRecorder(canvas, signal) {
  if (typeof canvas.captureStream !== "function" || typeof MediaRecorder === "undefined") {
    throw Object.assign(new Error("Could not create sample video in this browser."), { code: "not_supported" });
  }
  const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp8")
    ? "video/webm;codecs=vp8"
    : MediaRecorder.isTypeSupported("video/webm")
      ? "video/webm"
      : "";
  const stream = canvas.captureStream(FPS);
  const chunks = [];
  const recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
  recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };

  const done = new Promise((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = (e) => reject(e.error || new Error("Sample recording failed"));
  });

  const g = canvas.getContext("2d", { alpha: false });
  const frameMs = Math.round(1000 / FPS);
  try {
    recorder.start();
    const totalFrames = DURATION_SEC * FPS;
    for (let i = 0; i < totalFrames; i++) {
      signal?.throwIfAborted();
      drawFrame(g, i / FPS);
      await new Promise((resolve, reject) => {
        const onAbort = () => {
          clearTimeout(timer);
          reject(signal.reason || Object.assign(new Error("Cancelled"), { name: "AbortError" }));
        };
        const timer = setTimeout(() => {
          signal?.removeEventListener("abort", onAbort);
          resolve();
        }, frameMs);
        signal?.addEventListener("abort", onAbort, { once: true });
      });
    }
    if (recorder.state !== "inactive") recorder.stop();
    await done;
    signal?.throwIfAborted();
    const blob = new Blob(chunks, { type: "video/webm" });
    return new File([blob], "Sample video.webm", { type: "video/webm" });
  } finally {
    try {
      if (recorder.state !== "inactive") recorder.stop();
    } catch {}
    stream.getTracks().forEach((tr) => {
      try { tr.stop(); } catch {}
    });
  }
}

export async function findMomentsSample(ctx = {}) {
  const file = await encodeSample(ctx);
  return Object.assign(file, { _momentsSample: true });
}

async function encodeSample(ctx) {
  const { signal, status = () => {} } = ctx;
  signal?.throwIfAborted();
  status("Opening sample…", 0);

  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const g = canvas.getContext("2d", { alpha: false });
  if (!g) {
    throw Object.assign(new Error("Could not allocate canvas memory."), { code: "out_of_memory" });
  }

  try {
    const videoConfig = { width: WIDTH, height: HEIGHT };
    const audioConfig = { numberOfChannels: 1, sampleRate: SAMPLE_RATE };
    let useMp4 = false;
    let useWebM = false;
    try {
      useMp4 = (await canEncodeVideo("avc", videoConfig)) && (await canEncodeAudio("aac", audioConfig));
      if (!useMp4) {
        useWebM = (await canEncodeVideo("vp8", videoConfig)) && (await canEncodeAudio("opus", audioConfig));
      }
    } catch {
      useMp4 = false;
      useWebM = false;
    }

    if (!useMp4 && !useWebM) {
      return await encodeViaMediaRecorder(canvas, signal);
    }

    const pcm = buildAudioSamples();
    const audioBuffer = new AudioBuffer({ length: pcm.length, numberOfChannels: 1, sampleRate: SAMPLE_RATE });
    audioBuffer.copyToChannel(pcm, 0);

    const output = new Output({
      format: useMp4 ? new Mp4OutputFormat() : new WebMOutputFormat(),
      target: new BufferTarget(),
    });
    try {
      const videoTrack = new CanvasSource(canvas, {
        codec: useMp4 ? "avc" : "vp8",
        bitrate: 1.4e6,
        keyFrameInterval: 1,
      });
      const audioTrack = new AudioBufferSource({
        codec: useMp4 ? "aac" : "opus",
        bitrate: 96e3,
      });
      output.addVideoTrack(videoTrack, { frameRate: FPS });
      output.addAudioTrack(audioTrack);
      await output.start();

      const totalFrames = DURATION_SEC * FPS;
      await Promise.all([
        audioTrack.add(audioBuffer).then(() => audioTrack.close()),
        (async () => {
          for (let i = 0; i < totalFrames; i++) {
            signal?.throwIfAborted();
            drawFrame(g, i / FPS);
            await videoTrack.add(i / FPS, 1 / FPS);
            if (i % FPS === 0) status("Opening sample…", i / totalFrames);
          }
          videoTrack.close();
        })(),
      ]);

      signal?.throwIfAborted();
      await output.finalize();
    } catch (error) {
      await output.cancel().catch(() => {});
      throw error;
    }

    const mime = useMp4 ? "video/mp4" : "video/webm";
    const name = useMp4 ? "Sample video.mp4" : "Sample video.webm";
    return new File([output.target.buffer], name, { type: mime });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}
