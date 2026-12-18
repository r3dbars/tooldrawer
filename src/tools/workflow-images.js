import { modelBytes } from "./cached-model.js";
import { el, button, line, save, select, scrollSafe } from "./controls.js";
import { report, check, ordered, field, note, downloadBatch, pdfLib, markStage } from "./workflow-kit.js";
import { infer } from "./inference.js";
import { raster, png, scanFiles } from "./local-vision.js";
import { detectTiled, canvasMaker } from "./face-tiles.js";
import { timeModel } from "./workflow-models.js";
import { control, modelTimer, setBackend } from "../ui/metrics.js";
import { modelLabels } from "../telemetry/vocab.js";
import { claim, keep } from "./warm.js";

// Telemetry: fixed image_tools.* labels, counts and positions only. Never a
// file name, field name, answer or pixel. Calls never throw.
const ctl = (ctx, id, data) => {
  try {
    control(id, { tool: ctx?.tool?.id, ...data });
  } catch {}
};
// A person-facing message stays the same; stage and code classify it.
const fail = (message, stage, code) => markStage(Object.assign(Error(message), { code }), stage);
// Tag where a thrown error started, then rethrow it unchanged.
const staged = (stage) => (e) => {
  throw markStage(e, stage);
};
const REPORTED = Symbol.for("td.reported");

export async function formSample() {
  const { PDFDocument } = await pdfLib();
  const pdf = await PDFDocument.create(),
    page = pdf.addPage();
  page.drawText("Guest name", { x: 50, y: 730 });
  pdf.getForm().createTextField("Guest name").addToPage(page, { x: 50, y: 680, width: 240, height: 32 });
  return new File([await pdf.save()], "Guest.pdf", { type: "application/pdf" });
}
export async function forms(ctx, files) {
  const { PDFDocument, PDFTextField, PDFSignature } = await pdfLib().catch(staged("network"));
  const items = [],
    fields = new Map();
  for (const file of files) {
    const bytes = await file.arrayBuffer().catch(staged("input_read"));
    const pdf = await PDFDocument.load(bytes).catch(staged("input_decode"));
    const form = pdf.getForm();
    if (form.getFields().some((f) => f instanceof PDFSignature && f.acroField.getValue()))
      throw fail("Choose an unsigned copy. Editing would invalidate an existing signature.", "input_read", "invalid_state");
    const refs = [];
    for (const f of form.getFields()) {
      if (!(f instanceof PDFTextField) || f.isReadOnly() || f.isPassword()) continue;
      const name = f.getName();
      if (/signature|signedby/i.test(name)) continue;
      const key = name.toLowerCase().replace(/[\s_.-]/g, "");
      if (!fields.has(key)) fields.set(key, { name, input: field(name), targets: [] });
      const group = fields.get(key);
      const ref = { group, name, selected: false };
      ref.box = check(
        file.name + " · " + name + (f.getText() ? " (replace existing answer)" : ""),
        (v) => (ref.selected = v),
        false,
        "image_tools.forms_destination",
      );
      group.targets.push(ref.box);
      refs.push(ref);
    }
    // Name the file by position, never by name: detailed reports carry the message.
    if (!refs.length)
      throw fail((files.length === 1 ? "This PDF" : "PDF " + (items.length + 1) + " of " + files.length) +
        " has no editable text fields. Choose a fillable PDF.", "input_read", "not_supported");
    items.push({ bytes, refs });
  }
  const cards = el("div", "wf-list");
  for (const { name, input, targets } of fields.values()) {
    const card = el("section", "wf-card");
    card.append(el("strong", "", name), input, ...targets);
    cards.append(card);
  }
  const go = button(
    "Save filled forms",
    () => {
      ctl(ctx, "image_tools.forms_save", {
        count: items.reduce((n, i) => n + i.refs.filter((r) => r.selected).length, 0),
      });
      return ctx.run(async (job) => {
        const results = [];
        try {
          for (const { bytes, refs } of items) {
            const pdf = await PDFDocument.load(bytes);
            for (const r of refs) if (r.selected) pdf.getForm().getTextField(r.name).setText(r.group.input.value);
            results.push(new Blob([await pdf.save()], { type: "application/pdf" }));
          }
        } catch (e) {
          throw markStage(e, "output");
        }
        const selected = items.flatMap(i => i.refs).filter(r => r.selected);
        job.measure?.("form_destinations", selected.length, selected.filter(r => !r.group.input.value.trim()).length);
        await downloadBatch(job, results, "filled");
      });
    },
    true,
  );
  go.disabled = true;
  cards.onchange = () => (go.disabled = !items.some((i) => i.refs.some((r) => r.selected)));
  ctx.show(
    note(
      "Check each destination to apply your answer. Unchecked fields stay as they are. Review the PDFs before sending.",
    ),
    cards,
    line(go),
  );
}

