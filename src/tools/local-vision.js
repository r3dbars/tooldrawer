import { el, line, button, save, focusIfLost } from "./controls.js";
import { outputName } from "./output-name.js";
import { encodePng } from "./encode-png.js";
import { cutoutOnGpu, infer } from "./inference.js";
import { isAlphaSilhouette } from "./cutout-interior.js";
import { MAX_UPSCALE_PIXELS, MAX_UPSCALE_SIDE } from "./limits.js";
import { handheld, limitedDevice } from "./device.js";
import { heifDisplaySize, looksLikeHeif, shouldDecodeHevc } from "./heif.js";
import { loadCheck } from "./load-check.js";
import { control, reportError } from "../ui/metrics.js";
import { markReported, wasReported } from "../telemetry/reported.js";

const PHOTO = "Try a JPG, PNG, WebP or HEIC photo.";

// Report `err` at `stage` unless it was already reported. `thrown` is the
// product error that carries on to the caller when `err` only describes it.
export function reportOnce(stage, err, data, thrown = err) {
  try {
    if (wasReported(thrown) || wasReported(err)) return;
    markReported(thrown);
    markReported(err);
    const quiet = err?.name === "AbortError" || thrown?.name === "AbortError";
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
    let start = null, steps = 0, pointer;
    const clock = () => globalThis.performance?.now?.() ?? Date.now();
    input.addEventListener("pointerdown", e => {
      if (e.button !== 0 || start !== null) return;
      pointer = e.pointerId;
      start = clock();
    });
    const cancel = e => { if (e.pointerId === pointer) start = null; };
    input.addEventListener("pointercancel", cancel);
    input.addEventListener("lostpointercapture", cancel);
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
function unreadablePhoto(first, code = "decode_failed") {
  const error = Object.assign(new Error("Could not open this photo. " + PHOTO), { code });
  reportOnce("input_decode", fault(code, "EncodingError"), {}, error);
  if (first) markReported(first);
  return error;
}

async function decodePhoto(file, peek, maxSide, job) {
  // Safari and iOS decode HEIC natively. Chrome often cannot, so a failed
  // bitmap or <img> load can still succeed through WebCodecs + the OS HEVC
  // decoder, loaded only for that file.
  let first;
  const size = peek && heifDisplaySize(peek);
  const bitmapOpts = { imageOrientation: "from-image" };
  if (size && maxSide > 0) {
    const scale = Math.min(1, maxSide / Math.max(size.width, size.height));
    if (scale < 1) {
      bitmapOpts.resizeWidth = Math.max(1, Math.round(size.width * scale));
      bitmapOpts.resizeHeight = Math.max(1, Math.round(size.height * scale));
      bitmapOpts.resizeQuality = "high";
    }
  }
  if (typeof createImageBitmap === "function") {
    try {
      return await createImageBitmap(file, bitmapOpts);
    } catch (e) {
      first = e;
    }
    if (bitmapOpts.resizeWidth) {
      try { return await createImageBitmap(file, { imageOrientation: "from-image" }); }
      catch (e) { first ??= e; }
    }
  }
  if (typeof ImageDecoder === "function" && file instanceof Blob && looksLikeHeif(peek)) {
    let decoder;
    try {
      let type = file.type || "image/heic";
      if (type === "application/octet-stream" && shouldDecodeHevc(peek)) type = "image/heic";
      decoder = new ImageDecoder({ data: file.stream(), type });
      const { image } = await decoder.decode();
      if (first) reportOnce("input_decode", first, { fallback: true });
      return image;
    } catch (e) {
      first ??= e;
    } finally {
      decoder?.close();
    }
  }
  if (!(file instanceof Blob)) throw unreadablePhoto(first);
  if (first && peek?.[0] === 0x89 && await (await imageCopy(job)).damagedPng(file).catch(() => false)) throw unreadablePhoto(first);
  const image = el("img");
  const url = URL.createObjectURL(file);
  let drew = false;
  try {
    drew = await new Promise((resolve) => {
      image.onload = () => resolve(image.naturalWidth > 0);
      image.onerror = () => resolve(false);
      image.src = url;
    });
    if (drew) {
      // An image with a good header but damaged pixels can fire load and
      // still fail to decode. Check while its object URL is available.
      try { await image.decode?.(); }
      catch (e) { first ??= e; drew = false; }
      if (drew) {
        if (first) reportOnce("input_decode", first, { fallback: true });
        return image;
      }
    }
  } finally {
    URL.revokeObjectURL(url);
  }
  if (shouldDecodeHevc(peek, file)) {
    try {
      const bytes = file.size && peek && peek.length >= file.size ? peek : new Uint8Array(await file.arrayBuffer());
      const decoded = await (await import("./heic-decode.js")).decodeHeic(bytes, { maxSide });
      if (first) reportOnce("input_decode", first, { fallback: true });
      return decoded;
    } catch (e) {
      if (e?.name === "HeicUnsupportedError") {
        reportOnce("input_decode", fault("unsupported_format", "EncodingError"), {}, e);
        markReported(first);
        throw e;
      }
      first ??= e;
    }
  }
  throw unreadablePhoto(first);
}

// The before and after view. It loads beside the job, and a picture is whole without it.
export const compareView = tool => import("../ui/components/image-compare.js").catch(error => {
  reportError("network", error, { tool, fallback: true, err_site: "lazy_chunk" });
});

// A picture's size, as people read it.
export const dimensions = (w, h) => w.toLocaleString("en-US") + " × " + h.toLocaleString("en-US");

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
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        const len = u16(i + 2);
        // Eight fixed bytes including the length, then three per component.
        if (len < 11 || i + 2 + len > n || len !== 8 + 3 * b[i + 9]) return null;
        return { width: u16(i + 7), height: u16(i + 5) };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
        i += 2;
        continue;
      }
      const len = u16(i + 2);
      if (len < 2) return null;
      i += 2 + len;
    }
  }
  return heifDisplaySize(b);
}

