import { el, button, line, save, scrollSafe } from "./controls.js";
import { raster, png } from "./local-vision.js";
import * as vision from "./local-vision.js";
import { infer, upscaleBackend } from "./inference.js";
import { lumaDiff, applyDetail, blendColors, traceThreshold, TRACE_DETAIL, UPSCALE_DETAIL, ENHANCE_DETAIL } from "./photo-detail.js";
import { noteBackend } from "../telemetry/capabilities.js";
import { control, reportError } from "../ui/metrics.js";

const REPORTED = Symbol.for("td.reported");

const LE = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;
const GRAY32 = new Uint32Array(256);
for (let i = 0; i < 256; i++) GRAY32[i] = 0xff000000 | (i << 16) | (i << 8) | i;

function canvas(w, h) {
  const c = el("canvas", "photo-preview");
  c.width = w;
  c.height = h;
  return c;
}
// Telemetry is best effort: fixed control IDs and error shapes only, never
// file names, pixels or sizes a person chose beyond plain dimensions.
const toolId = (ctx) => ctx?.tool?.id;
function tap(ctx, id, data) {
  try {
    control(id, { tool: toolId(ctx), ...data });
  } catch {}
}
// Report the original error once at the stage it failed, unless the person
// cancelled. The caller rethrows so the visible message stays the same.
function failed(ctx, stage, err) {
  try {
    if (ctx?.signal?.aborted || err?.name === "AbortError") return;
    // Skip what decoding or encoding already reported, and mark the error so
    // the run handler in studio.js does not report it again as "run".
    const known = !!err && typeof err === "object" && (err[REPORTED] || vision.alreadyReported?.(err));
    try {
      if (err && typeof err === "object" && !err[REPORTED]) Object.defineProperty(err, REPORTED, { value: true });
    } catch {}
    if (!known) reportError(stage, err, { tool: toolId(ctx) });
  } catch {}
}
// Name a plain button for the shared click listener (src/ui/interaction.js).
function tag(node, id) {
  try {
    node.setAttribute("data-td-control", id);
  } catch {}
  return node;
}
// One control event per committed slider change; a pointer gesture carries
// drag and its duration.
function range(label, min, max, value, oninput, ctx, id) {
  const wrap = el("label", "photo-range", label);
  const field = el("input");
  field.type = "range";
  Object.assign(field, { min, max, value, oninput });
  scrollSafe(field);
  if (id) {
    let down = 0;
    const now = () => globalThis.performance?.now?.() ?? Date.now();
    field.addEventListener("pointerdown", () => (down = now()));
    field.addEventListener("change", () => {
      const val = Number(field.value);
      const data = { index: Number.isFinite(val) ? val : value };
      if (down) Object.assign(data, { drag: true, drag_ms: now() - down });
      down = 0;
      tap(ctx, id, data);
    });
  }
  wrap.append(field);
  return { wrap, field };
}
function context2d(c, opts) {
  const g = c?.getContext?.("2d", opts);
  if (!g) {
    throw Object.assign(new Error("Could not allocate image memory. Try a smaller photo."), { code: "out_of_memory" });
  }
  return g;
}
function pixels(c) {
  if (!c || !(c.width > 0 && c.height > 0)) {
    throw Object.assign(new Error("Image is no longer available. Open the photo again."), { code: "invalid_state" });
  }
  const img = context2d(c, { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);
  if (!img?.data) {
    throw Object.assign(new Error("Could not allocate image memory. Try a smaller photo."), { code: "out_of_memory" });
  }
  return img;
}
function fit(original, max, multiple = 1) {
  if (!original || !(original.width > 0 && original.height > 0)) {
    throw Object.assign(new Error("This image has no usable dimensions."), { code: "bad_format" });
  }
  const scale = Math.min(1, max / Math.max(original.width, original.height));
  const size = (n) => multiple * Math.max(1, Math.round((n * scale) / multiple));
  const photo = canvas(size(original.width), size(original.height));
  try {
    context2d(photo, { willReadFrequently: true }).drawImage(original, 0, 0, photo.width, photo.height);
    return photo;
  } catch (err) {
    photo.width = photo.height = 0;
    throw err;
  }
}
function download(ctx, c, name, id, isDisposed) {
  const node = button(
    "Save PNG",
    () =>
      ctx.run(async (job) => {
        try {
          if (isDisposed?.() || !c || !(c.width > 0 && c.height > 0)) {
            throw Object.assign(new Error("Image is no longer available. Open the photo again."), { code: "invalid_state" });
          }
          const file = await png(c);
          job.signal.throwIfAborted();
          await save(file, name + ".png");
        } catch (err) {
          failed(job, "export", err);
          throw err;
        }
      }),
    true,
  );
  tag(node, id);
  return node;
}
export async function trace(ctx, file) {
  let stage = "input_decode";
  try {
    await traceSheet(ctx, file, (next) => (stage = next));
  } catch (err) {
    failed(ctx, stage, err);
    throw err;
  }
}
async function traceSheet(ctx, file, step) {
  if (!file) throw Object.assign(new Error("Choose a photo to trace."), { code: "empty_input" });
  ctx.signal?.throwIfAborted?.();
  const original = await raster(file, true);
  let photo, outline;
  try {
    try {
      ctx.signal?.throwIfAborted?.();
      photo = fit(original, 512, 8);
    } finally {
      vision.release(original);
    }
    const { width, height } = photo;
    step("model_infer");
    const edges = await infer(ctx, "trace", { width, height, rgb: pixels(photo).data });
    ctx.signal?.throwIfAborted?.();
    step("output");
    const expected = width * height;
    if (!edges || typeof edges.length !== "number" || edges.length < expected) {
      throw Object.assign(new Error("Could not generate an outline for this photo. Try again."), {
        code: "inference_failed",
      });
    }
    const n = expected;
    let hasEdge = false;
    for (let i = 0; i < n; i++) {
      if (edges[i] > 0.53) {
        hasEdge = true;
        break;
      }
    }
    ctx.measure?.("trace_blank_outline", 1, hasEdge ? 0 : 1);
    outline = canvas(width, height);
    const g = context2d(outline, { willReadFrequently: true });
    const paper = g.createImageData(width, height);
    const data = paper?.data;
    if (!data || data.length < n * 4) {
      throw Object.assign(new Error("Could not allocate image memory. Try a smaller photo."), { code: "out_of_memory" });
    }
    const u32 =
      LE && data.buffer instanceof ArrayBuffer && (data.byteOffset & 3) === 0 && data.byteLength >= n * 4
        ? new Uint32Array(data.buffer, data.byteOffset, n)
        : null;
    const clampByte = new Uint8ClampedArray(1);
    // Detail slider max (95) gives threshold = 0.29; bucket pixels above that floor once
    // so draw() writes white/full-ink bands branchlessly without scanning white background.
    const minThreshold = 0.29,
      buckets = 64,
      bucketScale = 62 / (1.06 - minThreshold);
    let activeCount = 0;
    for (let i = 0; i < n; i++) if (!(edges[i] <= minThreshold)) activeCount++;
    let bIdx = null,
      bVal = null,
      bStarts = null;
    if (u32 && activeCount < (n * 3) >> 2) {
      const counts = new Int32Array(buckets);
      for (let i = 0; i < n; i++) {
        const v = edges[i];
        if (v <= minThreshold) continue;
        let b = 63;
        if (v === v) {
          const raw = Math.floor((v - minThreshold) * bucketScale);
          if (raw >= 0 && raw < 63) b = raw;
        }
        counts[b]++;
      }
      bStarts = new Int32Array(buckets + 1);
      for (let b = 0; b < buckets; b++) bStarts[b + 1] = bStarts[b] + counts[b];
      bIdx = new Int32Array(activeCount);
      bVal = new Float32Array(activeCount);
      const cursor = new Int32Array(bStarts.subarray(0, buckets));
      for (let i = 0; i < n; i++) {
        const v = edges[i];
        if (v <= minThreshold) continue;
        let b = 63;
        if (v === v) {
          const raw = Math.floor((v - minThreshold) * bucketScale);
          if (raw >= 0 && raw < 63) b = raw;
        }
        const pos = cursor[b]++;
        bIdx[pos] = i;
        bVal[pos] = v;
      }
      u32.fill(0xffffffff);
    } else if (!u32) {
      for (let p = 3; p < data.length; p += 4) data[p] = 255;
    }
    let dirtyFull = false,
      disposed = false;
    const detail = range("Detail", 1, 95, TRACE_DETAIL, draw, ctx, "photos.trace_detail"),
      ink = range("Ink", 20, 100, 90, draw, ctx, "photos.trace_ink");
    function draw() {
      if (disposed || ctx.signal?.aborted || !outline.width || !outline.height) return;
      const rawDetail = Number(detail.field?.value),
        rawInk = Number(ink.field?.value);
      const detailVal = Number.isFinite(rawDetail) ? rawDetail : TRACE_DETAIL;
      const inkVal = Number.isFinite(rawInk) ? rawInk : 90;
      const threshold = traceThreshold(detailVal);
      if (u32) {
        clampByte[0] = 255 - inkVal * 2.55;
        const full32 = GRAY32[clampByte[0]];
        if (bIdx && threshold >= minThreshold) {
          if (dirtyFull) {
            u32.fill(0xffffffff);
            dirtyFull = false;
          }
          const loB = Math.max(0, Math.min(62, Math.floor((threshold - minThreshold) * bucketScale) - 1));
          const hiB = Math.max(0, Math.min(63, Math.ceil((threshold + 0.2 - minThreshold) * bucketScale) + 1));
          const whiteEnd = bStarts[loB];
          for (let k = 0; k < whiteEnd; k++) u32[bIdx[k]] = 0xffffffff;
          const transEnd = bStarts[hiB];
          for (let k = whiteEnd; k < transEnd; k++) {
            const e = bVal[k],
              i = bIdx[k];
            if (e <= threshold) u32[i] = 0xffffffff;
            else {
              const edge = (e - threshold) * 5;
              if (edge >= 1) u32[i] = full32;
              else {
                const p = i << 2;
                const v = 255 - edge * inkVal * 2.55;
                data[p] = v;
                data[p + 1] = v;
                data[p + 2] = v;
              }
            }
          }
          const fullEnd = bStarts[63];
          for (let k = transEnd; k < fullEnd; k++) u32[bIdx[k]] = full32;
          for (let k = fullEnd; k < activeCount; k++) {
            const e = bVal[k],
              i = bIdx[k];
            if (e !== e) u32[i] = 0xff000000;
            else if (e <= threshold) u32[i] = 0xffffffff;
            else {
              const edge = (e - threshold) * 5;
              if (edge >= 1) u32[i] = full32;
              else {
                const p = i << 2;
                const v = 255 - edge * inkVal * 2.55;
                data[p] = v;
                data[p + 1] = v;
                data[p + 2] = v;
              }
            }
          }
        } else {
          dirtyFull = true;
          u32.fill(0xffffffff);
          for (let i = 0; i < n; i++) {
            const e = edges[i];
            if (e <= threshold) continue;
            const edge = (e - threshold) * 5;
            if (edge >= 1) {
              u32[i] = full32;
            } else {
              const p = i << 2;
              const v = 255 - edge * inkVal * 2.55;
              data[p] = v;
              data[p + 1] = v;
              data[p + 2] = v;
            }
          }
        }
      } else {
        const fullVal = 255 - inkVal * 2.55;
        for (let i = 0, p = 0; i < n; i++, p += 4) {
          const d = edges[i] - threshold;
          if (d <= 0) {
            data[p] = data[p + 1] = data[p + 2] = 255;
          } else {
            const edge = d * 5;
            const v = edge >= 1 ? fullVal : 255 - edge * inkVal * 2.55;
            data[p] = data[p + 1] = data[p + 2] = v;
          }
        }
      }
      g.putImageData(paper, 0, 0);
    }
    draw();
    const pdf = button("Save PDF", () =>
      ctx.run(async (job) => {
        try {
          if (disposed || !photo.width || !photo.height || !outline.width || !outline.height) {
            throw Object.assign(new Error("Image is no longer available. Open the photo again."), { code: "invalid_state" });
          }
          job.status("Preparing a print copy…");
          const url = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";
          let mod;
          try {
            mod = await import(url);
          } catch {
            const offline = globalThis.navigator && globalThis.navigator.onLine === false;
            throw Object.assign(new Error("Could not load PDF export. Check your connection and try again."), {
              code: offline ? "offline" : "module_load_failed",
            });
          }
          job.signal.throwIfAborted();
          const PDFDocument = mod?.PDFDocument;
          if (typeof PDFDocument?.create !== "function") {
            throw Object.assign(new Error("Could not load PDF export. Check your connection and try again."), {
              code: "module_load_failed",
            });
          }
          const doc = await PDFDocument.create(),
            page = doc.addPage([612, 792]);
          for (const [c, maxW, maxH, y] of [
            [photo, 120, 90, 666],
            [outline, 540, 600, 38],
          ]) {
            job.signal.throwIfAborted();
            if (disposed || !c.width || !c.height) {
              throw Object.assign(new Error("Image is no longer available. Open the photo again."), { code: "invalid_state" });
            }
            const blob = await png(c);
            job.signal.throwIfAborted();
            const image = await doc.embedPng(await blob.arrayBuffer());
            const { width: w, height: h } = image.scaleToFit(maxW, maxH);
            page.drawImage(image, { x: (612 - w) / 2, y: y + (maxH - h) / 2, width: w, height: h });
          }
          const bytes = await doc.save();
          job.signal.throwIfAborted();
          await save(new Blob([bytes], { type: "application/pdf" }), "tracing-sheet.pdf");
        } catch (err) {
          failed(job, "export", err);
          throw err;
        }
      }),
    );
    tag(pdf, "photos.trace_save_pdf");
    ctx.show(
      outline,
      detail.wrap,
      ink.wrap,
      line(download(ctx, outline, "outline", "photos.trace_save_png", () => disposed), pdf),
      el("small", "note", "The PDF includes a small color reference above the tracing sheet."),
    );
    ctx.cleanup?.(() => {
      disposed = true;
      photo.width = photo.height = 0;
      outline.width = outline.height = 0;
    });
  } catch (err) {
    if (photo) photo.width = photo.height = 0;
    if (outline) outline.width = outline.height = 0;
    throw err;
  }
}

// MI-GAN uses a white keep mask. Expand its working area but apply the
// generated pixels only to the user's original selection, including taps.
export function composite(data, output, mask, measure) {
  const n = mask.length >>> 2;
  const n2 = n + n;
  const mask32 =
    LE && mask.buffer instanceof ArrayBuffer && (mask.byteOffset & 3) === 0
      ? new Uint32Array(mask.buffer, mask.byteOffset, n)
      : null;
  if (measure) {
    let marked = 0, changed = 0;
    if (mask32) {
      for (let i = 0; i < n; i++) {
        if (!(mask32[i] >>> 24)) continue;
        marked++;
        const p = i << 2;
        const v0 = output[i], v1 = output[i + n], v2 = output[i + n2];
        const d0 = data[p] - v0, d1 = data[p + 1] - v1, d2 = data[p + 2] - v2;
        if (d0 > 1 || d0 < -1 || d1 > 1 || d1 < -1 || d2 > 1 || d2 < -1) changed++;
        data[p] = v0;
        data[p + 1] = v1;
        data[p + 2] = v2;
      }
    } else {
      for (let i = 0, p = 0; i < n; i++, p += 4) {
        if (!mask[p + 3]) continue;
        marked++;
        const v0 = output[i], v1 = output[i + n], v2 = output[i + n2];
        const d0 = data[p] - v0, d1 = data[p + 1] - v1, d2 = data[p + 2] - v2;
        if (d0 > 1 || d0 < -1 || d1 > 1 || d1 < -1 || d2 > 1 || d2 < -1) changed++;
        data[p] = v0;
        data[p + 1] = v1;
        data[p + 2] = v2;
      }
    }
    measure("erase_unchanged_selection", 1, marked && changed / marked < 0.05 ? 1 : 0);
  } else if (mask32) {
    for (let i = 0; i < n; i++) {
      if (!(mask32[i] >>> 24)) continue;
      const p = i << 2;
      data[p] = output[i];
      data[p + 1] = output[i + n];
      data[p + 2] = output[i + n2];
    }
  } else {
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (!mask[p + 3]) continue;
      data[p] = output[i];
      data[p + 1] = output[i + n];
      data[p + 2] = output[i + n2];
    }
  }
}
export async function erase(ctx, file) {
  let source;
  try {
    source = await raster(file, true);
  } catch (err) {
    failed(ctx, "input_decode", err);
    throw err;
  }
  let photo;
  try {
    photo = fit(source, 1600);
  } finally {
    vision.release(source);
  }
  const { width, height } = photo;
  const preview = canvas(width, height),
    mask = canvas(width, height);
  preview.classList.add("brush");
  preview.setAttribute("aria-label", "Paint over the object to erase");
  const g = context2d(preview),
    m = context2d(mask, { willReadFrequently: true });
  const strokes = [];
  let pointer,
    strokeStart = 0,
    finished = false;
  const size = range("Brush", 1, 80, 20, undefined, ctx, "photos.erase_brush_size");
  const undo = button("Undo", () => {
    strokes.pop();
    draw();
  });
  tag(undo, "photos.erase_undo");
  const clear = button("Clear", () => {
    strokes.length = 0;
    draw();
  });
  tag(clear, "photos.erase_clear");
  const go = button("Erase", () => {
    tap(ctx, "photos.erase_apply", { count: strokes.length });
    return ctx.run(apply);
  }, true);
  function draw(extra = 0) {
    m.clearRect(0, 0, width, height);
    m.strokeStyle = "#ff582f";
    m.lineCap = m.lineJoin = "round";
    for (const { path, r } of strokes) {
      m.lineWidth = r + extra;
      m.stroke(path);
    }
    if (extra) return;
    g.drawImage(photo, 0, 0);
    g.globalAlpha = 0.65;
    g.drawImage(mask, 0, 0);
    g.globalAlpha = 1;
    go.disabled = undo.disabled = clear.disabled = !strokes.length;
  }
  function pos(e, rect = preview.getBoundingClientRect()) {
    return [((e.clientX - rect.left) * width) / rect.width, ((e.clientY - rect.top) * height) / rect.height];
  }
  preview.onpointerdown = (e) => {
    if (finished || pointer != null || e.button !== 0) return;
    preview.setPointerCapture((pointer = e.pointerId));
    strokeStart = performance.now();
    const rect = preview.getBoundingClientRect();
    const path = new Path2D(),
      [x, y] = pos(e, rect);
    path.moveTo(x, y);
    path.lineTo(x + 0.01, y);
    strokes.push({ path, r: (Number(size.field.value) * width) / rect.width });
    draw();
  };
  preview.onpointermove = (e) => {
    if (e.pointerId !== pointer) return;
    strokes.at(-1).path.lineTo(...pos(e));
    draw();
  };
  preview.onlostpointercapture = () => {
    pointer = null;
    // One event per brush stroke, with how many marks are now on the photo.
    if (strokeStart) tap(ctx, "photos.erase_stroke", { drag: true, drag_ms: performance.now() - strokeStart, count: strokes.length });
    strokeStart = 0;
  };
  const compare = button("Show original", () => {
    const original = compare.textContent === "Show original";
    tap(ctx, "photos.erase_compare", { on: original });
    g.drawImage(original ? photo : mask, 0, 0);
    compare.textContent = original ? "Show result" : "Show original";
  });
  const edit = button("Edit marks", editing);
  tag(edit, "photos.erase_edit_marks");
  function editing() {
    finished = false;
    preview.classList.add("brush");
    draw();
    ctx.show(
      preview,
      size.wrap,
      line(undo, clear, go),
      el("small", "note", "Brush over a small object. Only marked pixels will change. Output up to 1600 px."),
    );
  }
  async function apply(job) {
    const original = pixels(photo),
      selection = pixels(mask);
    draw(Math.max(6, Math.ceil(Math.max(width, height) / 512) * 6));
    const expanded = pixels(mask).data;
    const n = width * height;
    const keep = new Uint8Array(n);
    keep.fill(255);
    if (LE && (expanded.byteOffset & 3) === 0) {
      const exp32 = new Uint32Array(expanded.buffer, expanded.byteOffset, n);
      for (let i = 0; i < n; i++) if (exp32[i] >>> 24) keep[i] = 0;
    } else {
      for (let i = 0, p = 3; i < n; i++, p += 4) if (expanded[p]) keep[i] = 0;
    }
    draw();
    let result;
    try {
      result = await infer(job, "erase", { width, height, rgb: original.data, mask: keep });
    } catch (err) {
      failed(job, "model_infer", err);
      throw err;
    }
    job.signal.throwIfAborted();
    try {
      composite(original.data, result, selection.data, job.measure);
    } catch (err) {
      failed(job, "output", err);
      throw err;
    }
    m.putImageData(original, 0, 0);
    g.drawImage(mask, 0, 0);
    compare.textContent = "Show original";
    finished = true;
    preview.classList.remove("brush");
    job.show(preview, line(compare, edit), line(download(job, mask, "retouched", "photos.erase_save_png")));
  }
  editing();
}

