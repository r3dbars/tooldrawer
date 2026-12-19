import { el, line, button, save, scrollSafe } from "./controls.js";
import { infer, executionBlocked } from "./inference.js";
import { control, modelTimer, reportError, setBackend } from "../ui/metrics.js";
import { classifyError, errorStatus, mirrorReason } from "../telemetry/vocab.js";
import { modelLabels } from "../telemetry/vocab.js";
import { claim, keep, prepareEngine } from "./warm.js";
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
  // Some webviews can decode a camera photo only through an image element. The
  // first failure is reported only if that fallback works, so a file neither
  // can read sends one error with a fixed code.
  let first;
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, { imageOrientation: "from-image" });
    } catch (e) {
      first = e;
    }
  }
  if (!(file instanceof Blob)) {
    const e = new Error("Could not open this photo. Try a JPG, PNG or WebP.");
    reportOnce("input_decode", fault("decode_failed", "EncodingError"), {}, e);
    markReported(first);
    throw e;
  }
  const image = el("img");
  const url = URL.createObjectURL(file);
  try {
    await new Promise((resolve, reject) => {
      image.onload = () => {
        if (first) reportOnce("input_decode", first, { fallback: true });
        resolve();
      };
      image.onerror = () => {
        const e = new Error("Could not open this photo. Try a JPG, PNG or WebP.");
        reportOnce("input_decode", fault("decode_failed", "EncodingError"), {}, e);
        markReported(first);
        reject(e);
      };
      image.src = url;
    });
    // Finish decoding while the object URL still exists; drawing a lazily
    // decoded image after revoking it can come out blank in some webviews.
    await image.decode?.().catch(() => {});
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Free a canvas's pixel memory now instead of waiting for garbage collection.
export function release(canvas) {
  if (canvas) canvas.width = canvas.height = 0;
}

// Read width and height from a PNG, JPEG, GIF or WebP header without decoding
// the pixels. Returns null when the header is not one of these or is cut off.
export function imageSize(bytes) {
  const b = bytes, n = b.length;
  const u16 = (i) => (b[i] << 8) | b[i + 1];
  const u32 = (i) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
  const le16 = (i) => b[i] | (b[i + 1] << 8);
  const le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
  const ascii = (i, len) => String.fromCharCode(...b.subarray(i, i + len));
  if (n >= 24 && b[0] === 0x89 && ascii(1, 3) === "PNG" && ascii(12, 4) === "IHDR")
    return { width: u32(16), height: u32(20) };
  if (n >= 10 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return { width: le16(6), height: le16(8) };
  if (n >= 30 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const kind = ascii(12, 4);
    if (kind === "VP8X") return { width: le24(24) + 1, height: le24(27) + 1 };
    if (kind === "VP8L" && b[20] === 0x2f) {
      const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
      return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (kind === "VP8 ") return { width: le16(26) & 0x3fff, height: le16(28) & 0x3fff };
    return null;
  }
  if (n >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    for (let i = 2; i + 9 < n; ) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      // Start of frame: baseline, progressive and the rarer coding modes.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return { width: u16(i + 7), height: u16(i + 5) };
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      i += 2 + u16(i + 2);
    }
  }
  return null;
}

// Check a photo's size from its header first, so an oversized image is turned
// away before it is decoded into memory. Decoding checks again afterwards.
async function precheck(source, validateSize) {
  if (!validateSize || typeof source?.slice !== "function") return;
  let size;
  try {
    size = imageSize(new Uint8Array(await source.slice(0, 256 * 1024).arrayBuffer()));
  } catch {
    return;
  }
  if (size?.width > 0 && size.height > 0) validateSize(size.width, size.height);
}

export async function raster(source, opaque = false, validateSize, { maxSide = 3200 } = {}) {
  if (!source) {
    const e = new Error("Could not open this photo. Try a JPG, PNG or WebP.");
    reportOnce("input_decode", fault("bad_format", "EncodingError"), {}, e);
    throw e;
  }
  const pdf = typeof source.getViewport === "function";
  if (!pdf) await precheck(source, validateSize);
  const canvas = el("canvas");
  const image = pdf ? source.getViewport({ scale: 1 }) : await decodePhoto(source);
  try {
    const width = image?.naturalWidth ?? image?.width;
    const height = image?.naturalHeight ?? image?.height;
    if (!(width > 0 && height > 0)) {
      const e = new Error("This page or image has no usable dimensions.");
      reportOnce("input_decode", fault("bad_format"), {}, e);
      throw e;
    }
    validateSize?.(width, height);
    const scale = Math.min(pdf ? 2 : 1, maxSide / Math.max(width, height));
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
    image?.close?.();
  }
}

export async function png(canvas, releaseAfter = false) {
  try {
    if (!canvas || !(canvas.width > 0 && canvas.height > 0) || typeof canvas.toBlob !== "function") {
      const e = new Error("Image too large to export.");
      reportOnce("output", fault("encode_failed"), {}, e);
      throw e;
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob?.size) {
      const e = new Error("Image too large to export.");
      reportOnce("output", fault("encode_failed"), {}, e);
      throw e;
    }
    return blob;
  } finally {
    if (releaseAfter && canvas) release(canvas);
  }
}
// Tesseract runs as WebAssembly in its own worker. While an OCR tool is open it
// keeps one loaded engine under "ocr:<tool id>": a job claims it and, after a
// clean run, keeps it for the next file. Cancelled, failed and timed-out jobs
// terminate theirs, and closing the tool releases the idle one.
const ocrKey = (tool) => "ocr:" + tool;
// Jobs that hold an engine, by tool. Preparing never competes with them.
const scanning = new Map();

// Settle with `work`, or reject when `signal` aborts or after `ms`.
function within(work, signal, timeouts, ms = 60000) {
  let timer, stop;
  return Promise.race([
    work,
    new Promise((_, reject) => {
      stop = () => reject(signal.reason);
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      if (ms) timer = setTimeout(() => {
        const e = new Error("Could not read the scan. Try a smaller image or check your connection.");
        timeouts?.add(e);
        reject(e);
      }, ms);
    }),
  ]).finally(() => {
    signal.removeEventListener("abort", stop);
    clearTimeout(timer);
  });
}

// Whether the library's IndexedDB store already holds the pinned English model.
// Like clear-ocr.js, never create the library's database.
function ocrCached(sha) {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open("keyval-store");
      req.onupgradeneeded = () => {
        req.transaction.abort();
        resolve(false);
      };
      req.onerror = req.onblocked = () => resolve(false);
      req.onsuccess = () => {
        const db = req.result;
        try {
          if (!db.objectStoreNames.contains("keyval")) return resolve(false);
          const get = db.transaction("keyval").objectStore("keyval").getKey("tooldrawer-ocr-" + sha + "/eng.traineddata");
          get.onsuccess = () => resolve(get.result !== undefined);
          get.onerror = () => resolve(false);
        } catch {
          resolve(false);
        } finally {
          db.close();
        }
      };
    } catch {
      resolve(false);
    }
  });
}

