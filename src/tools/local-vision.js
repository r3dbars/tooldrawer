import { el, line, button, save, scrollSafe } from "./controls.js";
import { infer, executionBlocked } from "./inference.js";
import { control, modelTimer, reportError, setBackend } from "../ui/metrics.js";
const cdn = "https://cdn.jsdelivr.net/npm/";

// Telemetry helpers. Each failure is reported once with the original error, and
// callers that catch an error thrown here can skip it with alreadyReported().
const reportedErrors = new WeakSet();
// The drawer and the workflow runner skip errors marked with this symbol.
const REPORTED = Symbol.for("td.reported");
export function alreadyReported(err) {
  return !!err && typeof err === "object" && (reportedErrors.has(err) || !!err[REPORTED]);
}
// Mark an error as reported here and for the drawer, so it is never sent twice.
export function markReported(err) {
  try {
    if (err && typeof err === "object") {
      reportedErrors.add(err);
      if (!err[REPORTED]) Object.defineProperty(err, REPORTED, { value: true });
    }
  } catch {}
  return err;
}
// Report `err` at `stage` unless it was already reported. `thrown` is the
// product error that carries on to the caller when `err` only describes it.
export function reportOnce(stage, err, data, thrown = err) {
  try {
    if (alreadyReported(thrown) || alreadyReported(err)) return;
    markReported(thrown);
    markReported(err);
    const quiet = err?.name === "AbortError" || thrown?.name === "AbortError" || err?.name === "RenderingCancelledException";
    if (!quiet) reportError(stage, err, data);
  } catch {}
}
// A failure this code detected itself, described by a fixed code. No message.
export function fault(code, name = "Error") {
  return { name, code, message: "" };
}
// One "control" per slider gesture: a pointer drag reports on release with its
// duration; keyboard steps coalesce into one event per focus visit. Only the
// final position (0 to 100) is sent.
export function watchSlider(input, id, tool) {
  try {
    let start = null, steps = 0;
    const clock = () => globalThis.performance?.now?.() ?? Date.now();
    input.addEventListener("pointerdown", () => (start = clock()));
    input.addEventListener("change", () => {
      const index = Number(input.value);
      if (start !== null) control(id, { tool, index, drag: true, drag_ms: clock() - start });
      else steps++;
      start = null;
    });
    input.addEventListener("blur", () => {
      if (steps) control(id, { tool, index: Number(input.value), drag: false, count: steps });
      steps = 0;
    });
  } catch {}
}
// Tag a button so interaction.js sends its control ID on a trusted click.
export function tag(node, id) {
  try {
    if (node?.dataset) node.dataset.tdControl = id;
  } catch {}
  return node;
}
export async function readPDF(file, ctx, visit) {
  const build = typeof Promise.withResolvers === "function" ? "build/" : "legacy/build/";
  const base = cdn + "pdfjs-dist@5.4.624/" + build;
  const [pdfjs, bytes] = await Promise.all([
    import(base + "pdf.min.mjs").catch((e) => {
      reportOnce("input_read", e, { tool: ctx.tool?.id });
      throw e;
    }),
    file.arrayBuffer().catch((e) => {
      reportOnce("input_read", e, { tool: ctx.tool?.id });
      throw e;
    }),
  ]);
  pdfjs.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  const data = new Uint8Array(bytes);
  ctx.signal.throwIfAborted();
  const task = pdfjs.getDocument({
    data,
    isEvalSupported: false,
    useSystemFonts: true,
  });
  let closing;
  const cancel = () => (closing ??= task.destroy());
  ctx.signal.addEventListener("abort", cancel, { once: true });
  try {
    const doc = await task.promise.catch((e) => {
      // A damaged, encrypted or unsupported PDF. pdf.js names its own
      // exceptions, so describe them with a fixed code.
      const known = { InvalidPDFException: "bad_format", PasswordException: "not_supported" }[e?.name];
      if (!ctx.signal.aborted) reportOnce("input_decode", known ? fault(known) : e, { tool: ctx.tool?.id }, e);
      throw e;
    });
    for (let i = 1; i <= doc.numPages; i++) {
      ctx.status("Reading page " + i + " of " + doc.numPages, (i - 1) / doc.numPages);
      const page = await doc.getPage(i);
      try {
        await visit(page, i);
      } finally {
        page.cleanup();
      }
    }
  } finally {
    ctx.signal.removeEventListener("abort", cancel);
    await cancel();
  }
}
async function decodePhoto(file) {
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (e) {
      // Some webviews can decode a camera photo only through an image element.
      reportOnce("input_decode", e, { fallback: true });
    }
  }
  const image = el("img");
  const url = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => {
      image.onload = resolve;
      image.onerror = () => {
        const e = new Error("Could not open this photo. Try a JPG, PNG or WebP.");
        reportOnce("input_decode", fault("decode_failed", "EncodingError"), {}, e);
        reject(e);
      };
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function release(canvas) {
  canvas.width = canvas.height = 0;
}

export async function raster(source, opaque = false, validateSize) {
  const canvas = el("canvas");
  const pdf = !!source.getViewport;
  const image = pdf ? source.getViewport({ scale: 1 }) : await decodePhoto(source);
  try {
    const width = image.naturalWidth ?? image.width;
    const height = image.naturalHeight ?? image.height;
    if (!(width > 0 && height > 0)) {
      const e = new Error("This page or image has no usable dimensions.");
      reportOnce("input_decode", fault("bad_format"), {}, e);
      throw e;
    }
    validateSize?.(width, height);
    const scale = Math.min(pdf ? 2 : 1, 3200 / Math.max(width, height));
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(height * scale);
    const c = canvas.getContext("2d");
    if (!c) {
      const e = new Error("Could not allocate image memory. Try a smaller image or PDF.");
      reportOnce("input_decode", fault("out_of_memory"), {}, e);
      throw e;
    }
    if (pdf)
      await source.render({ canvasContext: c, viewport: source.getViewport({ scale }) }).promise.catch((e) => {
        reportOnce("input_decode", e);
        throw e;
      });
    else {
      // Match the white page used in Redact, but preserve alpha for Cutout.
      if (opaque) {
        c.fillStyle = "#fff";
        c.fillRect(0, 0, canvas.width, canvas.height);
      }
      c.drawImage(image, 0, 0, canvas.width, canvas.height);
    }
    return canvas;
  } catch (error) {
    release(canvas);
    throw error;
  } finally {
    image.close?.();
  }
}

export async function png(canvas, releaseAfter = false) {
  try {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob?.size) {
      const e = new Error("Image too large to export.");
      reportOnce("output", fault("encode_failed"), {}, e);
      throw e;
    }
    return blob;
  } finally {
    if (releaseAfter) release(canvas);
  }
}
export async function scanFiles(ctx, files, visit) {
  let worker, currentName, ocrTimer, ocrStage = "model_fetch";
  const redact = ["redact", "searchable-pdf"].includes(ctx.tool.id);
  const tool = ctx.tool.id;
  // Timeouts this function created, so telemetry can name them.
  const timeouts = new WeakSet();
  const described = (e) => (timeouts.has(e) ? fault("timeout", "TimeoutError") : e);
  const retained = [];
  let scanned = 0, blank = 0;
  async function scan(source, name) {
    ctx.signal.throwIfAborted();
    currentName = name;
    if (source.getTextContent && !redact) {
      // A damaged text layer can still have a readable rendered page.
      const { items } = await source.getTextContent().catch((e) => {
        reportOnce("input_decode", e, { tool, fallback: true });
        return { items: [] };
      });
      ctx.signal.throwIfAborted();
      const text = items
        .map((i) => (i.str || "") + (i.hasEOL ? "\n" : " "))
        .join("")
        .trim();
      if (text) return visit({ name, text });
    }
    const canvas = await raster(source, true);
    if (redact) retained.push(canvas);
    const input = await png(canvas, !redact);
    ctx.signal.throwIfAborted();
    const data = await recognize(input);
    ctx.signal.throwIfAborted();
    const lines = (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
    scanned++;
    if (!data.text.trim()) blank++;
    await visit({ name, canvas: redact ? canvas : undefined, text: data.text.trim(), lines });
  }
  async function recognize(input) {
    const timed = async (work) => {
      let timer, stop;
      try {
        return await Promise.race([
          work,
          new Promise((_, reject) => {
            stop = () => reject(ctx.signal.reason);
            if (ctx.signal.aborted) return stop();
            ctx.signal.addEventListener("abort", stop, { once: true });
            timer = setTimeout(() => {
              const e = new Error("Could not read the scan. Try a smaller image or check your connection.");
              timeouts.add(e);
              reject(e);
            }, 60000);
          }),
        ]);
      } finally {
        ctx.signal.removeEventListener("abort", stop);
        clearTimeout(timer);
      }
    };
    if (!worker) {
      ctx.status("Loading English text recognition…");
      // Tesseract runs as WebAssembly in its own worker.
      const load = (ocrTimer = modelTimer("ocr", { backend: "wasm", attempt: 1 }));
      const marked = new Set();
      const mark = (stage, extra) => {
        if (marked.has(stage)) return;
        marked.add(stage);
        load.mark(stage, { tool, ...extra });
      };
      mark("start");
      ocrStage = "model_fetch";
      try {
        const { default: ocr } = await timed(import(cdn + "tesseract.js@6.0.1/dist/tesseract.esm.min.js"));
        ctx.signal.throwIfAborted();
        const { models } = await import("./model-manifest.js");
        ctx.signal.throwIfAborted();
        const file = models.tesseract.files["eng.traineddata.gz"];
        // Tesseract 6 expects a language name and fetches its own gzip file.
        // It reports language failures through errorHandler during initialization.
        let loading;
        function loadLanguage(langPath) {
          loading = langPath;
          return new Promise((resolve, reject) => {
            ocr.createWorker("eng", 1, {
              langPath,
              // Scope the library's IndexedDB entry to the pinned language.
              cachePath: "tooldrawer-ocr-" + file.sha256,
              cacheMethod: "write",
              errorHandler: reject,
              logger: (e) => {
                // Library status strings mark the load stages. Never the progress text.
                const status = typeof e?.status === "string" ? e.status : "";
                if (status.startsWith("loading language traineddata")) {
                  ocrStage = "model_fetch";
                  mark(status.includes("cache") ? "cache_hit" : "fetch_start");
                } else if (status === "loaded language traineddata") {
                  ocrStage = "model_session";
                  mark("fetch_done");
                } else if (status === "initialized api") mark("session_created");
                if (!ctx.signal.aborted && e.status === "recognizing text")
                  ctx.status("Scanning " + currentName, e.progress);
              },
            }).then((loaded) => {
              // A timed-out or cancelled initialization can finish after scanFiles exits.
              if (loading !== langPath || ctx.signal.aborted) loaded.terminate();
              else resolve(loaded);
            }, reject);
          });
        }
        const primary = "https://models.tooldrawer.app/v1/" + file.sha256;
        try {
          worker = await timed(loadLanguage(primary).catch(error => {
            if (executionBlocked(error)) throw error;
            ctx.signal.throwIfAborted();
            if (loading) {
              // The pinned copy failed. Record why, then try the library's own source.
              reportOnce("model_fetch", error, { tool, model_id: "ocr", backend: "wasm", attempt: 1, fallback: true });
              load.mark("fallback", { tool, attempt: 2 });
              marked.clear();
              marked.add("start");
              return loadLanguage(models.tesseract.base);
            }
          }));
        } finally {
          loading = undefined;
        }
        ctx.signal.throwIfAborted();
        ocrStage = "model_session";
        await timed(worker.setParameters({ preserve_interword_spaces: "1" }));
        load.done({ tool });
        setBackend("wasm");
      } catch (error) {
        if (ctx.signal.aborted) load.mark("cancelled", { tool });
        else {
          const stage = executionBlocked(error) ? "model_session" : ocrStage;
          markReported(error);
          load.fail(described(error), stage, { tool });
        }
        throw error;
      }
    }
    ctx.signal.throwIfAborted();
    const blocks = redact || (ctx.tool.id === "spreadsheet" && ctx.mode !== "receipts");
    let data;
    try {
      ({ data } = await timed(worker.recognize(input, {}, { text: true, blocks })));
    } catch (error) {
      if (!ctx.signal.aborted) reportOnce("model_infer", described(error), { tool, model_id: "ocr", backend: "wasm" }, error);
      throw error;
    }
    ocrTimer?.mark("first_infer", { tool });
    return data;
  }
  try {
    for (const file of files) {
      ctx.status("Reading " + file.name);
      if (/\.pdf$/i.test(file.name) || file.type === "application/pdf")
        await readPDF(file, ctx, (page, i) => scan(page, file.name + " · " + i));
      else if (file.type === "text/plain" || /\.(txt|md)$/i.test(file.name))
        await visit({
          name: file.name,
          text: await file.text().catch((e) => {
            reportOnce("input_read", e, { tool });
            throw e;
          }),
        });
      else await scan(file, file.name);
    }
    if (scanned) ctx.measure?.("ocr_pages", scanned, blank);
    if (retained.length) ctx.cleanup(() => retained.forEach(release));
  } catch (error) {
    retained.forEach(release);
    throw error;
  } finally {
    worker?.terminate();
  }
}
async function flatten(pic, color) {
  const canvas = el("canvas");
  try {
    canvas.width = pic.naturalWidth;
    canvas.height = pic.naturalHeight;
    const c = canvas.getContext("2d");
    c.fillStyle = color;
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.drawImage(pic, 0, 0);
    return await png(canvas);
  } finally {
    release(canvas);
  }
}
export async function cutout(ctx, file) {
  const original = await raster(file);
  if (ctx.signal.aborted) {
    release(original);
    ctx.signal.throwIfAborted();
  }
  const { width, height } = original;
  const url = ctx.url(await png(original, true));
  const blob = await infer(ctx, "cutout", url);
  ctx.measure?.("cutout_images", 1, blob?.size ? 0 : 1);
  const stage = el("div", "checker"),
    pic = el("img"),
    before = el("img", "before"),
    slide = el("input"),
    reveal = el("span");
  pic.decoding = "async";
  pic.src = ctx.url(blob);
  pic.alt = "Transparent cutout";
  before.decoding = "async";
  before.alt = "";
  slide.type = "range";
  slide.value = 0;
  slide.setAttribute("aria-label", "Reveal original photo");
  scrollSafe(slide);
  watchSlider(slide, "vision.cutout_compare", "cutout");
  reveal.style.minWidth = "12ch";
  // Defer the second full-size decode until a comparison starts.
  function loadOriginal() {
    if (!before.hasAttribute("src")) before.src = url;
  }
  slide.addEventListener("pointerdown", loadOriginal, { once: true });
  slide.oninput = () => {
    if (slide.value > 0) loadOriginal();
    before.style.clipPath = "inset(0 " + (100 - slide.value) + "% 0 0)";
    reveal.textContent = slide.value + "% original";
    slide.setAttribute("aria-valuetext", reveal.textContent);
  };
  slide.oninput();
  before.onerror = () => {
    before.removeAttribute("src");
    slide.value = 0;
    slide.oninput();
    reveal.textContent = "Comparison unavailable. Try again.";
    slide.setAttribute("aria-valuetext", reveal.textContent);
  };
  stage.append(pic, before);
  const swatches = ["Transparent", "White", "Dark"].map((text, i) =>
    button(text, () => {
      control("vision.cutout_background", { tool: "cutout", index: i });
      preview(i);
    }),
  );
  const feedback = el("div", "note");
  feedback.setAttribute("role", "status");
  let color, disposed = false;
  ctx.cleanup(() => {
    disposed = true;
  });
  const inactive = () => disposed || ctx.signal.aborted;
  function setSaving(busy) {
    for (const control of [...swatches, exportButton]) control.disabled = busy;
  }
  const exportButton = button("Save with selected color", async () => {
    if (!color || exportButton.disabled || inactive()) return;
    const revision = ctx.activation;
    const cancelled = () => inactive() || ctx.activation !== revision;
    setSaving(true);
    feedback.textContent = "Preparing PNG…";
    try {
      await pic.decode();
      if (cancelled()) return;
      const result = await flatten(pic, color);
      if (cancelled()) return;
      feedback.textContent = "";
      await save(result, color === "#fff" ? "cutout-white.png" : "cutout-dark.png");
    } catch (error) {
      if (!inactive()) reportOnce("export", error, { tool: "cutout" });
      if (!inactive()) feedback.textContent = "Could not save this PNG. Try again.";
    } finally {
      if (cancelled()) feedback.textContent = "";
      if (!inactive()) setSaving(false);
    }
  });
  tag(exportButton, "vision.cutout_save_color");
  function preview(index) {
    color = ["", "#fff", "#222"][index];
    stage.style.background = color;
    exportButton.hidden = !color;
    if (color) exportButton.textContent = "Save with " + (index === 1 ? "white" : "dark") + " background";
    feedback.textContent = "";
    swatches.forEach((b, i) => b.setAttribute("aria-pressed", i === index));
  }
  preview(0);
  // The upscaler has a strict input budget. Show the actual conversion before
  // the user commits and keep the full transparent PNG available separately.
  // It always receives the transparent cutout, never the preview background.
  const scale = Math.min(1, 1024 / Math.max(width, height), Math.sqrt(600000 / (width * height)));
  const w = Math.max(1, Math.floor(width * scale)), h = Math.max(1, Math.floor(height * scale));
  const upscale = button(scale === 1 ? "Upscale transparent PNG" : "Resize to " + w + " × " + h + " and upscale transparent PNG", async () => {
    const revision = ctx.activation;
    upscale.disabled = true;
    try {
      let input = blob;
      if (scale < 1) {
        await pic.decode();
        if (inactive() || revision !== ctx.activation) return;
        const canvas = el("canvas");
        canvas.width = w;
        canvas.height = h;
        const g = canvas.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(pic, 0, 0, w, h);
        input = await png(canvas, true);
      }
      if (inactive() || revision !== ctx.activation) return;
      ctx.openLocal("upscale", new File([input], "cutout.png", { type: "image/png" }));
    } catch (error) {
      if (!inactive()) reportOnce("output", error, { tool: "cutout" });
      if (!inactive()) feedback.textContent = "Could not resize this image. Save the transparent PNG instead.";
    } finally {
      upscale.disabled = false;
    }
  });
  tag(upscale, "vision.cutout_upscale");
  const backgroundLabel = el("span", "", "Preview background");
  backgroundLabel.setAttribute("aria-hidden", "true");
  const backgrounds = line(backgroundLabel, ...swatches);
  backgrounds.setAttribute("role", "group");
  backgrounds.setAttribute("aria-label", "Preview background");
  const saves = line(tag(button("Save transparent PNG", () => save(blob, "cutout.png"), true), "vision.cutout_save_transparent"), exportButton);
  saves.setAttribute("role", "group");
  saves.setAttribute("aria-label", "Save");
  ctx.show(
    stage,
    line("Cutout", slide, reveal),
    backgrounds,
    saves,
    upscale,
    feedback,
  );
}
