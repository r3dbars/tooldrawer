import { modelBytes } from "./cached-model.js";
import { el, button, line, save } from "./controls.js";
import { raster } from "./local-vision.js";

// Render an original sticker from expression coefficients. No source image
// pixels enter the GIF or the output preview.
function frame(g, s, i) {
  const t = (i * Math.PI) / 12;
  g.fillStyle = "#f35426";
  g.fillRect(0, 0, 256, 256);
  g.save();
  g.translate(128, 133 + 5 * Math.cos(t));
  g.rotate(0.07 * Math.sin(t));
  function oval(x, y, w, h, color) {
    g.fillStyle = color;
    g.beginPath();
    g.ellipse(x, y, w, h, 0, 0, 2 * Math.PI);
    g.fill();
  }
  oval(0, 74, 86, 10, "#c73b19");
  g.lineCap = g.lineJoin = "round";
  g.lineWidth = 5;
  g.fillStyle = "#fff3d3";
  g.strokeStyle = "#482419";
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
  for (const k of [-1, 0, 1]) {
    g.beginPath();
    g.moveTo(k * 16, -65);
    g.quadraticCurveTo(k * 20, -49, k * 39, -30);
    g.stroke();
  }
  const smile = (s.mouthSmileLeft + s.mouthSmileRight) / 2 || 0;
  for (const k of [-1, 1]) {
    const blink = k === -1 ? s.eyeBlinkRight : s.eyeBlinkLeft;
    oval(k * 58, 29, 15, 8, "#ffb599");
    oval(k * 39, 9, 8, Math.max(2, 13 - 14 * (blink || 0)), "#38211a");
    if (!(blink > 0.5)) oval(k * 39 - 2, 5, 2, 3, "#fff");
  }
  g.strokeStyle = "#38211a";
  g.fillStyle = "#9f392d";
  g.beginPath();
  const width = 12 + smile * 16;
  g.moveTo(-width, 28 - 10 * smile);
  g.quadraticCurveTo(0, 32 + 6 * smile, width, 28 - 10 * smile);
  g.quadraticCurveTo(0, 32 + 6 * smile + Math.min(40, (s.jawOpen || 0) * 65), -width, 28 - 10 * smile);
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
    baseOptions: { modelAssetBuffer: await modelBytes(modelAssetPath,
      "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff", 3758596, ctx.signal) },
    outputFaceBlendshapes: true,
    numFaces: 1,
  });
  const video = el("video");
  try {
    ctx.signal.throwIfAborted();
    const movie = file.type.startsWith("video/") || /\.(mov|mp4|webm)$/i.test(file.name);
    let src;
    if (movie) {
      video.muted = video.playsInline = true;
      video.preload = "auto";
      await waitFor(video, "loadeddata", ctx.signal, () => (video.src = ctx.url(file)));
      if (!Number.isFinite(video.duration) || video.duration <= 0)
        throw Error("Choose a saved clip with a known duration.");
      src = video;
    } else src = await raster(file);
    const c = el("canvas"),
      w = src.videoWidth || src.width,
      h = src.videoHeight || src.height;
    const scale = Math.min(1, 640 / Math.max(w, h));
    c.width = w * scale;
    c.height = h * scale;
    const seq = [];
    for (let i = 0; i < (movie ? 24 : 1); i++) {
      ctx.status("Reading your expression…", i / 24);
      if (i)
        await waitFor(
          video,
          "seeked",
          ctx.signal,
          () => (video.currentTime = (i * Math.min(2, video.duration)) / 24),
        );
      ctx.signal.throwIfAborted();
      c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
      const scores = face.detect(c).faceBlendshapes[0]?.categories;
      if (scores) seq.push(Object.fromEntries(scores.map((s) => [s.categoryName, s.score])));
      else seq.push(null);
    }
    ctx.measure?.("expression_frames", seq.length, seq.filter(s => !s).length);
    const first = seq.find(Boolean);
    if (!first) throw Error("No face found. Try a brighter, front-facing selfie.");
    let last = first;
    return seq.map((s) => (last = s || last));
  } finally {
    face.close();
    video.removeAttribute("src");
    video.load();
  }
}
export async function sticker(ctx, file, example) {
  ctx.status(example ? "Preparing a sample…" : "Loading Face Landmarker…");
  const seq = example
    ? [{ mouthSmileLeft: 0.94, mouthSmileRight: 0.85, jawOpen: 0.56, eyeBlinkLeft: 1 }]
    : await expressions(ctx, file);
  const url = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/dist/gifenc.esm.js";
  const { GIFEncoder, quantize, applyPalette } = await import(url);
  const gif = GIFEncoder(),
    c = el("canvas");
  c.width = c.height = 256;
  const g = c.getContext("2d", { willReadFrequently: true });
  for (let i = 0; i < 24; i++) {
    ctx.status("Drawing frame " + (i + 1) + " of 24", i / 24);
    const s =
      seq[i] ||
      Object.fromEntries(
        Object.entries(seq[0]).map(([key, v]) => [key, v * Math.sin((i * Math.PI) / 24) ** 2]),
      );
    frame(g, s, i);
    const rgba = g.getImageData(0, 0, 256, 256).data;
    const palette = quantize(rgba, 64);
    gif.writeFrame(applyPalette(rgba, palette), 256, 256, { palette, delay: i % 3 ? 80 : 90, repeat: 0 });
    await new Promise((r) => setTimeout(r, 0));
  }
  gif.finish();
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
