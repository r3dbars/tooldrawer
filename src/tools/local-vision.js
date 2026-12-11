import models from "./model-files.json" with { type: "json" };
import { el, line, button, save } from "./controls.js";
import { infer } from "./inference.js";
const cdn = "https://cdn.jsdelivr.net/npm/";
export async function readPDF(file, ctx, visit) {
  const base = cdn + "pdfjs-dist@5.4.624/build/";
  const pdfjs = await import(base + "pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = base + "pdf.worker.min.mjs";
  const task = pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
    isEvalSupported: false,
    useSystemFonts: true,
  });
  const cancel = () => task.destroy();
  ctx.signal.addEventListener("abort", cancel, { once: true });
  try {
    const doc = await task.promise;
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
    await task.destroy();
  }
}
export async function raster(source) {
  const canvas = el("canvas");
  const pdf = !!source.getViewport;
  const image = pdf ? source.getViewport({ scale: 1 }) : await createImageBitmap(source);
  const scale = Math.min(pdf ? 2 : 1, 3200 / Math.max(image.width, image.height));
  canvas.width = Math.ceil(image.width * scale);
  canvas.height = Math.ceil(image.height * scale);
  const c = canvas.getContext("2d");
  if (pdf) await source.render({ canvasContext: c, viewport: source.getViewport({ scale }) }).promise;
  else {
    c.drawImage(image, 0, 0, canvas.width, canvas.height);
    image.close();
  }
  return canvas;
}
export function png(canvas) {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Image too large to export."))), "image/png"),
  );
}
export async function scanFiles(ctx, files, visit) {
  let worker;
  const stop = () => worker?.terminate();
  ctx.signal.addEventListener("abort", stop, { once: true });
  async function scan(source, name) {
    ctx.signal.throwIfAborted();
    if (source.getTextContent && ctx.tool.id !== "redact") {
      const { items } = await source.getTextContent();
      const text = items
        .map((i) => (i.str || "") + (i.hasEOL ? "\n" : " "))
        .join("")
        .trim();
      if (text) return visit({ name, text });
    }
    const canvas = await raster(source);
    const { default: ocr } = await import(cdn + "tesseract.js@6.0.1/dist/tesseract.esm.min.js");
    const timed = async (work) => {
      let timer;
      try {
        return await Promise.race([
          work,
          new Promise((_, reject) => {
            timer = setTimeout(
              () =>
                reject(new Error("Could not read the scan. Try a smaller image or check your connection.")),
              60000,
            );
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
    if (!worker) {
      ctx.status("Loading English text recognition…");
      const file = models.tesseract.files["eng.traineddata.gz"];
      // Tesseract 6 expects a language name and fetches its own gzip file.
      // It reports language failures through errorHandler during initialization.
      function loadLanguage(langPath) {
        return new Promise((resolve, reject) => {
          ocr.createWorker("eng", 1, {
            langPath,
            cacheMethod: "none",
            errorHandler: reject,
            logger: (e) => {
              if (!ctx.signal.aborted && e.status === "recognizing text")
                ctx.status("Scanning " + name, e.progress);
            },
          }).then(resolve, reject);
        });
      }
      const primary = "https://models.tooldrawer.app/v1/" + file.sha256;
      worker = await timed(loadLanguage(primary).catch(() => {
        ctx.signal.throwIfAborted();
        return loadLanguage(models.tesseract.base);
      }));
      await worker.setParameters({ preserve_interword_spaces: "1" });
    }
    ctx.signal.throwIfAborted();
    const { data } = await timed(worker.recognize(canvas, {}, { text: true, blocks: true }));
    ctx.signal.throwIfAborted();
    const lines = (data.blocks || []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines));
    await visit({ name, canvas, text: data.text.trim(), lines });
  }
  try {
    for (const file of files) {
      ctx.status("Reading " + file.name);
      if (/\.pdf$/i.test(file.name) || file.type === "application/pdf")
        await readPDF(file, ctx, (page, i) => scan(page, file.name + " · " + i));
      else if (file.type === "text/plain" || /\.(txt|md)$/i.test(file.name))
        await visit({ name: file.name, text: await file.text() });
      else await scan(file, file.name);
    }
  } finally {
    ctx.signal.removeEventListener("abort", stop);
    stop();
  }
}
export async function cutout(ctx, file) {
  const original = await raster(file);
  const url = ctx.url(await png(original));
  const blob = await infer(ctx, "cutout", url);
  const stage = el("div", "checker"),
    pic = el("img"),
    before = el("img", "before"),
    slide = el("input");
  pic.src = ctx.url(blob);
  pic.alt = "Transparent cutout";
  before.src = url;
  before.alt = "";
  slide.type = "range";
  slide.value = 0;
  slide.setAttribute("aria-label", "Reveal original photo");
  slide.oninput = () => (before.style.clipPath = "inset(0 " + (100 - slide.value) + "% 0 0)");
  slide.oninput();
  stage.append(pic, before);
  const swatches = ["Transparent", "White", "Dark"].map((text, i) =>
    button(text, (e) => {
      stage.style.background = ["", "#fff", "#222"][i];
      swatches.forEach((b) => b.setAttribute("aria-pressed", b === e.currentTarget));
    }),
  );
  swatches[0].setAttribute("aria-pressed", "true");
  ctx.show(
    stage,
    line("Cutout", slide, "Original"),
    line(...swatches),
    button("Save transparent PNG", () => save(blob, "cutout.png"), true),
  );
}