function isHeicOrAvif(source, bytes) {
  if (looksLikeHeif(bytes)) return true;
  return /^image\/(heic|heif|avif)/i.test(source?.type || "") || /\.(heic|heif|avif)$/i.test(source?.name || "");
}

// How many pixels Image Upscaler takes on this device.
export const upscalePixels = () => handheld() ? MAX_UPSCALE_PIXELS : MAX_UPSCALE_SIDE ** 2;

// Check a photo's size from its header first, so an oversized image is turned
// away before it is decoded into memory. Decoding checks again afterwards.
function precheck(source, bytes, validateSize, maxPixels) {
  if (!validateSize) return;
  const size = bytes && imageSize(bytes);
  if (size?.width > 0 && size.height > 0) {
    validateSize(size.width, size.height);
    return;
  }
  // When a tool only accepts small crops (such as Image Upscaler) and the
  // header did not expose dimensions, reject large HEIC/AVIF or huge
  // unknown-header files before decoding them into mobile RAM.
  if (maxPixels <= MAX_UPSCALE_SIDE ** 2 && source?.size > 0) {
    const limited = limitedDevice();
    const heicAvif = isHeicOrAvif(source, bytes);
    const limit = heicAvif ? (limited ? 1e6 : 2e6) : limited ? 2e6 : Infinity;
    if (source.size > limit) {
      throw Object.assign(
        new Error("This photo is too large to upscale on this device. Try a smaller crop."),
        { code: "too_large" },
      );
    }
  }
}

const loadImageCopy = () => import("./image-copy.js");
const imageCopy = job => loadCheck(loadImageCopy, job);
// Most whole pictures show it in their last bytes, and other formats have no
// check. Only a file that doesn't needs the full check.
async function endsWhole(source, head) {
  if (head.byteLength < 12) return false;
  const kind = head.getUint32(0), jpeg = kind >>> 8 === 0xffd8ff;
  if (kind === 0x52494646) return 8 + head.getUint32(4, true) <= source.size; // RIFF
  if (kind !== 0x89504e47 && !jpeg) return kind !== 0x47494638; // GIF8
  const tail = new DataView(await source.slice(-12).arrayBuffer());
  return jpeg ? tail.getUint16(10) === 0xffd9 : !tail.getUint32(0) && tail.getUint32(4) === 0x49454e44;
}
async function refuseCutOff(source, bytes, job) {
  if (!(source instanceof Blob) || !bytes) return;
  // A file that cannot be read says nothing here. Decoding it gives the reason.
  const head = new DataView(bytes.buffer, bytes.byteOffset, Math.min(12, bytes.length));
  if (await endsWhole(source, head).catch(() => true)) {
    // Have the full check ready if the next photo needs it with no connection.
    loadImageCopy().catch(() => {});
    return;
  }
  const kind = await (await imageCopy(job)).incompleteImage(source, head).catch(() => null);
  if (!kind) return;
  const e = new Error("This " + kind + " is incomplete. If it is still copying or downloading, wait for it to finish, then choose it again.");
  e.name = "EncodingError"; // the drawer's Retry then opens the file picker
  reportOnce("input_decode", fault("truncated", "EncodingError"), {}, e);
  throw e;
}

