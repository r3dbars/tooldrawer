import { el, line, button, encodePng, outputName, save, scrollSafe } from "./controls.js";
import { cutoutOnGpu, infer } from "./inference.js";
import { control, reportError } from "../ui/metrics.js";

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
    for (let i = 2; i + 3 < n; ) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1];
      if (marker === 0xff) {
        i++;
        continue;
      }
      if (marker === 0xd9 || marker === 0xda) return null;
      // Start of frame: baseline, progressive and the rarer coding modes.
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return i + 9 <= n ? { width: u16(i + 7), height: u16(i + 5) } : null;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = u16(i + 2);
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return null;
}

function isHeicOrAvif(source, bytes) {
  if (bytes && bytes.length >= 12) {
    const box = String.fromCharCode(...bytes.subarray(4, 8));
    const brand = String.fromCharCode(...bytes.subarray(8, 12));
    if (box === "ftyp" && /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs|mif1|msf1|avif|avis)$/i.test(brand)) return true;
  }
  return /^image\/(heic|heif|avif)/i.test(source?.type || "") || /\.(heic|heif|avif)$/i.test(source?.name || "");
}

function mobileDevice(n = globalThis.navigator) {
  return !!n && (/Android|iPhone|iPad|iPod/.test(n.userAgent || "") || n.maxTouchPoints > 1 || n.deviceMemory < 8);
}

// Check a photo's size from its header first, so an oversized image is turned
// away before it is decoded into memory. Decoding checks again afterwards.
async function precheck(source, validateSize, maxPixels) {
  if (!validateSize) return;
  let bytes = null, size = null;
  if (typeof source?.slice === "function") {
    try {
      bytes = new Uint8Array(await source.slice(0, 512 * 1024).arrayBuffer());
      size = imageSize(bytes);
    } catch {
      return;
    }
  }
  if (size?.width > 0 && size.height > 0) {
    validateSize(size.width, size.height);
    return;
  }
  // When a tool only accepts small crops (such as Image Upscaler) and the
  // header did not expose dimensions, reject large HEIC/AVIF or huge
  // unknown-header files before decoding them into mobile RAM.
  if (maxPixels > 0 && maxPixels <= 1e6 && source?.size > 0) {
    const mobile = mobileDevice();
    const heicAvif = isHeicOrAvif(source, bytes);
    const limit = heicAvif ? (mobile ? 1e6 : 2e6) : mobile ? 2e6 : Infinity;
    if (source.size > limit) {
      throw Object.assign(
        new Error("This photo is too large to upscale on this device. Try a smaller crop as JPG, PNG or WebP (up to 1,024 px per side and 600,000 pixels total)."),
        { code: "too_large" },
      );
    }
  }
}

