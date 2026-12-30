import { el, button, line, nextTask, save, scrollSafe } from "./controls.js";
import { outputName } from "./output-name.js";
import { checkPhoto, compareView, dimensions as sizeOf, raster, png, pngAndRelease, release, upscalePixels } from "./local-vision.js";
import { nextSteps, resultFile } from "./next-steps.js";
import { MAX_UPSCALE_MB, MAX_UPSCALE_SIDE } from "./limits.js";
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
// The spot with the most fine detail, as fractions from the center. Where a photo
// opens zoomed in, an empty corner would show nothing. A tie goes to the middle.
export function busiestSpot({ data, width, height }) {
  const n = 12, side = 3, cells = new Float64Array(n * n);
  for (let y = 0; y < height; y += 2) for (let x = 1; x < width; x += 2) {
    const i = 4 * (y * width + x) + 1;
    cells[n * Math.floor(y * n / height) + Math.floor(x * n / width)] += Math.abs(data[i] - data[i - 4]) * data[i + 2];
  }
  let most = 0, spot = [0, 0];
  for (let row = 0; row <= n - side; row++) for (let col = 0; col <= n - side; col++) {
    const x = (col + side / 2) / n - .5, y = (row + side / 2) / n - .5;
    let sum = 0;
    for (let k = 0; k < side * side; k++) sum += cells[n * (row + Math.floor(k / side)) + col + k % side];
    sum *= 1 - Math.hypot(x, y);
    if (sum > most) { most = sum; spot = [x, y]; }
  }
  return spot;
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
function checkBytes(file) {
  if (file.size > MAX_UPSCALE_MB * 1e6)
    throw Object.assign(new Error(`Choose an image up to ${MAX_UPSCALE_MB} MB.`), { code: "too_large" });
}
function checkSize(width, height) {
  if (Math.max(width, height) > MAX_UPSCALE_SIDE || width * height > upscalePixels())
    throw Object.assign(
      new Error(`This photo is ${width} × ${height} px. Try a smaller crop.`),
      { code: "too_large", pixels: [width, height] },
    );
}
/** Turn away a photo this tool cannot take before the model has arrived. */
export async function checkUpscale(ctx, file) {
  try {
    checkBytes(file);
    await checkPhoto(file, checkSize, { maxPixels: upscalePixels(), job: ctx });
  } catch (err) {
    failed(ctx, "input_decode", err);
    throw err;
  }
}
async function enlarge(ctx, file, step) {
  checkBytes(file);
  const view = compareView("upscale");
  step("input_decode");
  let source = await raster(file, checkSize, { maxPixels: upscalePixels(), job: ctx });
  const { width, height } = source;
  let photo, disposed = false, retained = false;
  try {
    const input = pixels(source), rgba = input.data;
    let sourceLost = false;
    source.addEventListener("contextlost", () => { sourceLost = true; });
    // Check for transparency before the pixels go to the model worker.
    let alpha = false;
    for (let i = 3; i < rgba.length && !alpha; i += 4) alpha = rgba[i] < 255;
    const [type, ending, kind] = source.lossy && !alpha ? ["image/jpeg", "jpg", "JPG"] : ["image/png", "png", "PNG"];
    step("model_infer");
    const web = typeof __SITE_BUILD__ !== "undefined";
    const scale = 4;
    const expected = width * height * 48;
    let enhanced = await enlargePhoto(ctx, { width, height, rgb: rgba });
    ctx.signal.throwIfAborted();
    const { imageCompare, showDark } = await view ?? {};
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
    if (typeof __SITE_BUILD__ === "undefined" && alpha) showDark?.(viewport, photo);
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
    // Nothing to zoom when the whole result already shows at full size.
    if (!web && typeof ResizeObserver !== "undefined") new ResizeObserver(() => {
      zoom.hidden = !viewport.classList.contains("zoom") && photo.clientWidth >= photo.width;
    }).observe(viewport);
    // Written out, not `web`, so the build can leave the view out of chat panels.
    const comparison = typeof __SITE_BUILD__ !== "undefined" && imageCompare?.(source, photo, alpha, on => tap(ctx, "photos.upscale_zoom", { on }));
    const note = el("div", "note", web ? "" :
      "Enlarged from " + sizeOf(width, height) + " to " + sizeOf(photo.width, photo.height) + " px. Check fine edges and lettering at full size. Lower Detail if letters change.");
    note.hidden = web;
    // A GPU restart silently clears even a software-backed page canvas.
    // The website has one finished file. Chat can redraw any Detail setting.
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
    async function fromFile() {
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
    if (web) source.addEventListener("contextrestored", () => restore(source, () => raster(file, undefined, { apart, maxPixels: upscalePixels() })));
    photo.addEventListener("contextlost", () => { cleared = true; });
    photo.addEventListener("contextrestored", () => {
      if (disposed) return;
      if (adjusted) {
        g.putImageData(original ? base : adjusted, 0, 0);
        cleared = false;
      } else return restore(photo, fromFile);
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
        // Chat shows the original on this same canvas. The file is always the enhanced photo.
        if (lost() || original) copy = web ? await fromFile() : fromPixels();
        job.signal.throwIfAborted();
        if (w !== photo.width) {
          resized = canvas(w, h);
          const context = context2d(resized);
          context.imageSmoothingQuality = "high";
          context.drawImage(copy ?? photo, 0, 0, w, h);
        }
        const result = png(resized ?? copy ?? photo, type);
        if (web && !resized && !disposed) {
          saved = result;
          result.catch(() => { if (saved === result) saved = null; });
        }
        return await result;
      } finally {
        release(resized);
        release(copy);
      }
    }
    // Hand off exactly what Save would produce, including the chosen width.
    async function exportPhoto(job, handoff = false) {
      try {
        if (disposed || !photo || !(photo.width > 0 && photo.height > 0)) throw unavailable();
        job.status?.((handoff ? "Preparing " : "Saving ") + kind + "...");
        // Save the pixels on screen, including a Detail move that is still drawing.
        await redrawing;
        job.signal.throwIfAborted();
        const w = widthField.valueAsNumber;
        const result = await render(job, w, outputHeight());
        job.signal.throwIfAborted();
        if (disposed) throw unavailable();
        const name = w === photo.width ? outputName(file.name, "upscaled." + ending, `enlarged-${scale}x.${ending}`)
          : outputName(file.name, `upscaled-${w}.${ending}`, `resized-${w}.${ending}`);
        if (handoff) return resultFile(result, name, type);
        job.exportReady();
        await save(result, name);
      } catch (err) {
        failed(job, "export", err);
        // A denied download is a save failure. Passing the SecurityError to
        // the studio would tell the person local inference was blocked.
        if (!handoff && err?.name === "SecurityError")
          throw markReported(new Error("Could not save this photo. Try again.", { cause: err }));
        throw err;
      }
    }
    const saveButton = button("Save " + kind, () => ctx.run(exportPhoto), true);
    tag(saveButton, "photos.upscale_save_png");
    const next = typeof __FLUX_DEV__ !== "undefined" && __FLUX_DEV__ &&
      nextSteps(ctx, [{ id: "cutout", label: "Remove background" }], async () => {
        // Finish the export step before switching panels (deactivation cancels it).
        const activation = ctx.activation;
        let output, signal;
        await ctx.run(async job => {
          signal = job.signal;
          output = await exportPhoto(job, true);
        });
        if (!disposed && !signal?.aborted && ctx.activation === activation) return output;
      });
    // One event per committed width, with full size or not as on.
    widthField.addEventListener("change", () => {
      // A width too big, empty or broken becomes the full width once the person leaves the field.
      if (!widthField.validity.valid) {
        widthField.value = photo.width;
        widthField.oninput();
      }
      tap(ctx, "photos.upscale_export_width", { index: widthField.valueAsNumber, on: widthField.valueAsNumber === photo.width });
    });
    widthField.oninput = () => {
      saveButton.disabled = !widthField.validity.valid;
      if (next) next.firstElementChild.disabled = saveButton.disabled;
      heightLabel.textContent = widthField.validity.valid ? "× " + outputHeight() + " px" : "1–" + photo.width + " px";
    };
    let original = false, drawn, redrawing;
    function show(next) {
      const changed = original !== next;
      original = next;
      before.setAttribute("aria-pressed", original);
      after.setAttribute("aria-pressed", !original);
      if (detail) detail.field.disabled = original;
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
    widthField.oninput();
    // Snapshot before showing Save. Don't hold up the preview while encoding
    // or keep up to 67 MB of scratch pixels. Save retries a failed encoding.
    if (web) {
      saved = lost() ? pngAndRelease(fromPixels(), type) : png(photo, type);
      saved.catch(() => { saved = null; });
      base = adjusted = enhanced = null;
    }
    if (comparison) comparison.tools.append(dimensions);
    ctx.show(...(web ? comparison ? [comparison] : [viewport, dimensions] : [line(before, after), viewport, detail.wrap]),
      // The website shows the labelled divider, zoom and export size, so its note
      // stays hidden unless a cleared picture needs explaining.
      note, ...(web ? [line(saveButton)] : [dimensions, line(zoom, saveButton)]), ...(next ? [next] : []));
    // Written out so the chat build, which has no divider, drops all of it. Without the view, the picture is whole.
    if (typeof __SITE_BUILD__ !== "undefined" && comparison && typeof ResizeObserver !== "undefined") {
      // Squeezed into the frame, a sharp photo looks the same on both sides, so it opens zoomed in.
      // A small photo, or a strip too low to look into, shows whole.
      const spot = busiestSpot(input), { frame, zoomIn } = comparison;
      // The studio puts the result on the page a moment after show, so wait for the frame to have a size.
      const laidOut = new ResizeObserver(() => {
        const { offsetWidth: room, offsetHeight: tall } = frame;
        if (!room) return;
        laidOut.disconnect();
        if (width > room && tall >= 120) zoomIn(width < 1.4 * room ? 2 : 4, spot);
      });
      laidOut.observe(frame);
      ctx.cleanup(() => laidOut.disconnect());
    }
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
