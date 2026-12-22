import { el, button, line, outputName, save } from "./controls.js";
import { raster, png } from "./local-vision.js";
import * as vision from "./local-vision.js";
import { infer, upscaleBackend } from "./inference.js";
import { lumaDiff, applyDetail, blendColors, UPSCALE_DETAIL, ENHANCE_DETAIL } from "./photo-detail.js";
import { noteBackend } from "../telemetry/capabilities.js";
import { control, reportError } from "../ui/metrics.js";

const REPORTED = Symbol.for("td.reported");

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
// Image Upscaler's CPU budget. The compact model takes about 0.5 s per 10,000
// pixels on one desktop WASM thread (docs/model-benchmarks.md), and a mid-range
// Android phone is about 3.5 times slower, so 50,000 pixels (the sample is
// 43,776) stays under about 10 s. Larger images on the CPU use the quick model.
export const UPSCALE_CPU_PIXELS = 50000;

async function enlarge(ctx, file, step) {
  if (file.size > 12e6)
    throw Object.assign(new Error("Choose a small image under 12 MB."), { code: "too_large" });
  const device = await upscaleBackend();
  ctx.signal.throwIfAborted();
  step("input_decode");
  const source = await raster(file, false, (width, height) => {
    if (Math.max(width, height) > 1024 || width * height > 600000)
      throw Object.assign(
        new Error(`This photo is ${width} × ${height} px. Try a smaller crop up to 1,024 px per side and 600,000 pixels total.`),
        { code: "too_large" },
      );
  }, { maxPixels: 600000 });
  const { width, height } = source;
  let photo, disposed = false, retained = false;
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
    const enhanced = result?.model === "enhance", detailed = result?.pixels;
    const expected = width * height * (enhanced ? 27 : 9);
    ctx.measure?.("upscale_invalid_detail", 1, detailed?.length === expected ? 0 : 1);
    if (!detailed || typeof detailed.length !== "number" || detailed.length < expected) {
      throw Object.assign(new Error("Could not upscale this photo. Try again."), { code: "inference_failed" });
    }
    try {
      noteBackend({ tool: "upscale", model_id: "upscale", backend: result.backend,
        cpu_reason: result.gpuFailed ? "gpu_failed" : quick ? "small_model" : device.reason });
      if (result.fallback) reportError("model_session", { name: "Error", message: "Compact upscale model unavailable", code: "load_failed" }, { fallback: true });
    } catch {}
    photo = canvas(width * 3, height * 3);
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
    // Which model and backend made this result, for QA.
    viewport.setAttribute("data-model", result.model);
    viewport.setAttribute("data-backend", result.backend);
    // Fixed strength: the compact model is best at full strength, the small one
    // at half (photo-detail.js, docs/model-benchmarks.md).
    if (enhanced) blendColors(p, detailed, ENHANCE_DETAIL / 100, q);
    else applyDetail(p, lumaDiff(p, detailed), UPSCALE_DETAIL / 100, q);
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
    // Save PNG always saves the enhanced image, whichever view is showing: the
    // full 3x, or smaller at the chosen Export width.
    const saveButton = button("Save PNG", () => ctx.run(async (job) => {
      let full, out;
      try {
        if (disposed || !photo || !(photo.width > 0 && photo.height > 0)) {
          throw Object.assign(new Error("Image is no longer available. Open the photo again."), { code: "invalid_state" });
        }
        job.status?.("Saving PNG...");
        const w = widthField.valueAsNumber, whole = w === photo.width;
        full = canvas(photo.width, photo.height);
        context2d(full).putImageData(adjusted, 0, 0);
        if (whole) [out, full] = [full, null];
        else {
          out = canvas(w, outputHeight());
          const context = context2d(out);
          context.imageSmoothingQuality = "high";
          context.drawImage(full, 0, 0, w, out.height);
          vision.release(full);
          full = null;
        }
        const encoded = out;
        out = null;
        const encodedFile = await png(encoded, true);
        job.signal.throwIfAborted();
        await save(encodedFile, outputName(file.name, "upscaled.png", whole ? "enlarged-3x.png" : "resized.png"));
      } catch (err) {
        if (full) vision.release(full);
        if (out) vision.release(out);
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
      saveButton.disabled = !widthField.validity.valid;
      heightLabel.textContent = widthField.validity.valid ? "× " + outputHeight() + " px" : "1–" + photo.width + " px";
    };
    function show(original) {
      before.setAttribute("aria-pressed", original);
      after.setAttribute("aria-pressed", !original);
      g.putImageData(original ? base : adjusted, 0, 0);
    }
    widthField.oninput();
    show(false);
    const side = Math.floor(Math.sqrt(UPSCALE_CPU_PIXELS));
    ctx.show(line(before, after), viewport,
      el("div", "note", width + " × " + height + " → " + photo.width + " × " + photo.height +
        " px. Check fine edges and lettering at full size." + (enhanced ? "" : result.fallback
          ? " The sharper model could not start here, so the quick one was used."
          : " For a sharper result on this device, crop to about " + side + " × " + side + " px.")),
      dimensions, line(zoom, saveButton));
    ctx.cleanup(() => {
      disposed = true;
      vision.release(photo);
    });
    retained = true;
  } finally {
    vision.release(source);
    if (!retained && photo) vision.release(photo);
  }
}