// A PNG that is still being copied has a good header, and browsers draw the rows
// that arrived without an error. A whole one ends in an IEND chunk, so the last
// 12 bytes settle it. When something else is there, such as data added after the
// picture, step from chunk to chunk by length and look for IEND.
const IEND = 0x49454e44;
export async function cutOffPng(file, head) {
  const read = async (from, to) => new DataView(await file.slice(from, to).arrayBuffer());
  head ??= await read(0, 8);
  if (head.byteLength < 8 || head.getUint32(0) !== 0x89504e47 || head.getUint32(4) !== 0x0d0a1a0a) return false;
  const tail = await read(-12);
  if (tail.byteLength === 12 && tail.getUint32(0) === 0 && tail.getUint32(4) === IEND) return false;
  // Skip large chunks without ever loading the whole picture into memory.
  let block, base = 0;
  for (let at = 8; at + 8 <= file.size;) {
    if (!block || at + 8 > base + block.byteLength) {
      base = at;
      block = await read(base, base + 65536);
    }
    const size = block.getUint32(at - base);
    if (!size && block.getUint32(at - base + 4) === IEND) return false;
    at += 12 + size;
  }
  return true;
}
// A WebP states its own length in its first 12 bytes. Anything after it is fine.
export async function cutOffWebp(file, head) {
  head ??= new DataView(await file.slice(0, 12).arrayBuffer());
  return head.byteLength === 12 && head.getUint32(0) === 0x52494646 && head.getUint32(8) === 0x57454250 &&
    8 + head.getUint32(4, true) > file.size;
}
// A GIF has no total length, but each block states its own. Step to the end of
// the first picture, the only one these tools use. Later frames, the end marker
// and data added after the picture don't matter.
export async function cutOffGif(file, head) {
  let block = new Uint8Array(head?.buffer ?? await file.slice(0, 12).arrayBuffer()), base = 0;
  if (!/^GIF8[79]a/.test(String.fromCharCode(...block.subarray(0, 6)))) return false;
  const byte = async (at) => {
    if (at < file.size && at >= base + block.length) {
      base = at;
      block = new Uint8Array(await file.slice(at, at + 65536).arrayBuffer());
    }
    return block[at - base]; // undefined past the end of the file
  };
  const colors = (flags) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  let at = 13 + colors(await byte(10));
  for (;;) {
    const kind = await byte(at), picture = kind === 0x2c;
    if (picture) at += 11 + colors(await byte(at + 9));
    else if (kind === 0x21) at += 2;
    else return kind === undefined; // anything else is for the decoder
    let size, last;
    while ((size = await byte(at))) at += 1 + (last = size);
    // If a short block ends exactly at EOF, the picture may be complete
    // except for the terminator. Let the decoder decide.
    if (size === undefined) return !(picture && at === file.size && last < 255);
    if (picture) return false;
    at++;
  }
}
async function refuseCutOff(source) {
  if (!(source instanceof Blob)) return;
  // A file that cannot be read says nothing here. Decoding it gives the reason.
  let kind;
  try {
    const head = new DataView(await source.slice(0, 12).arrayBuffer());
    if (await cutOffPng(source, head)) kind = "PNG";
    else if (await cutOffWebp(source, head)) kind = "WebP";
    else if (await cutOffGif(source, head)) kind = "GIF";
  } catch { return; }
  if (!kind) return;
  const e = new Error("This " + kind + " is incomplete. If it is still copying or downloading, wait for it to finish, then choose it again.");
  e.name = "EncodingError"; // the drawer's Retry then opens the file picker
  reportOnce("input_decode", fault("truncated", "EncodingError"), {}, e);
  throw e;
}

