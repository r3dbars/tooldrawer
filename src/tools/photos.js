import { imageCompare } from "../ui/components/image-compare.js";
import { el, button, line, nextTask, outputName, save, scrollSafe } from "./controls.js";
import { raster, png, pngAndRelease, release, UPSCALE_LIMIT } from "./local-vision.js";
import { nextSteps, resultFile } from "./next-steps.js";
import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "./limits.js";
import { enlargePhoto } from "./inference.js";
import { blend, UPSCALE_DETAIL } from "./photo-detail.js";
import { control, reportError } from "../ui/metrics.js";
import { markReported, wasReported } from "../telemetry/reported.js";

// Pixels redrawn before checking the clock: well under a millisecond on a computer.
const SLICE = 1 << 17;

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
    // Decoding or encoding may have reported it already, and the run handler
    // in studio.js would report it again as "run".
    if (!wasReported(err)) reportError(stage, markReported(err), { tool: toolId(ctx) });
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
export async function upscale(ctx, file) {
  let stage = "input_read";
  try {
    await enlarge(ctx, file, (next) => (stage = next));
  } catch (err) {
    failed(ctx, stage, err);
    throw err;
  }
}
async function enlarge(ctx, file, step) {
  if (file.size > MAX_UPSCALE_MB * 1e6)
    throw Object.assign(new Error(`Choose an image up to ${MAX_UPSCALE_MB} MB.`), { code: "too_large" });
  step("input_decode");
  let source = await raster(file, (width, height) => {
    if (Math.max(width, height) > MAX_UPSCALE_SIDE || width * height > MAX_UPSCALE_PIXELS)
      throw Object.assign(
        new Error(`This photo is ${width} × ${height} px. Try a smaller crop ${UPSCALE_LIMIT}.`),
        { code: "too_large", pixels: [width, height] },
      );
  }, { maxPixels: MAX_UPSCALE_PIXELS, job: ctx });
  const { width, height } = source;
  let photo, disposed = false, retained = false;
  try {
    const input = pixels(source), rgba = input.data;
    let sourceLost = false;
    source.addEventListener("contextlost", () => { sourceLost = true; });
    // Check for transparency before the pixels go to the model worker.
    let alpha = false;
    for (let i = 3; i < rgba.length && !alpha; i += 4) alpha = rgba[i] < 255;
    step("model_infer");
    const web = typeof __SITE_BUILD__ !== "undefined";
    const scale = 4;
    const expected = width * height * 48;
    let enhanced = await enlargePhoto(ctx, { width, height, rgb: rgba });
    ctx.signal.throwIfAborted();
    step("output");
    ctx.measure?.("upscale_invalid_detail", 1, enhanced?.length === expected ? 0 : 1);
    if (!enhanced || typeof enhanced.length !== "number" || enhanced.length < expected) {
      throw Object.assign(new Error("Could not upscale this photo. Try again."), { code: "inference_failed" });
    }
    // The GPU can restart while the model is working. The worker received a
    // copy, so the original pixels are still here even if the canvas is gone.
    if (sourceLost || context2d(source).isContextLost?.()) {
      release(source);
      source = canvas(width, height);
      source.className = "";
      context2d(source).putImageData(input, 0, 0);
    }
    photo = canvas(width * scale, height * scale);
    photo.className = "";
    const g = context2d(photo, { willReadFrequently: true });
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, photo.width, photo.height);
    let base = pixels(photo);
    // The website compares against the source canvas. Only chat needs the
    // unmodified 4× pixels for a later Detail change or the Original button.
    let adjusted = web ? base : g.createImageData(photo.width, photo.height);
    const viewport = el("div", alpha ? "enlargement alpha" : "enlargement");
    viewport.append(photo);
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label", "Photo preview");
    viewport.setAttribute("data-focus-result", "");
    const detail = web ? null : range("Detail", 0, 100, UPSCALE_DETAIL, draw, ctx, "photos.upscale_detail");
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
    // Written out, not `web`, so the build can leave the view out of chat panels.
    const comparison = typeof __SITE_BUILD__ !== "undefined" && imageCompare(source, photo, alpha, on => tap(ctx, "photos.upscale_zoom", { on }));
    const note = el("div", "note", web ? "" :
      width + " × " + height + " → " + photo.width + " × " + photo.height + " px. Check fine edges and lettering at full size. Lower Detail if letters change.");
    note.hidden = web;
    // A GPU restart silently clears even a software-backed page canvas.
    // The website has one finished PNG. Chat can redraw any Detail setting.
    let saved, cleared = false;
    const apart = typeof OffscreenCanvas === "function";
    const lost = () => cleared || g.isContextLost?.();
    const unavailable = () => Object.assign(new Error("Image is no longer available. Open the photo again."), { code: "invalid_state" });
    function fromPixels() {
      if (!adjusted) throw unavailable();
      const copy = apart ? new OffscreenCanvas(photo.width, photo.height) : canvas(photo.width, photo.height);
      context2d(copy, { willReadFrequently: true }).putImageData(adjusted, 0, 0);
      return copy;
    }
    async function fromPng() {
      if (!saved) throw unavailable();
      return raster(await saved, undefined, { maxSide: MAX_UPSCALE_SIDE * scale, apart });
    }
    async function restore(target, read) {
      if (disposed) return;
      let copy;
      try {
        copy = await read();
        if (!disposed) {
          const dest = context2d(target);
          dest.globalCompositeOperation = "copy";
          dest.drawImage(copy, 0, 0);
          if (target === photo) cleared = !!dest.isContextLost?.();
        }
      } catch {
        if (disposed) return;
        note.textContent = "This picture was cleared. Choose the photo again.";
        note.hidden = false;
      } finally {
        release(copy);
      }
    }
    if (web) source.addEventListener("contextrestored", () => restore(source, () => raster(file, undefined, { apart, maxPixels: MAX_UPSCALE_PIXELS })));
    photo.addEventListener("contextlost", () => { cleared = true; });
    photo.addEventListener("contextrestored", () => {
      if (disposed) return;
      if (adjusted) {
        g.putImageData(original ? base : adjusted, 0, 0);
        cleared = false;
      } else return restore(photo, fromPng);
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
    // Keep the same size and pixels through an asynchronous restore. Free
    // temporary canvases before the host opens its save dialog.
    async function render(job, w, h) {
      if (w === photo.width && saved) return saved;
      let resized, copy;
      try {
        if (lost()) copy = web ? await fromPng() : fromPixels();
        job.signal.throwIfAborted();
        if (w !== photo.width) {
          resized = canvas(w, h);
          const context = context2d(resized);
          context.imageSmoothingQuality = "high";
          context.drawImage(copy ?? photo, 0, 0, w, h);
        }
        const result = await png(resized ?? copy ?? photo);
        if (web && !resized && !disposed) saved = Promise.resolve(result);
        return result;
      } finally {
        release(resized);
        release(copy);
      }
    }
    // Hand off exactly what Save PNG would produce, including the chosen width.
    async function exportPng(job, handoff = false) {
      try {
        if (disposed || !photo || !(photo.width > 0 && photo.height > 0)) throw unavailable();
        job.status?.(handoff ? "Preparing PNG…" : "Saving PNG...");
        // Save the pixels on screen, including a Detail move that is still drawing.
        await redrawing;
        job.signal.throwIfAborted();
        const w = widthField.valueAsNumber;
        const result = await render(job, w, outputHeight());
        job.signal.throwIfAborted();
        if (disposed) throw unavailable();
        const name = outputName(file.name, "upscaled.png", w === photo.width ? `enlarged-${scale}x.png` : "resized.png");
        if (handoff) return resultFile(result, name, "image/png");
        job.exportReady();
        await save(result, name);
      } catch (err) {
        failed(job, "export", err);
        // A denied download is a save failure. Passing the SecurityError to
        // the studio would tell the person local inference was blocked.
        if (!handoff && err?.name === "SecurityError")
          throw markReported(new Error("Could not save this PNG. Try again.", { cause: err }));
        throw err;
      }
    }
    const saveButton = button("Save PNG", () => ctx.run(exportPng), true);
    tag(saveButton, "photos.upscale_save_png");
    const next = typeof __FLUX_DEV__ !== "undefined" && __FLUX_DEV__ &&
      nextSteps(ctx, [{ id: "cutout", label: "Remove background" }], async () => {
        // Finish the export step before switching panels (deactivation cancels it).
        const activation = ctx.activation;
        let output, signal;
        await ctx.run(async job => {
          signal = job.signal;
          output = await exportPng(job, true);
        });
        if (!disposed && !signal?.aborted && ctx.activation === activation) return output;
      });
    // One event per committed width, with full size or not as on.
    widthField.addEventListener("change", () => {
      if (widthField.validity.valid)
        tap(ctx, "photos.upscale_export_width", { index: widthField.valueAsNumber, on: widthField.valueAsNumber === photo.width });
    });
    widthField.oninput = () => {
      saveButton.disabled = widthField.disabled || !widthField.validity.valid;
      if (next) next.firstElementChild.disabled = saveButton.disabled;
      heightLabel.textContent = widthField.validity.valid ? "× " + outputHeight() + " px" : "1–" + photo.width + " px";
    };
    let original = false, drawn, redrawing;
    function show(next) {
      const changed = original !== next;
      original = next;
      before.setAttribute("aria-pressed", original);
      after.setAttribute("aria-pressed", !original);
      widthField.disabled = original;
      if (detail) detail.field.disabled = original;
      widthField.oninput();
      // A redraw in progress paints the enhanced photo when it is whole.
      if (changed && (original || !redrawing)) g.putImageData(original ? base : adjusted, 0, 0);
    }
    // A whole photo takes longer than a frame, several on a phone, so work in slices of a few
    // milliseconds and let the thumb move between them. Positions passed meanwhile are skipped.
    async function redraw() {
      const p = base.data, q = adjusted.data;
      const position = () => detail?.field.value ?? "100";
      while (!disposed && drawn !== position()) {
        drawn = position();
        const amount = Number(drawn) / 100;
        let slice = performance.now();
        for (let i = 0; i < width * height * scale * scale; i += SLICE) {
          const end = i + SLICE, from = p.subarray(4 * i, 4 * end), to = q.subarray(4 * i, 4 * end);
          blend(from, enhanced.subarray(3 * i, 3 * end), amount, to);
          if (performance.now() - slice > 6) {
            await nextTask();
            if (disposed) return;
            slice = performance.now();
          }
        }
        if (!original) g.putImageData(adjusted, 0, 0);
      }
    }
    function draw() {
      return redrawing ??= redraw().finally(() => { redrawing = undefined; });
    }
    await draw();
    ctx.signal.throwIfAborted();
    show(false);
    // Snapshot before showing Save. Don't hold up the preview while encoding
    // or keep up to 67 MB of scratch pixels. Save retries a failed encoding.
    if (web) {
      saved = lost() ? pngAndRelease(fromPixels()) : png(photo);
      saved.catch(() => { saved = null; });
      base = adjusted = enhanced = null;
    }
    ctx.show(...(web ? [comparison] : [line(before, after), viewport, detail.wrap]),
      // The website shows the labelled divider, zoom and export size, so its note
      // stays hidden unless a cleared picture needs explaining.
      note, dimensions, web ? line(saveButton) : line(zoom, saveButton), ...(next ? [next] : []));
    ctx.cleanup(() => {
      disposed = true;
      saved = null;
      if (web) release(source);
      release(photo);
    });
    retained = true;
  } finally {
    if (!retained || typeof __SITE_BUILD__ === "undefined") release(source);
    if (!retained && photo) release(photo);
  }
}
