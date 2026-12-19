import { modelBytes } from "./cached-model.js";
import { verifiedImport } from "./verified-import.js";
import { el, button, line, save } from "./controls.js";
import { raster } from "./local-vision.js";
import * as vision from "./local-vision.js";
import { modelTimer, reportError } from "../ui/metrics.js";
import { modelLabels } from "../telemetry/vocab.js";

const REPORTED = Symbol.for("td.reported");

// Report the original error once at the stage it failed, unless the person
// cancelled. Callers keep throwing their own message.
function failed(ctx, stage, err) {
  try {
    if (ctx?.signal?.aborted || err?.name === "AbortError") return;
    // Skip what decoding or encoding already reported, and mark the error so
    // the run handler in studio.js does not report it again as "run".
    const known = !!err && typeof err === "object" && (err[REPORTED] || vision.alreadyReported?.(err));
    try {
      if (err && typeof err === "object" && !err[REPORTED]) Object.defineProperty(err, REPORTED, { value: true });
    } catch {}
    if (!known) reportError(stage, err, { tool: ctx?.tool?.id });
  } catch {}
}

// Name a plain button for the shared click listener (src/ui/interaction.js).
function tag(node, id) {
  try {
    node.setAttribute("data-td-control", id);
  } catch {}
  return node;
}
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
function waitFor(video, event, signal, action, ctx) {
  return new Promise((resolve, reject) => {
    const end = (e) => {
      clearTimeout(timer);
      video.onseeked = video.onloadeddata = video.onerror = null;
      signal.removeEventListener("abort", end);
      if (e.type === event) return resolve();
      // Keep the browser's own media error (or the timeout) before the
      // friendly message replaces it.
      if (e.type === "error") failed(ctx, "input_decode", video.error || e);
      else if (!signal.aborted) failed(ctx, "input_decode", new DOMException("The clip did not respond.", "TimeoutError"));
      reject(Error("Could not decode the clip. Try an MP4 or a photo."));
    };
    const timer = setTimeout(() => end({}), 12000);
    signal.addEventListener("abort", end, { once: true });
    video["on" + event] = video.onerror = end;
    action();
  });
}
// Face Landmarker load, timed by stage: runtime and model fetch, then session.
async function landmarker(ctx) {
  // MediaPipe's float16 Face Landmarker task file, byte for byte.
  const timer = modelTimer("vision", { backend: "wasm",
    ...modelLabels("litert-community/MediaPipe-FaceLandmarker", "fp16", "@mediapipe/tasks-vision@0.10.21") });
  timer.mark("start", { tool: ctx.tool?.id });
  let stage = "model_fetch";
  try {
    timer.mark("fetch_start");
    const cdn = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/";
    const { FilesetResolver, FaceLandmarker } = await import(cdn + "vision_bundle.mjs");
    const wasm = await FilesetResolver.forVisionTasks(cdn + "wasm");
    ctx.signal.throwIfAborted();
    const modelAssetPath =
      "https://huggingface.co/litert-community/MediaPipe-FaceLandmarker/resolve/cfb66f449dc5cb9f8dada3d52174d4cdae1c9ef1/face_landmarker.task";
    const modelAssetBuffer = await modelBytes(modelAssetPath,
      "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff", 3758596, ctx.signal);
    timer.mark("fetch_done", { bytes_mb: 4 });
    stage = "model_session";
    const face = await FaceLandmarker.createFromOptions(wasm, {
      baseOptions: { modelAssetBuffer },
      outputFaceBlendshapes: true,
      numFaces: 1,
    });
    timer.mark("session_created");
    timer.done();
    return { face, timer };
  } catch (err) {
    if (ctx.signal.aborted || err?.name === "AbortError") timer.mark("cancelled");
    else timer.fail(err, stage, { tool: ctx.tool?.id });
    throw err;
  }
}
async function expressions(ctx, file) {
  const { face, timer } = await landmarker(ctx);
  const video = el("video");
  let stage = "input_decode", src, c;
  try {
    ctx.signal.throwIfAborted();
    const movie = file.type.startsWith("video/") || /\.(mov|mp4|webm)$/i.test(file.name);
    if (movie) {
      video.muted = video.playsInline = true;
      video.preload = "auto";
      await waitFor(video, "loadeddata", ctx.signal, () => (video.src = ctx.url(file)), ctx);
      if (!Number.isFinite(video.duration) || video.duration <= 0)
        throw Object.assign(Error("Choose a saved clip with a known duration."), { code: "bad_format" });
      src = video;
    } else src = await raster(file);
    const w = movie ? src.videoWidth : src.width,
      h = movie ? src.videoHeight : src.height;
    if (!(w > 0 && h > 0))
      throw Object.assign(Error(movie ? "This clip has no picture. Choose a clip with video." : "This image has no usable dimensions."), { code: "bad_format" });
    c = el("canvas");
    const scale = Math.min(1, 640 / Math.max(w, h));
    c.width = Math.max(1, Math.round(w * scale));
    c.height = Math.max(1, Math.round(h * scale));
    const seq = [];
    for (let i = 0; i < (movie ? 24 : 1); i++) {
      ctx.status("Reading your expression…", i / 24);
      if (i)
        await waitFor(
          video,
          "seeked",
          ctx.signal,
          () => (video.currentTime = (i * Math.min(2, video.duration)) / 24),
          ctx,
        );
      ctx.signal.throwIfAborted();
      c.getContext("2d").drawImage(src, 0, 0, c.width, c.height);
      stage = "model_infer";
      const scores = face.detect(c).faceBlendshapes[0]?.categories;
      if (!i) timer.mark("first_infer");
      stage = "input_decode";
      if (scores) seq.push(Object.fromEntries(scores.map((s) => [s.categoryName, s.score])));
      else seq.push(null);
    }
    ctx.measure?.("expression_frames", seq.length, seq.filter(s => !s).length);
    const first = seq.find(Boolean);
    stage = "run";
    if (!first) throw Object.assign(Error("No face found. Try a brighter, front-facing selfie."), { code: "empty_input" });
    let last = first;
    return seq.map((s) => (last = s || last));
  } catch (err) {
    // waitFor already reported the media error behind its own message.
    if (!/^Could not decode the clip/.test(err?.message)) failed(ctx, stage, err);
    throw err;
  } finally {
    face.close();
    vision.release(c);
    if (src !== video) vision.release(src);
    video.removeAttribute("src");
    video.load();
  }
}
// Encode the 24 drawn frames. Only the drawing enters the GIF.
async function drawGif(ctx, seq) {
  const url = "https://cdn.jsdelivr.net/npm/gifenc@1.0.3/dist/gifenc.esm.js";
  const { GIFEncoder, quantize, applyPalette } = await verifiedImport(url,
    "217761244379253ba5815510d3048a4fb1f4c4dbe9fb51a5cfbfe26f34eec093");
  const gif = GIFEncoder(),
    c = el("canvas");
  try {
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
    return new Blob([gif.bytes()], { type: "image/gif" });
  } finally {
    vision.release(c);
  }
}
export async function sticker(ctx, file, example) {
  ctx.status(example ? "Preparing a sample…" : "Loading Face Landmarker…");
  const seq = example
    ? [{ mouthSmileLeft: 0.94, mouthSmileRight: 0.85, jawOpen: 0.56, eyeBlinkLeft: 1 }]
    : await expressions(ctx, file);
  let blob;
  try {
    blob = await drawGif(ctx, seq);
  } catch (err) {
    failed(ctx, "output", err);
    throw err;
  }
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
    line(saveGif(ctx, blob)),
  );
}
function saveGif(ctx, blob) {
  const node = button("Save GIF", () => {
    try {
      const saved = save(blob, "dumpling.gif");
      saved?.catch?.((err) => failed(ctx, "export", err));
      return saved;
    } catch (err) {
      failed(ctx, "export", err);
      throw err;
    }
  }, true);
  tag(node, "photos.sticker_save_gif");
  return node;
}