// Read the start of a photo and turn away one that is too big or half copied.
async function readHeader(source, validateSize, { maxPixels, job }) {
  if (!source) throw unreadablePhoto(null, "bad_format");
  // Share one bounded read across size checks, format checks and decoding.
  let header;
  if (typeof source.slice === "function") {
    try { header = new Uint8Array(await source.slice(0, 512 * 1024).arrayBuffer()); }
    catch {} // Let the decoder explain a file it cannot read.
  }
  precheck(source, header, validateSize, maxPixels);
  await refuseCutOff(source, header, job);
  return header;
}

// Say what is wrong with a photo while the model is still downloading. The
// decoded picture is let go at once, so a phone never holds it during the wait.
export async function checkPhoto(source, validateSize, { maxPixels, job } = {}) {
  const header = await readHeader(source, validateSize, { maxPixels, job });
  // HEIC can take a decoder of its own and a lot of memory. Open it once, later.
  if (isHeicOrAvif(source, header)) return;
  const image = await decodePhoto(source, header, 0, job);
  try { validateSize?.(image.naturalWidth ?? image.width, image.naturalHeight ?? image.height); }
  finally { image.close?.(); }
}

// `apart` draws on a canvas that is not part of the page and stays out of GPU
// memory. When a driver or the browser restarts the GPU, it keeps its picture
// and every canvas element is cleared.
export async function raster(source, validateSize, { maxSide = 3200, maxPixels, apart, job } = {}) {
  const header = await readHeader(source, validateSize, { maxPixels, job });
  const canvas = apart ? new OffscreenCanvas(1, 1) : el("canvas");
  const image = await decodePhoto(source, header, maxSide, job);
  try {
    const width = image?.naturalWidth ?? image?.displayWidth ?? image?.width;
    const height = image?.naturalHeight ?? image?.displayHeight ?? image?.height;
    if (!(width > 0 && height > 0)) {
      const e = new Error("This image has no usable dimensions.");
      reportOnce("input_decode", fault("bad_format"), {}, e);
      throw e;
    }
    validateSize?.(width, height);
    const scale = Math.min(1, maxSide / Math.max(width, height));
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const c = canvas.getContext("2d", apart && { willReadFrequently: true });
    if (!c) {
      const e = new Error("Could not allocate image memory. Try a smaller image.");
      reportOnce("input_decode", fault("out_of_memory"), {}, e);
      throw e;
    }
    c.drawImage(image, 0, 0, canvas.width, canvas.height);
    // A JPG or HEIC lost its exact pixels already, so a copy of it need not be a huge PNG.
    canvas.lossy = !!header && (header[0] === 0xff || looksLikeHeif(header));
    return canvas;
  } catch (error) {
    release(canvas);
    throw error;
  } finally {
    image?.close?.();
  }
}

// At full size nobody can tell it from the PNG, at a twentieth of the bytes. A PNG ignores it.
const JPG_QUALITY = .92;
// Export never consumes the canvas. It may still be the enhanced comparison layer.
// `type` can also be image/jpeg, for a picture with nothing see-through.
export async function png(canvas, type = "image/png") {
  if (!canvas || !(canvas.width > 0 && canvas.height > 0) || typeof (canvas.convertToBlob ?? canvas.toBlob) !== "function") {
    const e = new Error("Image too large to export.");
    reportOnce("output", fault("encode_failed"), {}, e);
    throw e;
  }
  // Only an OffscreenCanvas has convertToBlob. Firefox gives it an old toBlob
  // too, which never calls back. Safari encodes a page canvas on the page's
  // own thread and freezes it, so try a worker first.
  let blob, cleared = canvas.getContext?.("2d")?.isContextLost?.();
  if (!cleared && canvas.convertToBlob) blob = await canvas.convertToBlob({ type, quality: JPG_QUALITY });
  else if (!cleared) {
    // A reset while the worker runs leaves a blank canvas even after the
    // context returns. Keep a good worker snapshot, but never reread that canvas.
    const lost = () => { cleared = true; };
    canvas.addEventListener?.("contextlost", lost);
    try { blob = await encodePng(canvas, type, JPG_QUALITY); }
    finally { canvas.removeEventListener?.("contextlost", lost); }
    if (!blob) {
      if (!canvas.width || !canvas.height) throw new DOMException("Image released", "AbortError");
      cleared ||= canvas.getContext?.("2d")?.isContextLost?.();
      if (!cleared) blob = await new Promise(resolve => canvas.toBlob(resolve, type, JPG_QUALITY));
    }
  }
  if (!blob?.size) {
    const e = new Error(cleared ? "Could not save this photo. Try again." : "Image too large to export.");
    reportOnce("output", fault("encode_failed"), {}, e);
    throw e;
  }
  return blob;
}

