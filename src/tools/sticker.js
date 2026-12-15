import { el, button, line, save } from "./controls.js";
import { raster } from "./local-vision.js";

const TWO_PI = 2 * Math.PI;
let bodyPath, creasePath;

function oval(g, x, y, w, h, color) {
  g.fillStyle = color;
  g.beginPath();
  g.ellipse(x, y, w, h, 0, 0, TWO_PI);
  g.fill();
}

function initPaths() {
  if (bodyPath || typeof Path2D !== "function") return;
  bodyPath = new Path2D();
  bodyPath.moveTo(-100, 25);
  bodyPath.bezierCurveTo(-100, -23, -43, -36, -24, -74);
  bodyPath.quadraticCurveTo(-13, -94, 2, -79);
  bodyPath.quadraticCurveTo(26, -92, 34, -63);
  bodyPath.bezierCurveTo(53, -32, 100, -23, 100, 25);
  bodyPath.bezierCurveTo(100, 91, -100, 91, -100, 25);
  creasePath = new Path2D();
  for (let k = -1; k <= 1; k++) {
    creasePath.moveTo(k * 16, -65);
    creasePath.quadraticCurveTo(k * 20, -49, k * 39, -30);
  }
}

// Render an original sticker from expression coefficients. No source image
// pixels enter the GIF or the output preview.
function frame(g, s, i) {
  initPaths();
  const t = (i * Math.PI) / 12;
  g.fillStyle = "#f35426";
  g.fillRect(0, 0, 256, 256);
  g.save();
  g.translate(128, 133 + 5 * Math.cos(t));
  g.rotate(0.07 * Math.sin(t));
  oval(g, 0, 74, 86, 10, "#c73b19");
  g.lineCap = g.lineJoin = "round";
  g.lineWidth = 5;
  g.fillStyle = "#fff3d3";
  g.strokeStyle = "#482419";
  if (bodyPath) {
    g.fill(bodyPath);
    g.stroke(bodyPath);
    g.strokeStyle = "#dcaa73";
    g.stroke(creasePath);
  } else {
    g.beginPath();
    g.moveTo(-100, 25);
    g.bezierCurveTo(-100, -23, -43, -36, -24, -74);
    g.quadraticCurveTo(-13, -94, 2, -79);
    g.quadraticCurveTo(26, -92, 34, -63);
    g.bezierCurveTo(53, -32, 100, -23, 100, 25);
    g.bezierCurveTo(100, 91, -100, 91, -100, 25);
    g.fill();
    g.stroke();
    g.strokeStyle = "#dcaa73";
    for (let k = -1; k <= 1; k++) {
      g.beginPath();
      g.moveTo(k * 16, -65);
      g.quadraticCurveTo(k * 20, -49, k * 39, -30);
      g.stroke();
    }
  }
  const smile = (s.mouthSmileLeft + s.mouthSmileRight) / 2 || 0;
  for (let k = -1; k <= 1; k += 2) {
    const blink = k === -1 ? s.eyeBlinkRight : s.eyeBlinkLeft;
    oval(g, k * 58, 29, 15, 8, "#ffb599");
    oval(g, k * 39, 9, 8, Math.max(2, 13 - 14 * (blink || 0)), "#38211a");
    if (!(blink > 0.5)) oval(g, k * 39 - 2, 5, 2, 3, "#fff");
  }
  g.strokeStyle = "#38211a";
  g.fillStyle = "#9f392d";
  g.beginPath();
  const width = 12 + smile * 16;
  const mouthY = 28 - 10 * smile;
  const mouthCtrlY = 32 + 6 * smile;
  g.moveTo(-width, mouthY);
  g.quadraticCurveTo(0, mouthCtrlY, width, mouthY);
  g.quadraticCurveTo(0, mouthCtrlY + Math.min(40, (s.jawOpen || 0) * 65), -width, mouthY);
  g.fill();
  g.stroke();
  g.restore();
}
function waitFor(video, event, signal, action) {
  return new Promise((resolve, reject) => {
    const end = (e) => {
      clearTimeout(timer);
      video.onseeked = video.onloadeddata = video.onerror = null;
      signal.removeEventListener("abort", end);
      if (e.type === event) resolve();
      else reject(Error("Could not decode the clip. Try an MP4 or a photo."));
    };
    const timer = setTimeout(() => end({}), 12000);
    signal.addEventListener("abort", end, { once: true });
    video["on" + event] = video.onerror = end;
    action();
  });
}
async function expressions(ctx, file) {
  const cdn = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/";
  const { FilesetResolver, FaceLandmarker } = await import(cdn + "vision_bundle.mjs");
  const wasm = await FilesetResolver.forVisionTasks(cdn + "wasm");
  ctx.signal.throwIfAborted();
  const modelAssetPath =
    "https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/resolve/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/face_landmarker.task";
  const face = await FaceLandmarker.createFromOptions(wasm, {
    baseOptions: { modelAssetPath },
    outputFaceBlendshapes: true,
    numFaces: 1,
  });
  const video = el("video");
  let src, c, movie = false;
  try {
    ctx.signal.throwIfAborted();
    movie = file.type.startsWith("video/") || /\.(mov|mp4|webm)$/i.test(file.name);
    if (movie) {
      video.muted = video.playsInline = true;
      video.preload = "auto";
      await waitFor(video, "loadeddata", ctx.signal, () => (video.src = ctx.url(file)));
      if (!Number.isFinite(video.duration) || video.duration <= 0)
        throw Error("Choose a saved clip with a known duration.");
      src = video;
    } else src = await raster(file);
    c = el("canvas");
    const w = src.videoWidth || src.width,
      h = src.videoHeight || src.height;
    const scale = Math.min(1, 640 / Math.max(w, h));
    c.width = w * scale;
    c.height = h * scale;
    const cg = c.getContext("2d");
    const seq = [];
    const frames = movie ? 24 : 1;
    const step = movie ? Math.min(2, video.duration) / 24 : 0;
    for (let i = 0; i < frames; i++) {
      ctx.status("Reading your expression…", i / 24);
      if (i) await waitFor(video, "seeked", ctx.signal, () => (video.currentTime = i * step));
      ctx.signal.throwIfAborted();
      cg.drawImage(src, 0, 0, c.width, c.height);
      const scores = face.detect(c).faceBlendshapes[0]?.categories;
      if (scores) {
        let mouthSmileLeft = 0,
          mouthSmileRight = 0,
          eyeBlinkLeft = 0,
          eyeBlinkRight = 0,
          jawOpen = 0;
        for (let j = 0; j < scores.length; j++) {
          const cat = scores[j];
          switch (cat.categoryName) {
            case "mouthSmileLeft":
              mouthSmileLeft = cat.score;
              break;
            case "mouthSmileRight":
              mouthSmileRight = cat.score;
              break;
            case "eyeBlinkLeft":
              eyeBlinkLeft = cat.score;
              break;
            case "eyeBlinkRight":
              eyeBlinkRight = cat.score;
              break;
            case "jawOpen":
              jawOpen = cat.score;
              break;
          }
        }
        seq.push({ mouthSmileLeft, mouthSmileRight, eyeBlinkLeft, eyeBlinkRight, jawOpen });
      } else seq.push(null);
    }
    let missing = 0;
    let first = null;
    for (let i = 0; i < seq.length; i++) {
      if (seq[i]) {
        if (!first) first = seq[i];
      } else missing++;
    }
    ctx.measure?.("expression_frames", seq.length, missing);
    if (!first) throw Error("No face found. Try a brighter, front-facing selfie.");
    let last = first;
    for (let i = 0; i < seq.length; i++) seq[i] = last = seq[i] || last;
    return seq;
  } finally {
    face.close();
    if (c) c.width = c.height = 0;
    if (!movie && src) src.width = src.height = 0;
    video.removeAttribute("src");
    video.load();
  }
}
export async function sticker(ctx, file, example) {
  ctx.status(example ? "Preparing a sample…" : "Loading Face Landmarker…");
  const url = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/dist/gifenc.esm.js";
  const gifencPromise = import(url);
  gifencPromise.catch(() => {});
  const seq = example
    ? [{ mouthSmileLeft: 0.94, mouthSmileRight: 0.85, jawOpen: 0.56, eyeBlinkLeft: 1 }]
    : await expressions(ctx, file);
  const { GIFEncoder, quantize, applyPalette } = await gifencPromise;
  const gif = GIFEncoder(),
    c = el("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d", { willReadFrequently: true });
  const s0 = seq[0];
  const s0SmileL = s0.mouthSmileLeft || 0,
    s0SmileR = s0.mouthSmileRight || 0,
    s0BlinkL = s0.eyeBlinkLeft || 0,
    s0BlinkR = s0.eyeBlinkRight || 0,
    s0Jaw = s0.jawOpen || 0;
  const scaled = {
    mouthSmileLeft: 0,
    mouthSmileRight: 0,
    eyeBlinkLeft: 0,
    eyeBlinkRight: 0,
    jawOpen: 0,
  };
  let lastYield = performance.now();
  try {
    for (let i = 0; i < 24; i++) {
      ctx.status("Drawing frame " + (i + 1) + " of 24", i / 24);
      let s = seq[i];
      if (!s) {
        const w = Math.sin((i * Math.PI) / 24);
        const f = w * w;
        scaled.mouthSmileLeft = s0SmileL * f;
        scaled.mouthSmileRight = s0SmileR * f;
        scaled.eyeBlinkLeft = s0BlinkL * f;
        scaled.eyeBlinkRight = s0BlinkR * f;
        scaled.jawOpen = s0Jaw * f;
        s = scaled;
      }
      frame(g, s, i);
      const rgba = g.getImageData(0, 0, 256, 256).data;
      const palette = quantize(rgba, 64);
      gif.writeFrame(applyPalette(rgba, palette), 256, 256, { palette, delay: i % 3 ? 80 : 90, repeat: 0 });
      if (i < 23 && performance.now() - lastYield >= 16) {
        await new Promise((r) => setTimeout(r, 0));
        lastYield = performance.now();
      }
    }
    gif.finish();
  } finally {
    c.width = c.height = 0;
  }
  const blob = new Blob([gif.bytes()], { type: "image/gif" });
  ctx.measure?.("sticker_output", 1, blob.size > 6 ? 0 : 1);
  const preview = el("img", "photo-preview dumpling");
  preview.alt = "Animated dumpling reaction";
  preview.src = ctx.url(blob);
  ctx.show(
    preview,
    el(
      "small",
      "note",
      example
        ? "Sample wink · Choose Start over to try your own face."
        : "Only the drawing goes into your sticker.",
    ),
    line(button("Save GIF", () => save(blob, "dumpling.gif"), true)),
  );
}
