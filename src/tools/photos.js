import { imageCompare } from "../ui/components/image-compare.js";
import { el, button, encodePng, line, nextTask, outputName, save, scrollSafe } from "./controls.js";
import { raster, png, UPSCALE_LIMIT } from "./local-vision.js";
import * as vision from "./local-vision.js";
import { MAX_UPSCALE_MB, MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "./limits.js";
import { applyDetail, lumaDiff, UPSCALE_DETAIL } from "./photo-detail.js";
import { enlargePhoto } from "./inference.js";
import { control, reportError } from "../ui/metrics.js";

const REPORTED = Symbol.for("td.reported");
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
// The website's model returns finished RGB. Mix it over the smoothly enlarged photo, less where the
// photo is see-through, and keep the photo's own transparency.
function blend(base, rgb, amount, out) {
  for (let k = 0, i = 0; k < base.length; k += 4, i += 3) {
    const r = base[k], g = base[k + 1], b = base[k + 2], a = base[k + 3], weight = amount * a / 255;
    out[k] = r + weight * (rgb[i] - r);
    out[k + 1] = g + weight * (rgb[i + 1] - g);
    out[k + 2] = b + weight * (rgb[i + 2] - b);
    out[k + 3] = a;
  }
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
    throw Object.assign(new Error(`Choose a small image under ${MAX_UPSCALE_MB} MB.`), { code: "too_large" });
  step("input_decode");
  const source = await raster(file, (width, height) => {
    if (Math.max(width, height) > MAX_UPSCALE_SIDE || width * height > MAX_UPSCALE_PIXELS)
      throw Object.assign(
        new Error(`This photo is ${width} × ${height} px. Try a smaller crop ${UPSCALE_LIMIT}.`),
        { code: "too_large" },
      );
  }, { maxPixels: MAX_UPSCALE_PIXELS });
  const { width, height } = source;
  let photo, disposed = false, retained = false;
  try {
    const rgba = pixels(source).data;
    // Check for transparency before the pixels go to the model worker.
    let alpha = false;
    for (let i = 3; i < rgba.length && !alpha; i += 4) alpha = rgba[i] < 255;
    step("model_infer");
    const web = typeof __SITE_BUILD__ !== "undefined";
    const scale = web ? 4 : 3;
    const expected = width * height * (web ? 48 : 9);
    const enhanced = await enlargePhoto(ctx, { width, height, rgb: rgba });
    ctx.signal.throwIfAborted();
    step("output");
    ctx.measure?.("upscale_invalid_detail", 1, enhanced?.length === expected ? 0 : 1);
    if (!enhanced || typeof enhanced.length !== "number" || enhanced.length < expected) {
      throw Object.assign(new Error("Could not upscale this photo. Try again."), { code: "inference_failed" });
    }
    photo = canvas(width * scale, height * scale);
    photo.className = "";
    const g = context2d(photo, { willReadFrequently: true });
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, photo.width, photo.height);
    const base = pixels(photo);
    const adjusted = g.createImageData(photo.width, photo.height);
    const p = base.data, q = adjusted.data;
    const viewport = el("div", alpha ? "enlargement alpha" : "enlargement");
    viewport.append(photo);
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label", "Photo preview");
    viewport.setAttribute("data-focus-result", "");
    const detail = range("Detail", 0, 100, web ? 100 : UPSCALE_DETAIL, draw, ctx, "photos.upscale_detail");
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
    const dimensions = el("label", "photo-range", "Export width");
    const widthField = el("input");
    widthField.type = "number";
    widthField.min = 1;
    widthField.max = widthField.value = photo.width;
    widthField.required = true;
    const heightLabel = el("span");
    dimensions.append(widthField, heightLabel);
    const outputHeight = () => Math.max(1, Math.round(widthField.valueAsNumber * photo.height / photo.width));
    const saveButton = button("Save PNG", () => ctx.run(async (job) => {
      let resized;
      try {
        if (disposed || !photo || !(photo.width > 0 && photo.height > 0)) {
          throw Object.assign(new Error("Image is no longer available. Open the photo again."), { code: "invalid_state" });
        }
        job.status?.("Saving PNG...");
        // Save the detail the slider shows, not the redraw before it.
        await redrawing;
        job.signal.throwIfAborted();
        const w = widthField.valueAsNumber;
        let result;
        if (w === photo.width) result = await encodePng(photo) ?? await png(photo);
        else {
          resized = canvas(w, outputHeight());
          const context = context2d(resized);
          context.imageSmoothingQuality = "high";
          context.drawImage(photo, 0, 0, w, resized.height);
          result = await encodePng(resized) ?? await png(resized);
          vision.release(resized);
          resized = null;
        }
        job.signal.throwIfAborted();
        job.exportReady();
        await save(result, outputName(file.name, "upscaled.png", w === photo.width ? `enlarged-${scale}x.png` : "resized.png"));
      } catch (err) {
        if (resized) vision.release(resized);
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
    let original = false, drawn, redrawing, baseDiff;
    function show(next) {
      original = next;
      before.setAttribute("aria-pressed", original);
      after.setAttribute("aria-pressed", !original);
      widthField.disabled = detail.field.disabled = original;
      widthField.oninput();
      // A redraw in progress paints the enhanced photo when it is whole.
      if (original || !redrawing) g.putImageData(original ? base : adjusted, 0, 0);
    }
    // A whole photo takes longer than a frame, several on a phone, so work in slices of a few
    // milliseconds and let the thumb move between them. Positions passed meanwhile are skipped.
    async function redraw() {
      // Replace only luminance (photo-detail.js), keeping interpolated chroma and transparency.
      if (!web) baseDiff ??= lumaDiff(p, enhanced);
      while (!disposed && drawn !== detail.field.value) {
        drawn = detail.field.value;
        const amount = Number(drawn) / 100;
        let slice = performance.now();
        for (let i = 0; i < width * height * scale * scale; i += SLICE) {
          const end = i + SLICE, from = p.subarray(4 * i, 4 * end), to = q.subarray(4 * i, 4 * end);
          if (web) blend(from, enhanced.subarray(3 * i, 3 * end), amount, to);
          else applyDetail(from, baseDiff.subarray(i, end), amount, to);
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
    ctx.show(...(web ? [comparison] : [line(before, after), viewport]), detail.wrap,
      el("div", "note", width + " × " + height + " → " + photo.width + " × " + photo.height +
        (web ? " px. Drag the line to compare. Zoom in and drag the photo to move around." : " px. Check fine edges and lettering at full size.")),
      dimensions, web ? line(saveButton) : line(zoom, saveButton));
    ctx.cleanup(() => {
      disposed = true;
      if (web) vision.release(source);
      vision.release(photo);
    });
    retained = true;
  } finally {
    if (!retained || typeof __SITE_BUILD__ === "undefined") vision.release(source);
    if (!retained && photo) vision.release(photo);
  }
}