export async function searchable(ctx, files) {
  const { PDFDocument, degrees } = await pdfLib().catch(staged("network"));
  const pages = [];
  await scanFiles(ctx, files, async ({ canvas, name, lines }) => {
    if (!canvas) throw fail("Select an image or scanned PDF.", "input_read", "unsupported_format");
    const { width, height } = canvas;
    if (pages.length === 40) throw fail("Use up to 40 pages per searchable PDF.", "input_read", "too_large");
    const blob = await png(canvas, true).catch(staged("input_decode"));
    pages.push({ name, width, height, blob, words: lines.flatMap((l) => l.words), rotation: 0 });
  });
  ctx.measure?.("ocr_pages_without_words", pages.length, pages.filter((p) => !p.words.length).length);
  if (!pages.some((p) => p.words.length)) throw fail("No words found. Choose a clearer scan.", "output", "empty_input");
  const list = ordered(pages, (p, i) => {
    const img = el("img", "wf-preview");
    img.src = p.url ??= ctx.url(p.blob);
    img.alt = p.name;
    const angle = note("");
    const rotate = button("Rotate", () => {
      p.rotation = (p.rotation + 90) % 360;
      ctl(ctx, "image_tools.page_rotate", { index: i, count: p.rotation / 90 });
      update();
    });
    function update() {
      img.style.transform =
        "rotate(" +
        p.rotation +
        "deg) scale(" +
        (p.rotation % 180 ? Math.min(p.width / p.height, p.height / p.width) : 1) +
        ")";
      angle.textContent = p.words.length + " words · " + p.rotation + "°";
    }
    update();
    return [img, line(angle, rotate)];
  });
  const go = button(
    "Save PDF",
    () => {
      ctl(ctx, "image_tools.pdf_save", { count: pages.length });
      return ctx.run(async (job) => {
        let result;
        try {
          const pdf = await PDFDocument.create();
          const font = await pdf.embedFont("Helvetica");
          const supported = new Set(font.getCharacterSet());
          for (const { width, height, blob, words, rotation } of pages) {
            job.signal.throwIfAborted();
            const page = pdf.addPage([width, height]);
            page.setRotation(degrees(rotation));
            page.drawImage(await pdf.embedPng(await blob.arrayBuffer()), { x: 0, y: 0, width, height });
            for (const { text, bbox: b } of words) {
              const clean = Array.from(text)
                .filter((c) => supported.has(c.codePointAt(0)))
                .join("")
                .trim();
              if (!clean) continue;
              const size = Math.min(b.y1 - b.y0, (b.x1 - b.x0) / font.widthOfTextAtSize(clean, 1));
              if (size > 0) page.drawText(clean, { x: b.x0, y: height - b.y1, font, size, opacity: 0 });
            }
          }
          result = new Blob([await pdf.save()], { type: "application/pdf" });
        } catch (e) {
          throw markStage(e, "output");
        }
        job.signal.throwIfAborted();
        // A browser download returns at once, a chat save returns a promise.
        try {
          await save(result, "searchable.pdf");
        } catch (e) {
          throw markStage(e, "export");
        }
      });
    },
    true,
  );
  ctx.show(note("Check page order and orientation. This copy retains all visible content."), list, line(go));
}
// One control event per committed slider change: one per drag, one per key.
function trackRange(ctx, range, id) {
  let from = Number(range.value),
    down = null;
  range.addEventListener("pointerdown", () => (down = performance.now()));
  range.addEventListener("focus", () => (from = Number(range.value)));
  range.addEventListener("change", () => {
    try {
      const to = Number(range.value);
      ctl(ctx, id, {
        index: to,
        direction: to < from ? "backward" : "forward",
        drag: down != null,
        ...(down != null ? { drag_ms: performance.now() - down } : {}),
      });
      from = to;
    } catch {}
    down = null;
  });
  range.addEventListener("pointercancel", () => (down = null));
  return range;
}
function crop(ctx, canvas) {
  const preview = el("canvas", "wf-preview");
  preview.width = canvas.width;
  const controls = ["Top", "Bottom"].map((name, i) => {
    const range = el("input");
    range.type = "range";
    range.min = 0;
    range.max = canvas.height;
    range.value = canvas.height * i;
    range.setAttribute("aria-label", name);
    range.oninput = draw;
    range.style.width = "100%";
    return trackRange(ctx, scrollSafe(range), i ? "image_tools.crop_bottom" : "image_tools.crop_top");
  });
  const result = report(ctx, "");
  const go = button(
    "Read line",
    () => {
      ctl(ctx, "image_tools.read_line", { index: preview.height });
      return ctx.run(async (job) => {
        const shot = job.url(await png(preview).catch(staged("input_decode")));
        const value = await timeModel(job, "handwriting", (j) => infer(j, "handwriting", shot));
        job.signal.throwIfAborted();
        job.measure?.("handwriting_lines", 1, value.trim() ? 0 : 1);
        if (!value.trim()) throw fail("Try a tighter crop around one line.", "output", "empty_input");
        const area = result.querySelector("textarea");
        area.value = [area.value, value.trim()].filter(Boolean).join("\n");
        area.oninput();
      });
    },
    true,
  );
  function draw() {
    const [top, bottom] = controls.map((c) => Number(c.value));
    preview.height = Math.max(1, bottom - top);
    go.disabled = bottom <= top;
    preview.getContext("2d").drawImage(canvas, 0, -top);
  }
  draw();
  ctx.show(
    note("Adjust top and bottom to isolate one line. Each reading is appended below."),
    controls[0],
    preview,
    controls[1],
    line(go),
    result,
  );
}
async function product(ctx, file) {
  const cut = await timeModel(ctx, "cutout", (c) => infer(c, "cutout", c.url(file)));
  const pic = await raster(cut).catch(staged("output"));
  const { width: w, height: h } = pic;
  const data = pic.getContext("2d").getImageData(0, 0, w, h).data;
  let l = w,
    t = h,
    r = 0,
    b = 0;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[(y * w + x) * 4 + 3] > 70) {
        l = Math.min(x, l);
        r = Math.max(x, r);
        t = Math.min(y, t);
        b = Math.max(y, b);
      }
  ctx.measure?.("product_regions", 1, r <= l || b <= t ? 1 : 0);
  if (r <= l || b <= t) throw fail("No product found. Try a clearer photo.", "output", "empty_input");
  const scale = 1056 / Math.max(r - l, b - t);
  const canvas = el("canvas", "wf-preview");
  canvas.width = canvas.height = 1200;
  const g = canvas.getContext("2d");
  g.fillStyle = "white";
  g.fillRect(0, 0, 1200, 1200);
  g.drawImage(pic, 600 - ((l + r) * scale) / 2, 600 - ((t + b) * scale) / 2, w * scale, h * scale);
  pic.width = 0;
  return canvas;
}
function maskEditor(ctx, original, boxes, index) {
  const canvas = el("canvas", "wf-preview wf-mask"),
    g = canvas.getContext("2d");
  canvas.width = original.width;
  canvas.height = original.height;
  const style = select("Mask style", { solid: "Solid", blur: "Blur" });
  const count = note("");
  function draw() {
    g.drawImage(original, 0, 0);
    for (const [x, y, w, h] of boxes) {
      if (style.value === "solid") g.fillRect(x, y, w, h);
      else {
        g.save();
        g.beginPath();
        g.rect(x, y, w, h);
        g.clip();
        g.filter = "blur(" + Math.ceil(w / 6) + "px)";
        if (g.filter?.startsWith("blur")) g.drawImage(original, 0, 0);
        else g.fillRect(x, y, w, h);
        g.restore();
      }
    }
    count.textContent = boxes.length + (boxes.length === 1 ? " mask" : " masks");
  }
  style.onchange = () => {
    ctl(ctx, "image_tools.mask_style", { index: style.selectedIndex });
    draw();
  };
  const point = (e) => {
    const rect = canvas.getBoundingClientRect();
    return [
      ((e.clientX - rect.left) * canvas.width) / rect.width,
      ((e.clientY - rect.top) * canvas.height) / rect.height,
    ];
  };
  let start, moved, down;
  canvas.onpointerdown = (e) => {
    if (!e.isPrimary) {
      start = null;
      draw();
      return;
    }
    moved = false;
    down = performance.now();
    canvas.setPointerCapture(e.pointerId);
    start = point(e);
  };
  canvas.onpointermove = (e) => {
    if (!start || !e.isPrimary) return;
    const [x, y] = point(e);
    if (Math.max(Math.abs(x - start[0]), Math.abs(y - start[1])) > canvas.width * 0.018) moved = true;
    if (!moved) return;
    draw();
    g.save();
    g.strokeStyle = "#ff7546";
    g.lineWidth = Math.max(2, canvas.width / 160);
    g.strokeRect(...start, x - start[0], y - start[1]);
    g.restore();
  };
  canvas.onpointercancel = () => {
    start = null;
    draw();
  };
  canvas.onpointerup = (e) => {
    if (!e.isPrimary || !start) return;
    const [x, y] = point(e),
      [a, b] = start;
    start = null;
    const w = Math.abs(x - a),
      h = Math.abs(y - b);
    if (Math.max(w, h) < canvas.width * 0.018) {
      if (moved) return draw();
      const i = boxes.findLastIndex(([l, t, w, h]) => l <= x && l + w >= x && t <= y && t + h >= y);
      if (i >= 0) {
        boxes.splice(i, 1);
        ctl(ctx, "image_tools.mask_remove", { index, count: boxes.length });
      }
    } else if (w && h) {
      boxes.push([Math.min(x, a), Math.min(y, b), w, h]);
      ctl(ctx, "image_tools.mask_add", { index, count: boxes.length, drag: true, drag_ms: performance.now() - down });
    }
    draw();
  };
  draw();
  return {
    canvas,
    tools: line(
      count,
      style,
      button("Undo last mask", () => {
        boxes.pop();
        ctl(ctx, "image_tools.mask_undo", { index, count: boxes.length });
        draw();
      }),
    ),
  };
}
// The warm.js key under which an open Blur Faces drawer keeps its detector.
export const DETECTOR = "detect:blur-faces";
export async function images(ctx, files) {
  if (ctx.tool.id === "handwriting") return crop(ctx, await raster(files[0], true).catch(staged("input_decode")));
  const faces = ctx.tool.id === "blur-faces";
  const list = el("div", "wf-list"),
    results = [],
    masks = [];
  let model, timer, step = "model_fetch", inferred = false, kept = false;
  // The face detector loads here, on the main thread, with MediaPipe's CPU (Wasm) runtime.
  const t = (f) => {
    try {
      f();
    } catch {}
  };
  // While Blur Faces stays open, a finished batch leaves its detector for the next one.
  const held = faces ? claim(DETECTOR) : null;
  if (held) {
    model = held.model;
    ctx.warm ??= true;
  } else if (faces) {
    try {
      t(() => {
        setBackend("wasm", undefined, ctx.tool.id);
        timer = modelTimer("detect", { backend: "wasm", ...modelLabels(null, null, "@mediapipe/tasks-vision@0.10.21") });
        timer.mark("start", { tool: ctx.tool.id });
        timer.mark("fetch_start", { tool: ctx.tool.id });
      });
      const cdn = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.21/";
      const { FilesetResolver, FaceDetector } = await import(cdn + "vision_bundle.mjs");
      const fileset = await FilesetResolver.forVisionTasks(cdn + "wasm");
      const modelAssetBuffer = await modelBytes(
        "https://storage.googleapis.com/mediapipe-models/face_detector/blaze_face_short_range/float16/1/blaze_face_short_range.tflite",
        "b4578f35940bf5a1a655214a1cce5cab13eba73c1297cd78e1a04c2380b0152f", 229746, ctx.signal);
      t(() => timer.mark("fetch_done", { tool: ctx.tool.id }));
      step = "model_session";
      model = await FaceDetector.createFromOptions(fileset, {
        baseOptions: { modelAssetBuffer },
        minDetectionConfidence: 0.45,
      });
      t(() => {
        timer.mark("session_created", { tool: ctx.tool.id });
        timer.done({ tool: ctx.tool.id });
      });
    } catch (e) {
      modelFailed(e);
      throw e;
    }
  }
  // Report a detector failure once with its stage; the drawer still shows the same message.
  function modelFailed(e) {
    t(() => {
      if (ctx.signal.aborted) return timer.mark("cancelled", { tool: ctx.tool.id });
      timer.fail(e, step, { tool: ctx.tool.id });
      if (e && typeof e === "object" && !e[REPORTED]) Object.defineProperty(e, REPORTED, { value: true });
    });
  }
  try {
    let pixels = 0;
    for (const file of files) {
      ctx.status("Preparing " + file.name);
      const card = el("section", "wf-card");
      if (faces) {
        const original = await raster(file, true).catch(staged("input_decode"));
        pixels += original.width * original.height;
        if (pixels > 25000000) throw fail("Choose a smaller batch of photos.", "input_read", "too_large");
        step = "model_infer";
        let found;
        try {
          found = detectTiled(input => model.detect(input), original, { makeCanvas: canvasMaker });
        } catch (e) {
          modelFailed(e);
          throw e;
        }
        if (!inferred) t(() => timer.mark("first_infer", { tool: ctx.tool.id }));
        inferred = true;
        const boxes = found
          .map((b) => [
            b.originX - b.width * 0.15,
            b.originY - b.height * 0.2,
            b.width * 1.3,
            b.height * 1.4,
          ]);
        const { canvas, tools } = maskEditor(ctx, original, boxes, masks.length);
        masks.push({ boxes, detected: boxes.slice() });
        results.push(canvas);
        card.append(canvas, tools);
      } else {
        const canvas = await product(ctx, file);
        results.push(canvas);
        card.append(canvas);
      }
      list.append(card);
    }
    if (model) kept = keep(DETECTOR, { model, ready: Promise.resolve(), terminate: () => model.close() });
  } finally {
    if (!kept) model?.close();
  }
  if (faces) ctx.measure?.("face_photos_without_detection", masks.length, masks.filter((m) => !m.detected.length).length);
  const go = button(
    results.length > 1 ? "Save ZIP" : "Save PNG",
    () => {
      ctl(ctx, "image_tools.photos_save", { count: results.length });
      return ctx.run(async (job) => {
        if (faces) {
          job.measure?.("face_photos_export_unmasked", masks.length, masks.filter((m) => !m.boxes.length).length);
          job.measure?.(
            "face_photos_masks_adjusted",
            masks.length,
            masks.filter((m) => m.boxes.length !== m.detected.length || m.boxes.some((b,i) => b !== m.detected[i])).length,
          );
        }
        const blobs = [];
        for (const c of results) {
          job.signal.throwIfAborted();
          blobs.push(await png(c).catch(staged("output")));
        }
        await downloadBatch(job, blobs, faces ? "masked" : "product");
      });
    },
    true,
  );
  const review = check("I checked every photo", (v) => (go.disabled = !v), false, "image_tools.photos_review");
  if (faces) {
    go.disabled = true;
    list.onpointerdown =
      list.onchange =
      list.onclick =
        () => {
          go.disabled = true;
          review.firstChild.checked = false;
        };
  }
  ctx.show(
    note(
      faces
        ? "Drag to cover missed faces. Tap a mask to reveal it. Use solid blocks for sensitive images."
        : "1200 × 1200 · check the edges before saving.",
    ),
    list,
    ...(faces ? [review] : []),
    line(go),
  );
}
