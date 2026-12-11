import { el, button, line, actions, editor, save } from "./controls.js";
import { maskedLines, mask, csv, receipt, tableRows } from "./formats.js";
import { scanFiles, png } from "./local-vision.js";

function textReview(ctx, text) {
  const source = editor(text, "Original text"),
    result = editor(mask(text), "Review redacted text");
  const custom = el("input");
  custom.placeholder = "Name or phrase to hide";
  custom.setAttribute("aria-label", custom.placeholder);
  const update = () => {
    let s = mask(source.value);
    for (const word of custom.value
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)) {
      s = s.replace(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[redacted]");
    }
    result.value = s;
  };
  custom.oninput = source.oninput = update;
  const bar = actions(ctx, result, "redacted");
  ctx.show(
    el(
      "div",
      "note",
      "Check each match. Add names to hide, separated by commas. Changes here reset the edited copy.",
    ),
    source,
    custom,
    el("div", "note", "Review and edit the copy before sharing"),
    result,
    bar,
  );
}

function redact(ctx, pages) {
  const canvas = el("canvas", "redaction"),
    c = canvas.getContext("2d"),
    index = el("span", "note");
  let page = 0,
    drag;
  const visited = new Set();
  const prev = button("Previous", () => {
      page--;
      draw();
    }),
    next = button("Next", () => {
      page++;
      draw();
    });
  const undo = button("Undo mask", () => {
    pages[page].boxes.pop();
    draw();
  });
  const paint = (target, p) => {
    const g = target.getContext("2d");
    target.width = p.canvas.width;
    target.height = p.canvas.height;
    g.fillStyle = "#fff";
    g.fillRect(0, 0, target.width, target.height);
    g.drawImage(p.canvas, 0, 0);
    g.fillStyle = "#111";
    for (const box of p.boxes) g.fillRect(...box);
  };
  const draw = () => {
    const current = pages[page];
    visited.add(page);
    exportBtn.disabled = visited.size < pages.length;
    canvas.style.setProperty("--ratio", current.canvas.width / current.canvas.height);
    paint(canvas, current);
    prev.disabled = !page;
    next.disabled = page === pages.length - 1;
    undo.disabled = !current.boxes.length;
    index.textContent =
      (pages.length > 1 ? page + 1 + " / " + pages.length + " · " : "") +
      current.boxes.length +
      (current.boxes.length === 1 ? " mask" : " masks");
  };
  const point = (e) => {
    const b = canvas.getBoundingClientRect();
    return [
      ((e.clientX - b.left) * canvas.width) / b.width,
      ((e.clientY - b.top) * canvas.height) / b.height,
    ];
  };
  canvas.onpointerdown = (e) => {
    canvas.setPointerCapture(e.pointerId);
    drag = point(e);
  };
  const rectangle = (e) => {
    const [x, y] = point(e);
    return [
      Math.floor(Math.min(x, drag[0])),
      Math.floor(Math.min(y, drag[1])),
      Math.ceil(Math.abs(x - drag[0])),
      Math.ceil(Math.abs(y - drag[1])),
    ];
  };
  canvas.onpointermove = (e) => {
    if (drag) {
      draw();
      c.fillStyle = "#ef542dbb";
      c.fillRect(...rectangle(e));
    }
  };
  canvas.onpointercancel = () => {
    drag = null;
    draw();
  };
  canvas.onpointerup = (e) => {
    if (!drag) return;
    const box = rectangle(e);
    drag = null;
    const { boxes, lines } = pages[page];
    if (box[2] > 3 && box[3] > 3) boxes.push(box);
    else {
      const [x, y] = point(e);
      const hit = boxes.findIndex(([a, b, w, h]) => x >= a && x < a + w && y >= b && y < b + h);
      if (hit >= 0) boxes.splice(hit, 1);
      else {
        const b = lines
          .flatMap((l) => l.words)
          .find(({ bbox: b }) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)?.bbox;
        if (b) boxes.push(padded(b));
      }
    }
    draw();
  };
  const nav = pages.length > 1 ? line(prev, index, next) : line(index);
  const exportBtn = button(
    pages.length === 1 ? "Save flattened PNG" : "Save flattened PDF",
    () =>
      ctx.run(async (job) => {
        if (pages.length === 1) {
          const blob = await png(canvas);
          job.signal.throwIfAborted();
          save(blob, "redacted.png");
          return;
        }
        const url = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";
        const { PDFDocument } = await import(url);
        const pdf = await PDFDocument.create(),
          raster = el("canvas");
        for (const p of pages) {
          job.status("Flattening pages…");
          paint(raster, p);
          const img = await pdf.embedPng(await (await png(raster)).arrayBuffer());
          pdf.addPage([img.width, img.height]).drawImage(img);
        }
        const bytes = await pdf.save();
        job.signal.throwIfAborted();
        save(new Blob([bytes], { type: "application/pdf" }), "redacted.pdf");
      }),
    true,
  );
  draw();
  ctx.show(
    el("div", "note", "Review every page. Tap a word or mask to toggle it. Drag to cover anything missed."),
    canvas,
    nav,
    line(undo, exportBtn),
  );
}
const padded = (b) => [b.x0 - 5, b.y0 - 5, b.x1 - b.x0 + 10, b.y1 - b.y0 + 10];