// One Tesseract worker. `log` receives library status for the job using it.
// `prepared` skips the fallback source and leaves failures to the job, which
// loads again and reports its own.
function startOCR(tool, prepared) {
  const control = new AbortController();
  const engine = {
    log: null,
    loaded: false,
    broken: false,
    terminate() {
      engine.broken = true;
      control.abort();
      engine.worker?.terminate();
    },
  };
  engine.ready = loadOCR(engine, tool, control.signal, prepared).then(() => {
    engine.loaded = true;
    return engine;
  });
  engine.ready.catch(() => {});
  return engine;
}

async function loadOCR(engine, tool, signal, prepared) {
  // Timeouts this load created, so telemetry can name them.
  const timeouts = new WeakSet();
  const timed = (work) => within(work, signal, timeouts);
  let load, stage = "model_fetch";
  const marked = new Set();
  const mark = (s, extra) => {
    if (marked.has(s)) return;
    marked.add(s);
    load.mark(s, { tool, ...extra });
  };
  try {
    // Tesseract's integer "best_int" English file, pinned in the manifest.
    load = engine.timer = modelTimer("ocr", { backend: "wasm", attempt: 1, ...modelLabels("tesseract", "q8", "tesseract.js@6.0.1") });
    mark("start");
    const { default: ocr } = await timed(import(cdn + "tesseract.js@6.0.1/dist/tesseract.esm.min.js"));
    signal.throwIfAborted();
    const { models } = await import("./model-manifest.js");
    signal.throwIfAborted();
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
              stage = "model_fetch";
              mark(status.includes("cache") ? "cache_hit" : "fetch_start");
            } else if (status === "loaded language traineddata") {
              stage = "model_session";
              mark("fetch_done");
            } else if (status === "initialized api") mark("session_created");
            engine.log?.(e);
          },
        }).then((loaded) => {
          // A timed-out or cancelled initialization can finish after its job ends.
          if (loading !== langPath || signal.aborted) loaded.terminate();
          else resolve(loaded);
        }, reject);
      });
    }
    const primary = "https://models.tooldrawer.app/v1/" + file.sha256;
    try {
      engine.worker = await timed(loadLanguage(primary).catch((error) => {
        if (executionBlocked(error) || prepared) throw error;
        signal.throwIfAborted();
        if (loading) {
          // The pinned copy failed. Record why, then try the library's own source.
          reportOnce("model_fetch", error, { tool, model_id: "ocr", backend: "wasm", attempt: 1, fallback: true });
          load.mark("fallback", { tool, attempt: 2, fallback: true,
            fallback_reason: mirrorReason(classifyError(error), errorStatus(error)) });
          marked.clear();
          marked.add("start");
          return loadLanguage(models.tesseract.base);
        }
      }));
    } finally {
      loading = undefined;
    }
    signal.throwIfAborted();
    stage = "model_session";
    await timed(engine.worker.setParameters({ preserve_interword_spaces: "1" }));
    signal.throwIfAborted();
    load.done({ tool });
    setBackend("wasm", undefined, tool);
    // A worker that crashes while idle is never handed to another job.
    engine.worker.worker?.addEventListener?.("error", () => (engine.broken = true));
  } catch (error) {
    // A prepared load that fails leaves the report to the job that loads again.
    if (signal.aborted || prepared) load.mark("cancelled", { tool });
    else {
      // Tesseract rejects with a string when no language source works.
      markReported(error);
      load.fail(timeouts.has(error) ? fault("timeout", "TimeoutError") : error, executionBlocked(error) ? "model_session" : stage, { tool });
    }
    throw error;
  }
}