export async function pngAndRelease(canvas, type) {
  try { return await png(canvas, type); }
  finally { if (canvas) release(canvas); }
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
// A copy outside GPU memory, or nothing when there is no room for one.
function offGpu(pixels) {
  try {
    const canvas = new OffscreenCanvas(pixels.width, pixels.height);
    canvas.getContext("2d", { willReadFrequently: true }).drawImage(pixels, 0, 0);
    return canvas;
  } catch {
    return null;
  }
}
// Look from the middle down, then from the top, without copying the full photo.
function* pixelStrips(canvas) {
  const { width, height } = canvas, c = canvas.getContext("2d"), rows = 64, strips = Math.ceil(height / rows);
  for (let k = 0; k < strips; k++) {
    const y = ((k + (strips >> 1)) % strips) * rows;
    yield c.getImageData(0, y, width, Math.min(rows, height - y)).data;
  }
}
// Whether anything on a canvas is more solid than clear.
function solid(canvas) {
  try {
    for (const data of pixelStrips(canvas)) {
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
    // Check before capture. A reset after the worker took its copy is harmless.
    if (!solid(canvas)) throw fault("encode_failed");
    return await png(canvas);
  } finally {
    release(canvas);
  }
}
// The upscaler takes at most MAX_UPSCALE_SIDE and upscalePixels().
// A larger cutout would be shrunk before upscaling, so the result could come
// out smaller than the cutout itself: offer the handoff only up to that side.
// Within that, report the exact size it is resized to before the person taps.
export function upscaleOffer(width, height) {
  if (!(width > 0 && height > 0) || Math.max(width, height) > MAX_UPSCALE_SIDE) return null;
  const scale = Math.min(1, Math.sqrt(upscalePixels() / (width * height)));
  return { scale, w: Math.max(1, Math.floor(width * scale)), h: Math.max(1, Math.floor(height * scale)) };
}

// The command menu (../ui/craft/actions.js) finds the button by these words.
export const colorSaveLabel = color => `Save with ${color} background`;

// The background picked last, so the next photo starts with it.
let background = 0;

export async function cutout(ctx, file) {
  const view = compareView("cutout");
  // Keep a 12 MP phone photo at full size. 4096 px also stays inside the
  // largest canvas Safari allows.
  let source;
  let original = await raster(file, (w, h) => {
    // Prefer the decoded orientation, but keep the original size when the
    // HEIF decoder already reduced the picture to fit the canvas.
    if (!source || w * h >= source.w * source.h) source = { w, h };
  }, { maxSide: 4096, job: ctx });
  if (ctx.signal.aborted) {
    release(original);
    ctx.signal.throwIfAborted();
  }
  const { width, height } = original;
  // `pic` is the cutout on screen, `blob` its PNG and `input` the photo as a
  // PNG. The GPU returns pixels, so its picture shows before either is encoded.
  // `subject` says whether there is anything to see in it.
  // `spare` is the GPU's cutout in ordinary memory, until its PNG is made. A GPU
  // restart in between clears `pic`, and there would be nothing left to save.
  let pic, blob, input, before, subject, spare;
  let originalLost = false;
  original.addEventListener?.("contextlost", () => { originalLost = true; }, { once: true });
  const pixels = await cutoutOnGpu(ctx, original).catch((e) => {
    release(original);
    throw e;
  });
  // Read the file again, for when a GPU restart cleared the canvas with the photo.
  const reread = () => raster(file, undefined, { maxSide: 4096, apart: typeof OffscreenCanvas === "function" });
  if (pixels) {
    before = original;
    ctx.cleanup(() => release(before));
    spare = offGpu(pixels);
    ctx.cleanup(() => release(spare));
    pic = paint(pixels);
    subject = solid(spare ?? pic);
    // With the photo blank too, the GPU restarted and nothing said so.
    if (!subject && !solid(original)) pic = before = spare = null;
    else ctx.measure?.("cutout_images", 1, 0);
  }
  if (!pic) {
    if (pixels || ctx.gpuFailed || originalLost) {
      release(original);
      original = await reread();
    }
    // Pass the PNG Blob directly into the worker instead of a blob: URL so
    // sandboxed chat iframes that block worker fetch("blob:...") still decode it.
    input = await pngAndRelease(original);
    blob = await infer(ctx, "cutout", input);
    ctx.measure?.("cutout_images", 1, blob?.size ? 0 : 1);
    if (!blob || !blob.size) {
      const e = new Error("Could not create the cutout image. Try a smaller photo or retry.");
      reportOnce("output", fault("encode_failed"), { tool: "cutout" }, e);
      throw e;
    }
    // Chat sandboxes can block blob: images even after successful inference.
    // Decode the PNG directly, and reuse these pixels for colored exports.
    pic = await raster(blob, undefined, { maxSide: 4096 });
    subject = solid(pic);
  }
  ctx.cleanup(() => release(pic));
  const { imageCompare } = await view ?? {};
  ctx.signal.throwIfAborted();
  if (!subject) {
    const photo = before || await raster(input, undefined, { maxSide: 4096, apart: true });
    try {
      ctx.signal.throwIfAborted();
      if (isAlphaSilhouette(pixelStrips(photo))) {
        const c = pic.getContext("2d");
        c.clearRect(0, 0, width, height);
        c.drawImage(photo, 0, 0);
        blob = input; // On GPU, encode the restored canvas when the preview is ready.
        spare = null;
        subject = true;
      }
    } finally {
      if (!before) release(photo);
    }
  }
  pic.setAttribute("role", "img");
  pic.setAttribute("aria-label", "Transparent cutout");
  // The divider starts at the left, so the whole cutout shows until someone drags it.
  const compare = imageCompare?.(null, pic, true, null, {
    names: ["Original", "Cutout"], start: 0, label: "Reveal original photo",
    onReveal: split => { if (split > 0) loadOriginal(); },
  }) ?? el("div");
  if (!imageCompare) {
    compare.append(compare.frame = el("div", "enlargement alpha"));
    compare.frame.append(pic);
  }
  const stage = compare.frame;
  stage.classList.add("checker");
  // The pressed button is gone when the result appears: the shell moves focus
  // here, so a screen reader names the result instead of staying silent.
  stage.tabIndex = 0;
  stage.setAttribute("aria-label", "Cutout preview");
  if (imageCompare) watchSlider(stage, "vision.cutout_compare", "cutout");
  // Defer a second full-size decode until a comparison starts.
  let loading = false;
  async function loadOriginal() {
    if (before?.parentNode || loading) return;
    loading = true;
    try {
      if (!before) {
        before = await raster(input, undefined, { maxSide: 4096 });
        ctx.cleanup(() => release(before));
        restore(before, reread);
      }
      if (ctx.signal.aborted) return;
      before.className = "before";
      before.setAttribute("aria-hidden", "true");
      compare.setOriginal(before);
    } catch {
      if (ctx.signal.aborted) return;
      compare.reveal(0);
      feedback.textContent = "Could not open the original photo. Drag the divider to try again.";
    } finally {
      loading = false;
    }
  }
  if (imageCompare) stage.addEventListener("pointerdown", loadOriginal, { once: true });
  const swatches = ["Transparent", "White", "Dark"].map((text, i) =>
    button(text, () => {
      control("vision.cutout_background", { tool: "cutout", index: i });
      preview(background = i);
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
  async function savePng(background) {
    if (saving || inactive()) return;
    const revision = ctx.activation;
    const cancelled = () => inactive() || ctx.activation !== revision;
    // Disabling the button drops keyboard focus. Give it back afterwards.
    const saveButton = background ? exportButton : transparentButton;
    const pressed = document.activeElement === saveButton && saveButton;
    setSaving(true);
    feedback.textContent = background ? "Preparing PNG…" : "";
    try {
      const result = background ? await flatten(await picture(), background) : await encoded();
      if (cancelled()) return;
      feedback.textContent = "";
      const ending = !background ? "cutout.png" : background === "#fff" ? "cutout-white.png" : "cutout-dark.png";
      await save(result, outputName(file.name, ending));
    } catch (error) {
      if (cancelled()) return;
      reportOnce("export", error, { tool: "cutout" });
      feedback.textContent = "Could not save this PNG. Try again.";
    } finally {
      if (!cancelled()) {
        setSaving(false);
        focusIfLost(pressed);
      }
    }
  }
  const transparentButton = button("Save transparent PNG", () => {
    if (!transparentButton.disabled) return savePng();
  }, true);
  tag(transparentButton, "vision.cutout_save_transparent");
  const exportButton = button("Save with selected color", () => {
    if (color && !exportButton.disabled) return savePng(color);
  }, true);
  tag(exportButton, "vision.cutout_save_color");
  function preview(index) {
    color = ["", "#fff", "#222"][index];
    stage.style.background = color;
    stage.style.border = index === 1 ? "1px solid var(--line, #e2ddd5)" : "1px solid transparent";
    // One button, and it saves what is on screen.
    exportButton.hidden = !color;
    transparentButton.hidden = !!color;
    if (color) exportButton.textContent = colorSaveLabel(index === 1 ? "white" : "dark");
    feedback.textContent = "";
    swatches.forEach((b, i) => b.setAttribute("aria-pressed", i === index));
  }
  preview(background);
  // It always receives the transparent cutout, never the preview background.
  const offer = upscaleOffer(width, height);
  const { scale, w, h } = offer || {};
  const upscale = offer && button(scale === 1 ? "Upscale transparent PNG" : "Upscale to " + dimensions(4 * w, 4 * h), async () => {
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
        input = await pngAndRelease(canvas);
      }
      if (inactive() || revision !== ctx.activation) return;
      ctx.openLocal("upscale", new File([input], outputName(file.name, "cutout.png"), { type: "image/png" }));
    } catch (error) {
      if (inactive() || revision !== ctx.activation) return;
      reportOnce("output", error, { tool: "cutout" });
      feedback.textContent = "Could not resize this image. Save the transparent PNG instead.";
    } finally {
      if (revision === ctx.activation) upscale.disabled = false;
    }
  });
  ctx.onInterrupt?.(() => {
    if (saving) {
      feedback.textContent = "";
      setSaving(false);
    }
    if (upscale) upscale.disabled = false;
  });
  if (upscale) tag(upscale, "vision.cutout_upscale");
  const backgroundLabel = el("span", "", "Background");
  backgroundLabel.setAttribute("aria-hidden", "true");
  const backgrounds = line(backgroundLabel, ...swatches);
  backgrounds.setAttribute("role", "group");
  backgrounds.setAttribute("aria-label", "Background");
  const saves = line(transparentButton, exportButton);
  saves.setAttribute("role", "group");
  saves.setAttribute("aria-label", "Save");
  // Say so when a photo larger than 4096 px was reduced, or when the model found nothing to keep.
  const notes = [];
  if (width < source.w || height < source.h) notes.push(`Saved at ${dimensions(width, height)}. Your photo is ${dimensions(source.w, source.h)}.`);
  if (!subject) notes.push("No clear subject found. Try a photo where the subject stands out.");
  // Encode once the picture is up, so a save has it ready. A failed attempt
  // reports itself and is tried again by the save.
  const encoded = () => blob ??= (async () => {
    const source = spare ?? pic;
    if (subject && !inactive() && !solid(source)) throw fault("encode_failed");
    const made = await png(source);
    release(spare);
    spare = null;
    return made;
  })().catch((e) => {
    blob = null;
    throw e;
  });
  // A GPU restart clears every canvas on the page without an error. Draw from
  // the PNG while the picture is gone, and put it back once the browser can.
  const saved = async () => raster(await encoded(), undefined, { maxSide: 4096, apart: true });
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
    compare,
    ...notes.map((text) => el("div", "note", text)),
    backgrounds,
    saves,
    ...(upscale ? [upscale] : []),
    feedback,
  );
  if (!blob) setTimeout(() => {
    if (!inactive()) encoded().catch(() => {});
  }, 50);
}
