import { el, button, line, save } from "./controls.js";
import { raster, png } from "./local-vision.js";
import { infer } from "./inference.js";

function canvas(w, h) {
  const c = el("canvas", "photo-preview");
  c.width = w;
  c.height = h;
  return c;
}
function range(label, min, max, value, oninput) {
  const wrap = el("label", "photo-range", label);
  const field = el("input");
  field.type = "range";
  Object.assign(field, { min, max, value, oninput });
  wrap.append(field);
  return { wrap, field };
}
function pixels(c) {
  return c.getContext("2d").getImageData(0, 0, c.width, c.height);
}
function fit(original, max, multiple = 1) {
  const scale = Math.min(1, max / Math.max(original.width, original.height));
  const size = (n) => multiple * Math.max(1, Math.round((n * scale) / multiple));
  const photo = canvas(size(original.width), size(original.height));
  photo.getContext("2d").drawImage(original, 0, 0, photo.width, photo.height);
  return photo;
}
function download(ctx, c, name) {
  return button(
    "Save PNG",
    () =>
      ctx.run(async (job) => {
        const file = await png(c);
        job.signal.throwIfAborted();
        await save(file, name + ".png");
      }),
    true,
  );
}
export async function trace(ctx, file) {
  const original = await raster(file, true);
  const photo = fit(original, 512, 8);
  original.width = 0;
  const { width, height } = photo;
  const edges = await infer(ctx, "trace", { width, height, rgb: pixels(photo).data });
  ctx.measure?.("trace_blank_outline", 1, edges.some((v) => v > 0.53) ? 0 : 1);
  const outline = canvas(width, height);
  const g = outline.getContext("2d");
  const paper = g.createImageData(width, height);
  const detail = range("Detail", 1, 95, 55, draw),
    ink = range("Ink", 20, 100, 90, draw);
  function draw() {
    const threshold = 0.86 - Number(detail.field.value) * 0.006;
    for (let i = 0; i < edges.length; i++) {
      const edge = Math.max(0, Math.min(1, (edges[i] - threshold) * 5));
      paper.data.fill(255 - edge * Number(ink.field.value) * 2.55, 4 * i, 4 * i + 3);
      paper.data[4 * i + 3] = 255;
    }
    g.putImageData(paper, 0, 0);
  }
  draw();
  const pdf = button("Save PDF", () =>
    ctx.run(async (job) => {
      job.status("Preparing a print copy…");
      const url = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";
      const { PDFDocument } = await import(url);
      const doc = await PDFDocument.create(),
        page = doc.addPage([612, 792]);
      for (const [c, maxW, maxH, y] of [
        [photo, 120, 90, 666],
        [outline, 540, 600, 38],
      ]) {
        const image = await doc.embedPng(await (await png(c)).arrayBuffer());
        const { width: w, height: h } = image.scaleToFit(maxW, maxH);
        page.drawImage(image, { x: (612 - w) / 2, y: y + (maxH - h) / 2, width: w, height: h });
      }
      const bytes = await doc.save();
      job.signal.throwIfAborted();
      await save(new Blob([bytes], { type: "application/pdf" }), "tracing-sheet.pdf");
    }),
  );
  ctx.show(
    outline,
    detail.wrap,
    ink.wrap,
    line(download(ctx, outline, "outline"), pdf),
    el("small", "note", "The PDF includes a small color reference above the tracing sheet."),
  );
}