export async function upscale(ctx, file) {
  let stage = "input_read";
  try {
    await enlarge(ctx, file, (next) => (stage = next));
  } catch (err) {
    failed(ctx, stage, err);
    throw err;
  }
}
// Image Upscaler's CPU budget. The compact model takes about 0.5 s per 10,000
// pixels on one desktop WASM thread (docs/model-benchmarks.md), and a mid-range
// Android phone is about 3.5 times slower, so 50,000 pixels (the sample is
// 43,776) stays under about 10 s. Larger images on the CPU use the quick model.
export const UPSCALE_CPU_PIXELS = 50000;

async function enlarge(ctx, file, step) {
  if (file.size > 12e6) throw Error("Choose a small image under 12 MB.");
  const device = await upscaleBackend();
  ctx.signal.throwIfAborted();
  step("input_decode");
  const source = await raster(file, false, (width, height) => {
    if (Math.max(width, height) > 1024 || width * height > 600000)
      throw Error("Try a smaller crop. Use up to 1,024 pixels per side and 600,000 pixels total.");
  }, true);
  const { width, height } = source;
  try {
    const rgba = pixels(source).data;
    // Check for transparency before the pixels go to the model worker.
    let alpha = false;
    for (let i = 3; i < rgba.length && !alpha; i += 4) alpha = rgba[i] < 255;
    step("model_infer");
    // Large images on the CPU take the quick model.
    const quick = !device.gpu && width * height > UPSCALE_CPU_PIXELS;
    const result = await infer(ctx, "upscale", { width, height, rgb: rgba, gpu: device.gpu, quick });
    ctx.signal.throwIfAborted();
    step("output");
    // enhanced: RGB bytes of the 3x image from the compact model. Otherwise
    // luma bytes from the small 2016 model, its fallback.
    const enhanced = result.model === "enhance", detailed = result.pixels;
    try {
      noteBackend({ tool: "upscale", model_id: "upscale", backend: result.backend,
        cpu_reason: result.gpuFailed ? "gpu_failed" : quick ? "small_model" : device.reason });
      if (result.fallback) reportError("model_session", { name: "Error", message: "Compact upscale model unavailable", code: "load_failed" }, { fallback: true });
    } catch {}
    ctx.measure?.("upscale_invalid_detail", 1, detailed.length === width * height * (enhanced ? 27 : 9) ? 0 : 1);
    const photo = canvas(width * 3, height * 3);
    photo.className = "";
    const g = context2d(photo, { willReadFrequently: true });
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, photo.width, photo.height);
    const base = pixels(photo);
    const adjusted = g.createImageData(photo.width, photo.height);
    const p = base.data, q = adjusted.data;
    let baseDiff = null;
    const viewport = el("div", alpha ? "enlargement alpha" : "enlargement");
    viewport.append(photo);
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label", "Photo preview");
    viewport.setAttribute("data-focus-result", "");
    // Which model and backend made this result, for QA.
    viewport.setAttribute("data-model", result.model);
    viewport.setAttribute("data-backend", result.backend);
    // The compact model is best at full strength; the small one at half.
    const detail = range("Detail", 0, 100, enhanced ? ENHANCE_DETAIL : UPSCALE_DETAIL, draw, ctx, "photos.upscale_detail");
    const before = button("Original", () => show(true));
    tag(before, "photos.upscale_show_original");
    const after = button("Enhanced", () => show(false));
    tag(after, "photos.upscale_show_enhanced");
    const zoom = button("View at 100%", () => {
      const full = viewport.classList.toggle("zoom");
      tap(ctx, "photos.upscale_zoom", { on: full });
      zoom.textContent = full ? "Fit image" : "View at 100%";
      viewport.scrollLeft = (viewport.scrollWidth - viewport.clientWidth) / 2;
      viewport.scrollTop = (viewport.scrollHeight - viewport.clientHeight) / 2;
    });
    const dimensions = el("label", "photo-range", "Export width");
    const widthField = el("input");
    widthField.type = "number";
    widthField.min = 1;
    widthField.max = widthField.value = photo.width;
    widthField.required = true;
    const heightLabel = el("span");
    dimensions.append(widthField, heightLabel);
    const outputHeight = () => Math.max(1, Math.round(widthField.valueAsNumber * photo.height / photo.width));
    const saveButton = button("Save PNG", () => ctx.run(async job => {
      try {
        const w = widthField.valueAsNumber;
        let file;
        if (w === photo.width) file = await png(photo);
        else {
          const resized = canvas(w, outputHeight());
          const context = context2d(resized);
          context.imageSmoothingQuality = "high";
          context.drawImage(photo, 0, 0, w, resized.height);
          file = await png(resized, true);
        }
        job.signal.throwIfAborted();
        await save(file, w === photo.width ? "enlarged-3x.png" : "resized.png");
      } catch (err) {
        failed(job, "export", err);
        throw err;
      }
    }), true);
    tag(saveButton, "photos.upscale_save_png");
    // One event per committed width, with full size or not as on.
    widthField.addEventListener("change", () => {
      if (widthField.validity.valid)
        tap(ctx, "photos.upscale_export_width", { index: widthField.valueAsNumber, on: widthField.valueAsNumber === photo.width });
    });
    widthField.oninput = () => {
      saveButton.disabled = widthField.disabled || !widthField.validity.valid;
      heightLabel.textContent = widthField.validity.valid ? "× " + outputHeight() + " px" : "1–" + photo.width + " px";
    };
    function show(original) {
      before.setAttribute("aria-pressed", original);
      after.setAttribute("aria-pressed", !original);
      widthField.disabled = detail.field.disabled = original;
      widthField.oninput();
      g.putImageData(original ? base : adjusted, 0, 0);
    }
    function draw() {
      const strength = Number(detail.field.value) / 100;
      // The compact model's colors over the plain enlargement, or the small
      // model's luminance only (photo-detail.js). Both keep transparency.
      if (enhanced) blendColors(p, detailed, strength, q);
      else applyDetail(p, baseDiff ??= lumaDiff(p, detailed), strength, q);
      show(false);
    }
    draw();
    ctx.show(line(before, after), viewport, detail.wrap,
      el("div", "note", width + " × " + height + " → " + photo.width + " × " + photo.height +
        " px. Check fine edges and lettering at full size." + (enhanced ? "" : result.fallback
          ? " The sharper model could not start here, so the quick one was used."
          : " For a sharper result on this device, crop to about " + Math.floor(Math.sqrt(UPSCALE_CPU_PIXELS)) + " × " +
            Math.floor(Math.sqrt(UPSCALE_CPU_PIXELS)) + " px.")),
      dimensions, line(zoom, saveButton));
    ctx.cleanup(() => { vision.release(photo); baseDiff = null; });
  } finally {
    vision.release(source);
  }
}