// Tesseract's heap grows with the page and never shrinks: about 40 MB after a
// 2 MP page and 150 MB after 8 MP. Phones and smaller devices keep an engine
// only after small pages and release it after larger ones, as every job did before.
function roomy(pixels, n = navigator) {
  return pixels <= 2.5e6 || !(/Android|iPhone|iPad|iPod/.test(n.userAgent) || n.maxTouchPoints > 1 || n.deviceMemory < 8);
}

// Load the open tool's OCR engine early, only from the English model this
// browser already cached. Opening a tool never downloads the model, and a
// scan that already started loads its own engine.
export async function prepareOCR(tool) {
  try {
    if (scanning.get(tool)) return;
    const { models } = await import("./model-manifest.js");
    if (!(await ocrCached(models.tesseract.files["eng.traineddata.gz"].sha256)) || scanning.get(tool)) return;
    prepareEngine(ocrKey(tool), () => startOCR(tool, true));
  } catch {
    // A job loads the engine as usual.
  }
}

const isPDF = (file) => /\.pdf$/i.test(file.name) || file.type === "application/pdf";
export async function scanFiles(ctx, files, visit) {
  let engine, healthy = true, largest = 0, currentName;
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
    largest = Math.max(largest, canvas.width * canvas.height);
    const input = await png(canvas, !redact);
    ctx.signal.throwIfAborted();
    const data = await recognize(input);
    ctx.signal.throwIfAborted();
    const lines = (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
    scanned++;
    if (!data.text.trim()) blank++;
    await visit({ name, canvas: redact ? canvas : undefined, text: data.text.trim(), lines });
  }
  const log = (e) => {
    if (!ctx.signal.aborted && e?.status === "recognizing text") ctx.status("Scanning " + currentName, e.progress);
  };
  // Use the tool's idle engine, or wait for the one it is preparing. Load a
  // new one when there is none or preparing it failed.
  async function start() {
    const held = claim(ocrKey(tool));
    if (held && !held.broken) {
      engine = held;
      engine.log = log;
      try {
        return await within(held.ready, ctx.signal, null, 0);
      } catch {
        ctx.signal.throwIfAborted();
        held.terminate();
      }
    } else held?.terminate();
    engine = startOCR(tool, false);
    engine.log = log;
    engine.own = true;
    await within(engine.ready, ctx.signal, null, 0);
  }
  let starting;
  const begin = () => {
    starting ??= start().catch((error) => {
      healthy = false;
      throw error;
    });
    starting.catch(() => {});
    return starting;
  };
  async function recognize(input) {
    if (!engine?.loaded) {
      const ready = begin();
      if (!engine?.loaded) ctx.status("Loading English text recognition…");
      await ready;
    }
    ctx.signal.throwIfAborted();
    const blocks = redact || (ctx.tool.id === "spreadsheet" && ctx.mode !== "receipts");
    let data;
    try {
      ({ data } = await within(engine.worker.recognize(input, {}, { text: true, blocks }), ctx.signal, timeouts));
    } catch (error) {
      healthy = false;
      if (!ctx.signal.aborted) reportOnce("model_infer", described(error), { tool, model_id: "ocr", backend: "wasm" }, error);
      throw error;
    }
    // A prepared or reused engine finished loading before this job.
    if (engine.own) engine.timer.mark("first_infer", { tool });
    return data;
  }
  scanning.set(tool, (scanning.get(tool) || 0) + 1);
  // Photos, and scanned pages for Redact and Searchable PDF, always need OCR:
  // load the engine while the first file decodes. Other PDFs may have text.
  if (files.some((f) => /^image\//.test(f.type) || (redact && isPDF(f)))) begin();
  try {
    for (const file of files) {
      ctx.status("Reading " + file.name);
      if (isPDF(file))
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
    scanning.set(tool, scanning.get(tool) - 1);
    if (engine) {
      engine.log = null;
      // Keep a healthy engine for the tool's next file while it stays open.
      if (!healthy || ctx.signal.aborted || !engine.loaded || engine.broken || !roomy(largest) || !keep(ocrKey(tool), engine))
        engine.terminate();
    }
  }
}
async function flatten(pic, color) {
  const canvas = el("canvas");
  try {
    if (!(pic.naturalWidth > 0 && pic.naturalHeight > 0)) {
      const e = new Error("This cutout has no usable dimensions.");
      reportOnce("export", fault("bad_format"), { tool: "cutout" }, e);
      throw e;
    }
    canvas.width = pic.naturalWidth;
    canvas.height = pic.naturalHeight;
    const c = canvas.getContext("2d");
    if (!c) {
      const e = new Error("Could not allocate image memory. Try a smaller image.");
      reportOnce("export", fault("out_of_memory"), { tool: "cutout" }, e);
      throw e;
    }
    c.fillStyle = color;
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.drawImage(pic, 0, 0);
    return await png(canvas);
  } finally {
    release(canvas);
  }
}
// The upscaler takes at most 1,024 px on the long side and 600,000 pixels.
// A larger cutout would be shrunk before upscaling, so the result could come
// out smaller than the cutout itself: offer the handoff only up to 1,024 px.
// Within that, report the exact size it is resized to before the person taps.
export function upscaleOffer(width, height) {
  if (!(width > 0 && height > 0) || Math.max(width, height) > 1024) return null;
  const scale = Math.min(1, Math.sqrt(600000 / (width * height)));
  return { scale, w: Math.max(1, Math.floor(width * scale)), h: Math.max(1, Math.floor(height * scale)) };
}

export async function cutout(ctx, file) {
  // Keep a 12 MP phone photo at full size. 4096 px also stays inside the
  // largest canvas Safari allows.
  let source;
  const original = await raster(file, false, (w, h) => (source = { w, h }), { maxSide: 4096 });
  if (ctx.signal.aborted) {
    release(original);
    ctx.signal.throwIfAborted();
  }
  const { width, height } = original;
  // Pass the PNG Blob directly into the worker instead of a blob: URL so
  // sandboxed chat iframes that block worker fetch("blob:...") still decode it.
  const input = await png(original, true);
  const url = ctx.url(input);
  const blob = await infer(ctx, "cutout", input);
  ctx.measure?.("cutout_images", 1, blob?.size ? 0 : 1);
  const stage = el("div", "checker"),
    pic = el("img"),
    before = el("img", "before"),
    slide = el("input"),
    reveal = el("span");
  pic.decoding = "async";
  pic.src = ctx.url(blob);
  pic.alt = "Transparent cutout";
  // The pressed button is gone when the result appears: the shell moves focus
  // here, so a screen reader names the result instead of staying silent.
  stage.tabIndex = 0;
  stage.setAttribute("role", "group");
  stage.setAttribute("aria-label", "Cutout preview");
  stage.setAttribute("data-focus-result", "");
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
  // It always receives the transparent cutout, never the preview background.
  const offer = upscaleOffer(width, height);
  const { scale, w, h } = offer || {};
  const upscale = offer && button(scale === 1 ? "Upscale transparent PNG" : "Resize to " + w + " × " + h + " and upscale transparent PNG", async () => {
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
  if (upscale) tag(upscale, "vision.cutout_upscale");
  const backgroundLabel = el("span", "", "Preview background");
  backgroundLabel.setAttribute("aria-hidden", "true");
  const backgrounds = line(backgroundLabel, ...swatches);
  backgrounds.setAttribute("role", "group");
  backgrounds.setAttribute("aria-label", "Preview background");
  const saves = line(tag(button("Save transparent PNG", () => save(blob, "cutout.png"), true), "vision.cutout_save_transparent"), exportButton);
  saves.setAttribute("role", "group");
  saves.setAttribute("aria-label", "Save");
  // Say so when a photo larger than 4096 px was reduced.
  const reduced = width < source.w ? [el("div", "note", `Saved at ${width} × ${height}. Your photo is ${source.w} × ${source.h}.`)] : [];
  ctx.show(
    stage,
    ...reduced,
    line("Cutout", slide, reveal),
    backgrounds,
    saves,
    ...(upscale ? [upscale] : []),
    feedback,
  );
}