// MI-GAN uses a white keep mask. Expand its working area but apply the
// generated pixels only to the user's original selection, including taps.
export function composite(data, output, mask, measure) {
  const n = mask.length / 4;
  let marked = 0, changed = 0;
  for (let i = 0; i < n; i++) {
    if (!mask[i * 4 + 3]) continue;
    marked++;
    let differs = false;
    for (let c = 0; c < 3; c++) {
      const value = output[i + c * n];
      if (measure && Math.abs(data[i * 4 + c] - value) > 1) differs = true;
      data[i * 4 + c] = value;
    }
    if (differs) changed++;
  }
  measure?.("erase_unchanged_selection", 1, marked && changed / marked < 0.05 ? 1 : 0);
}
export async function erase(ctx, file) {
  const source = await raster(file, true);
  const photo = fit(source, 1600);
  source.width = 0;
  const { width, height } = photo;
  const preview = canvas(width, height),
    mask = canvas(width, height);
  preview.classList.add("brush");
  preview.setAttribute("aria-label", "Paint over the object to erase");
  const g = preview.getContext("2d"),
    m = mask.getContext("2d");
  const strokes = [];
  let pointer,
    finished = false;
  const size = range("Brush", 1, 80, 20);
  const undo = button("Undo", () => {
    strokes.pop();
    draw();
  });
  const clear = button("Clear", () => {
    strokes.length = 0;
    draw();
  });
  const go = button("Erase", () => ctx.run(apply), true);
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
  function pos(e) {
    const rect = preview.getBoundingClientRect();
    return [((e.clientX - rect.left) * width) / rect.width, ((e.clientY - rect.top) * height) / rect.height];
  }
  preview.onpointerdown = (e) => {
    if (finished || pointer != null || e.button !== 0) return;
    preview.setPointerCapture((pointer = e.pointerId));
    const path = new Path2D(),
      [x, y] = pos(e);
    path.moveTo(x, y);
    path.lineTo(x + 0.01, y);
    strokes.push({ path, r: (Number(size.field.value) * width) / preview.getBoundingClientRect().width });
    draw();
  };
  preview.onpointermove = (e) => {
    if (e.pointerId !== pointer) return;
    strokes.at(-1).path.lineTo(...pos(e));
    draw();
  };
  preview.onlostpointercapture = () => {
    pointer = null;
  };
  const compare = button("Show original", () => {
    const original = compare.textContent === "Show original";
    g.drawImage(original ? photo : mask, 0, 0);
    compare.textContent = original ? "Show result" : "Show original";
  });
  const edit = button("Edit marks", editing);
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
    const keep = new Uint8Array(width * height);
    for (let i = 0; i < keep.length; i++) keep[i] = expanded[i * 4 + 3] ? 0 : 255;
    draw();
    const result = await infer(job, "erase", { width, height, rgb: original.data, mask: keep });
    job.signal.throwIfAborted();
    composite(original.data, result, selection.data, job.measure);
    m.putImageData(original, 0, 0);
    g.drawImage(mask, 0, 0);
    compare.textContent = "Show original";
    finished = true;
    preview.classList.remove("brush");
    job.show(preview, line(compare, edit), line(download(job, mask, "retouched")));
  }
  editing();
}

export async function upscale(ctx, file) {
  if (file.size > 12e6) throw Error("Choose a small image under 12 MB.");
  const source = await raster(file, false, (width, height) => {
    if (Math.max(width, height) > 1024 || width * height > 600000)
      throw Error("Try a smaller crop. Use up to 1,024 pixels per side and 600,000 pixels total.");
  });
  const { width, height } = source;
  try {
    const luma = await infer(ctx, "upscale", { width, height, rgb: pixels(source).data });
    ctx.signal.throwIfAborted();
    ctx.measure?.("upscale_invalid_detail", 1, luma.length === width * height * 9 ? 0 : 1);
    const photo = canvas(width * 3, height * 3);
    photo.className = "";
    const g = photo.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(source, 0, 0, photo.width, photo.height);
    const base = pixels(photo);
    const adjusted = g.createImageData(photo.width, photo.height);
    const viewport = el("div", "enlargement");
    viewport.append(photo);
    viewport.tabIndex = 0;
    viewport.setAttribute("aria-label", "Photo preview");
    const detail = range("Detail", 0, 100, 50, draw);
    const before = button("Original", () => show(true));
    const after = button("Enhanced", () => show(false));
    const zoom = button("View at 100%", () => {
      const full = viewport.classList.toggle("zoom");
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
      const w = widthField.valueAsNumber;
      let file;
      if (w === photo.width) file = await png(photo);
      else {
        const resized = canvas(w, outputHeight());
        const context = resized.getContext("2d");
        context.imageSmoothingQuality = "high";
        context.drawImage(photo, 0, 0, w, resized.height);
        file = await png(resized, true);
      }
      job.signal.throwIfAborted();
      await save(file, w === photo.width ? "enlarged-3x.png" : "resized.png");
    }), true);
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
      // Replace only luminance. Keep interpolated chroma and transparency,
      // fading the correction at translucent edges to avoid a dark fringe.
      const strength = Number(detail.field.value) / 100;
      const p = base.data, q = adjusted.data;
      for (let k = 0, i = 0; k < p.length; k += 4, i++) {
        const delta = (luma[i] - (0.299 * p[k] + 0.587 * p[k + 1] + 0.114 * p[k + 2])) *
          strength * p[k + 3] / 255;
        q[k] = p[k] + delta;
        q[k + 1] = p[k + 1] + delta;
        q[k + 2] = p[k + 2] + delta;
        q[k + 3] = p[k + 3];
      }
      show(false);
    }
    draw();
    ctx.show(line(before, after), viewport, detail.wrap,
      el("div", "note", width + " × " + height + " → " + photo.width + " × " + photo.height +
        " px. Check fine edges and lettering at full size."),
      dimensions, line(zoom, saveButton));
    ctx.cleanup(() => { photo.width = 0; });
  } finally {
    source.width = 0;
  }
}