// `apart` draws on a canvas that is not part of the page and stays out of GPU
// memory. When a driver or the browser restarts the GPU, it keeps its picture
// and every canvas element is cleared.
export async function raster(source, opaque = false, validateSize, { maxSide = 3200, maxPixels, apart } = {}) {
  if (!source) {
    const e = new Error("Could not open this photo. Try a JPG, PNG or WebP.");
    reportOnce("input_decode", fault("bad_format", "EncodingError"), {}, e);
    throw e;
  }
  const pdf = typeof source.getViewport === "function";
  if (!pdf) {
    await precheck(source, validateSize, maxPixels);
    await refuseCutOff(source);
  }
  const canvas = apart ? new OffscreenCanvas(1, 1) : el("canvas");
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
    const c = canvas.getContext("2d", apart && { willReadFrequently: true });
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
    if (!canvas || !(canvas.width > 0 && canvas.height > 0) || typeof (canvas.convertToBlob ?? canvas.toBlob) !== "function") {
      const e = new Error("Image too large to export.");
      reportOnce("output", fault("encode_failed"), {}, e);
      throw e;
    }
    // Only an OffscreenCanvas has convertToBlob. Firefox gives it an old toBlob
    // too, which never calls back. Safari encodes a page canvas on the page's
    // own thread and freezes it, so try a worker first.
    const blob = canvas.convertToBlob
      ? await canvas.convertToBlob()
      : await encodePng(canvas) ?? await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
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
// Draw finished pixels on a canvas and free the originals.
function paint(pixels) {
  const canvas = el("canvas");
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const c = canvas.getContext("2d");
  try {
    if (!c) {
      const e = new Error("Could not allocate image memory. Try a smaller image.");
      reportOnce("output", fault("out_of_memory"), { tool: "cutout" }, e);
      throw e;
    }
    c.drawImage(pixels, 0, 0);
    return canvas;
  } finally {
    pixels.close?.();
  }
}
// Whether anything on a canvas is more solid than clear. Look from the middle
// down, then from the top, and stop at the first such pixel.
function solid(canvas) {
  try {
    const { width, height } = canvas, c = canvas.getContext("2d"), rows = 64, strips = Math.ceil(height / rows);
    for (let k = 0; k < strips; k++) {
      const y = ((k + (strips >> 1)) % strips) * rows, { data } = c.getImageData(0, y, width, Math.min(rows, height - y));
      for (let i = 3; i < data.length; i += 4) if (data[i] > 127) return true;
    }
    return false;
  } catch {
    // Pixels that cannot be read say nothing about the picture.
    return true;
  }
}
async function flatten(pic, color) {
  const canvas = el("canvas");
  try {
    if (!(pic.width > 0 && pic.height > 0)) {
      const e = new Error("This cutout has no usable dimensions.");
      reportOnce("export", fault("bad_format"), { tool: "cutout" }, e);
      throw e;
    }
    canvas.width = pic.width;
    canvas.height = pic.height;
    const c = canvas.getContext("2d");
    if (!c) {
      const e = new Error("Could not allocate image memory. Try a smaller image.");
      reportOnce("export", fault("out_of_memory"), { tool: "cutout" }, e);
      throw e;
    }
    c.fillStyle = color;
    c.fillRect(0, 0, canvas.width, canvas.height);
    c.drawImage(pic, 0, 0);
    const made = await png(canvas);
    // It was filled edge to edge, so a clear one was cleared by a GPU restart.
    if (!solid(canvas)) throw fault("encode_failed");
    return made;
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
  let original = await raster(file, false, (w, h) => (source = { w, h }), { maxSide: 4096 });
  if (ctx.signal.aborted) {
    release(original);
    ctx.signal.throwIfAborted();
  }
  const { width, height } = original;
  // `pic` is the cutout on screen, `blob` its PNG and `input` the photo as a
  // PNG. The GPU returns pixels, so its picture shows before either is encoded.
  // `subject` says whether there is anything to see in it.
  let pic, blob, input, before, subject;
  const pixels = await cutoutOnGpu(ctx, original).catch((e) => {
    release(original);
    throw e;
  });
  // Read the file again, for when a GPU restart cleared the canvas with the photo.
  const reread = () => raster(file, false, undefined, { maxSide: 4096, apart: true });
  if (pixels) {
    before = original;
    ctx.cleanup(() => release(before));
    pic = paint(pixels);
    subject = solid(pic);
    // With the photo blank too, the GPU restarted and nothing said so.
    if (!subject && !solid(original)) pic = before = null;
    else ctx.measure?.("cutout_images", 1, 0);
  }
  if (!pic) {
    if (pixels || ctx.gpuFailed) {
      release(original);
      original = await reread();
    }
    // Pass the PNG Blob directly into the worker instead of a blob: URL so
    // sandboxed chat iframes that block worker fetch("blob:...") still decode it.
    input = await png(original, true);
    blob = await infer(ctx, "cutout", input);
    ctx.measure?.("cutout_images", 1, blob?.size ? 0 : 1);
    if (!blob || !blob.size) {
      const e = new Error("Could not create the cutout image. Try a smaller photo or retry.");
      reportOnce("output", fault("encode_failed"), { tool: "cutout" }, e);
      throw e;
    }
    // Chat sandboxes can block blob: images even after successful inference.
    // Decode the PNG directly, and reuse these pixels for colored exports.
    pic = await raster(blob, false, undefined, { maxSide: 4096 });
    subject = solid(pic);
  }
  ctx.cleanup(() => release(pic));
  ctx.signal.throwIfAborted();
  const stage = el("div", "checker"),
    slide = el("input"),
    reveal = el("span");
  pic.setAttribute("role", "img");
  pic.setAttribute("aria-label", "Transparent cutout");
  stage.append(pic);
  // The pressed button is gone when the result appears: the shell moves focus
  // here, so a screen reader names the result instead of staying silent.
  stage.tabIndex = 0;
  stage.setAttribute("role", "group");
  stage.setAttribute("aria-label", "Cutout preview");
  stage.setAttribute("data-focus-result", "");
  slide.type = "range";
  slide.value = 0;
  slide.setAttribute("aria-label", "Reveal original photo");
  scrollSafe(slide);
  watchSlider(slide, "vision.cutout_compare", "cutout");
  reveal.style.minWidth = "12ch";
  // Defer a second full-size decode until a comparison starts.
  let loading = false;
  const clip = () => "inset(0 " + (100 - slide.value) + "% 0 0)";
  async function loadOriginal() {
    if (before?.parentNode || loading) return;
    loading = true;
    try {
      if (!before) {
        before = await raster(input, false, undefined, { maxSide: 4096 });
        ctx.cleanup(() => release(before));
        restore(before, reread);
      }
      if (ctx.signal.aborted) return;
      before.className = "before";
      before.setAttribute("aria-hidden", "true");
      before.style.clipPath = clip();
      stage.append(before);
    } catch {
      if (ctx.signal.aborted) return;
      slide.value = 0;
      reveal.textContent = "Comparison unavailable. Try again.";
      slide.setAttribute("aria-valuetext", reveal.textContent);
    } finally {
      loading = false;
    }
  }
  slide.addEventListener("pointerdown", loadOriginal, { once: true });
  slide.oninput = () => {
    if (slide.value > 0) loadOriginal();
    if (before) before.style.clipPath = clip();
    reveal.textContent = slide.value + "% original";
    slide.setAttribute("aria-valuetext", reveal.textContent);
  };
  slide.oninput();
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
  let saving = false;
  function setSaving(busy) {
    saving = busy;
    for (const item of [...swatches, transparentButton, exportButton]) item.disabled = busy;
  }
  const transparentButton = button("Save transparent PNG", async () => {
    if (saving || transparentButton.disabled || inactive()) return;
    const revision = ctx.activation;
    const cancelled = () => inactive() || ctx.activation !== revision;
    setSaving(true);
    feedback.textContent = "";
    try {
      await save(await encoded(), outputName(file.name, "cutout.png"));
    } catch (error) {
      if (!inactive()) reportOnce("export", error, { tool: "cutout" });
      if (!inactive()) feedback.textContent = "Could not save this PNG. Try again.";
    } finally {
      if (cancelled()) feedback.textContent = "";
      if (!inactive()) setSaving(false);
    }
  }, true);
  tag(transparentButton, "vision.cutout_save_transparent");
  transparentButton.setAttribute("data-focus-result", "");
  const exportButton = button("Save with selected color", async () => {
    if (!color || saving || exportButton.disabled || inactive()) return;
    const revision = ctx.activation;
    const cancelled = () => inactive() || ctx.activation !== revision;
    setSaving(true);
    feedback.textContent = "Preparing PNG…";
    try {
      const result = await flatten(await picture(), color);
      if (cancelled()) return;
      feedback.textContent = "";
      await save(result, outputName(file.name, color === "#fff" ? "cutout-white.png" : "cutout-dark.png"));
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
    stage.style.border = index === 1 ? "1px solid var(--line, #e2ddd5)" : "1px solid transparent";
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
      let input;
      if (scale === 1) input = await encoded();
      else {
        const canvas = el("canvas");
        canvas.width = w;
        canvas.height = h;
        const g = canvas.getContext("2d");
        g.imageSmoothingQuality = "high";
        g.drawImage(await picture(), 0, 0, w, h);
        input = await png(canvas, true);
      }
      if (inactive() || revision !== ctx.activation) return;
      ctx.openLocal("upscale", new File([input], outputName(file.name, "cutout.png"), { type: "image/png" }));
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
  const saves = line(transparentButton, exportButton);
  saves.setAttribute("role", "group");
  saves.setAttribute("aria-label", "Save");
  // Say so when a photo larger than 4096 px was reduced, or when the model found nothing to keep.
  const notes = [];
  if (width < source.w || height < source.h) notes.push(`Saved at ${width} × ${height}. Your photo is ${source.w} × ${source.h}.`);
  if (!subject) notes.push("No clear subject found. Try a photo where the subject stands out.");
  // Encode once the picture is up, so a save has it ready. A failed attempt
  // reports itself and is tried again by the save.
  const encoded = () => blob ??= png(pic).then((made) => {
    // A PNG of a picture that has gone is not the picture.
    if (subject && !inactive() && !solid(pic)) throw fault("encode_failed");
    return made;
  }).catch((e) => {
    blob = null;
    throw e;
  });
  // A GPU restart clears every canvas on the page without an error. Draw from
  // the PNG while the picture is gone, and put it back once the browser can.
  const saved = async () => raster(await encoded(), false, undefined, { maxSide: 4096, apart: true });
  const picture = async () => !subject || solid(pic) ? pic : saved();
  function restore(canvas, source) {
    canvas.addEventListener("contextrestored", async () => {
      try {
        const copy = await source();
        if (!inactive()) canvas.getContext("2d").drawImage(copy, 0, 0);
        release(copy);
      } catch {
        feedback.textContent = "This picture was cleared. Choose the photo again.";
      }
    });
  }
  restore(pic, saved);
  if (before) restore(before, reread);
  ctx.show(
    stage,
    ...notes.map((text) => el("div", "note", text)),
    line("Cutout", slide, reveal),
    backgrounds,
    saves,
    ...(upscale ? [upscale] : []),
    feedback,
  );
  if (!blob) setTimeout(() => {
    if (!inactive()) encoded().catch(() => {});
  }, 50);
}