function spreadsheet(ctx, pages) {
  const receipts = ctx.mode === "receipts";
  const rows = receipts
    ? [["Source", "Merchant", "Date", "Total"], ...pages.map(receipt)]
    : pages.flatMap(tableRows);
  let width = rows.reduce((n, r) => Math.max(n, r.length), 1);
  const wrap = el("div", "gridwrap"),
    table = el("table"),
    count = el("div", "note");
  wrap.append(table);
  const refresh = () => {
    count.textContent = rows.length + " rows · " + width + " columns";
    table.replaceChildren();
    rows.forEach((row, i) => {
      const tr = table.insertRow();
      const remove = button("−", () => {
        rows.splice(i, 1);
        refresh();
      });
      remove.setAttribute("aria-label", "Remove row " + (i + 1));
      tr.insertCell().append(remove);
      for (let j = 0; j < width; j++) {
        row[j] ??= "";
        const field = el("input");
        field.value = row[j];
        field.setAttribute("aria-label", "Row " + (i + 1) + ", column " + (j + 1));
        field.oninput = () => (row[j] = field.value);
        tr.insertCell().append(field);
      }
    });
  };
  refresh();
  const source = el("details");
  source.append(
    el("summary", "", "Check scanned text"),
    el("pre", "", pages.map((p) => p.name + "\n" + p.text).join("\n\n")),
  );
  ctx.show(
    el("div", "note", "Check the cells against the source. Missing values are left blank."),
    count,
    wrap,
    line(
      button("+ Row", () => {
        rows.push([]);
        refresh();
        wrap.scrollTop = wrap.scrollHeight;
      }),
      button("+ Column", () => {
        width++;
        refresh();
        wrap.scrollLeft = wrap.scrollWidth;
      }),
      button(
        "Save CSV",
        () => save(new Blob(["\ufeff", csv(rows)], { type: "text/csv;charset=utf-8" }), "spreadsheet.csv"),
        true,
      ),
    ),
    source,
  );
}
export async function documentTool(ctx, files) {
  const pages = [];
  let pixels = 0;
  await scanFiles(ctx, files, ({ name, text, lines, canvas }) => {
    const p = { name, text, lines };
    if (ctx.tool.id === "redact" && canvas) {
      pixels += canvas.width * canvas.height;
      if (pixels > 40000000)
        throw new Error("This document is too large for review. Split it into smaller PDFs.");
      p.canvas = canvas;
      p.boxes = maskedLines(lines).map((l) => padded(l.bbox));
    }
    pages.push(p);
  });
  if (!pages.length) throw new Error("No pages found.");
  if (ctx.tool.id === "redact") return pages[0].canvas ? redact(ctx, pages) : textReview(ctx, pages[0].text);
  if (!pages.some((p) => p.text)) throw new Error("No text found. Try a sharper image of printed English.");
  if (ctx.tool.id === "spreadsheet") return spreadsheet(ctx, pages);
  const area = editor(pages.map((p) => p.text).join("\n\n"), "Extracted text");
  const bar = actions(ctx, area, "extracted");
  bar.append(
    button("Read aloud", () => ctx.onOpenInVoice(area.value)),
    button("Redact", () => ctx.openLocal("redact", { text: area.value })),
  );
  ctx.show(
    el(
      "div",
      "note",
      pages.length + " page" + (pages.length === 1 ? "" : "s") + " · Review the extracted text",
    ),
    area,
    bar,
  );
}
export async function bookInput(ctx, file, narrate) {
  const pages = [];
  await scanFiles(ctx, [file], (p) => pages.push(p.text));
  const text = pages.join("\n\n").trim();
  if (!text) throw new Error("No readable text found.");
  narrate(ctx, text);
}
