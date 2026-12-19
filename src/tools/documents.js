import { appendShare, el, button, line, actions, editor, save } from "./controls.js";
import { maskedLines, mask, csv, receipt, tableRows } from "./formats.js";
import { scanFiles, png } from "./local-vision.js";
import { quoteReview, editSession, trackToggle } from "./quote-review.js";
import { control, reportError } from "../ui/metrics.js";
import { verifiedImport } from "./verified-import.js";

// A fixed reason the collector can group by. The message stays the person's guidance.
const failure = (message, code) => Object.assign(new Error(message), { code });
// Report once at the precise stage. The drawer's run handler skips errors marked here.
const REPORTED = Symbol.for("td.reported");
function reported(stage, err, tool) {
  if (err && typeof err === "object") {
    if (err[REPORTED]) return;
    try { Object.defineProperty(err, REPORTED, { value: true }); } catch {}
  }
  reportError(stage, err, { tool });
}
// Mark a button for the shared click listener. It sends only this fixed label.
const tagged = (node, id) => ((node.dataset.tdControl = id), node);

function liveNote(tag = "div") {
  const note = el(tag, "note");
  note.setAttribute("aria-live", "polite");
  return note;
}

function announce(note, text) {
  if (note.textContent !== text) note.textContent = text;
}

function reviewActions(ctx, area, name, original, ready, ...extra) {
  const { bar, resetFeedback } = actions(ctx, area, name);
  const note = liveNote();
  bar.append(...extra);
  area.oninput = () => {
    resetFeedback();
    const value = area.value.trim();
    const blocked = !value || value === original?.value.trim();
    for (const action of bar.children) action.disabled = blocked;
    announce(
      note,
      !value ? "Enter text to continue." : blocked ? "Hide a detail or edit the copy before sharing." : ready,
    );
  };
  area.oninput();
  return [note, area, bar];
}

function textReview(ctx, text) {
  const source = editor(text, "Original text"),
    result = editor(mask(text), "Review redacted text");
  const auto = result.value.split("[redacted]").length - 1;
  ctx.measure?.("redact_text_auto", auto, auto ? 0 : 1);
  const custom = el("input");
  custom.placeholder = "Name or phrase to hide";
  custom.setAttribute("aria-label", custom.placeholder);
  // Keep a manually reviewed copy as the base for additional masking.
  // Reapply the complete phrase on every input, never the partial keystrokes.
  let reviewed;
  const hint = liveNote();
  const reset = tagged(button("Reset manual edits", () => {
    reviewed = undefined;
    source.readOnly = false;
    reset.hidden = true;
    announce(hint, "Separate names with commas.");
    update();
    result.focus();
  }), "documents.redact_text_reset");
  reset.hidden = true;
  announce(hint, "Separate names with commas.");
  result.addEventListener("input", () => {
    reviewed = result.value.trim() && result.value !== source.value ? result.value : undefined;
    source.readOnly = !!reviewed;
    reset.hidden = !reviewed;
    announce(hint, reviewed ? "New masks apply to your edited copy. Reset to edit the original." : "Separate names with commas.");
  });
  const update = () => {
    let s = reviewed ?? mask(source.value);
    for (const word of custom.value
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean)) {
      s = s.replace(new RegExp(word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), "[redacted]");
    }
    result.value = s;
    result.oninput();
  };
  custom.oninput = source.oninput = update;
  editSession(source, "documents.redact_source_edit");
  editSession(custom, "documents.redact_phrase_edit");
  editSession(result, "documents.redact_text_edit");
  custom.enterKeyHint = "next";
  custom.onkeydown = (e) => {
    if (e.key === "Enter" && !e.isComposing) result.focus();
  };
  ctx.show(
    hint,
    reset,
    source,
    custom,
    ...reviewActions(ctx, result, "redacted", source, "Review before sharing."),
  );
}

function redact(ctx, pages) {
  const canvas = el("canvas", "redaction"),
    c = canvas.getContext("2d"),
    index = liveNote("span");
  index.tabIndex = -1;
  let page = 0,
    drag,
    preview,
    kb,
    listed,
    words = [];
  const visited = new Set();
  const review = el("input");
  review.type = "checkbox";
  const confirmation = el("label", "note");
  confirmation.append(review, " I reviewed every page and checked the masks.");
  const updateExport = () => {
    const unmasked = pages.flatMap((p, i) => p.boxes.length ? [] : [i + 1]);
    const masked = unmasked.length < pages.length;
    review.disabled = !!(drag || kb) || !masked || visited.size < pages.length;
    exportBtn.disabled = review.disabled || (pages.length > 1 && !review.checked);
    guidance.textContent = !masked ? "Add a mask before saving. Tap a word or drag over sensitive details." :
      pages.length > 1 && unmasked.length ? "Pages without masks: " + unmasked.join(", ") + ". Check these before saving." :
      "Tap a word or mask to toggle it. Drag to cover anything missed.";
  };
  review.onchange = (e) => {
    if (e?.isTrusted) control("documents.redact_reviewed", { on: review.checked, count: pages.length });
    updateExport();
  };
  const prev = button("Previous", () => {
      page--;
      control("documents.redact_page_prev", { index: page + 1, count: pages.length });
      draw();
    }),
    next = button("Next", () => {
      page++;
      control("documents.redact_page_next", { index: page + 1, count: pages.length });
      draw();
    });
  // Every change saves the prior boxes, so Undo also restores a removed mask.
  const edit = (fn, p = pages[page], before = p.boxes.slice()) => {
    review.checked = false;
    fn(p.boxes);
    if (p.boxes.length !== before.length && (p.history ??= []).push(before) > 64) p.history.shift();
  };
  const toggle = (x, y) => edit((boxes) => {
    const hit = boxes.findIndex(([a, b, w, h]) => x >= a && x < a + w && y >= b && y < b + h);
    if (hit >= 0) boxes.splice(hit, 1);
    else {
      const b = pages[page].lines
        .flatMap((l) => l.words)
        .find(({ bbox: b }) => x >= b.x0 && x <= b.x1 && y >= b.y0 && y <= b.y1)?.bbox;
      if (b) boxes.push(padded(b));
    }
  });
  const undo = tagged(button("Undo mask", () => {
    const p = pages[page], prior = p.history?.pop();
    review.checked = false;
    if (prior) p.boxes.splice(0, p.boxes.length, ...prior);
    else p.boxes.pop();
    draw();
  }), "documents.redact_undo");
  // Keyboard path: one select for detected words and one movable box, so a
  // dense page never becomes thousands of tab stops. The outline is a DOM
  // overlay, so export pixels never include it.
  const mark = el("div", "mask-mark");
  mark.setAttribute("aria-hidden", "true");
  mark.style.cssText = "position:absolute;pointer-events:none;outline:3px solid var(--gold,#a77a08);background:#f5cc5844";
  const show = (r) => {
    mark.hidden = !r;
    if (r) {
      const { width: W, height: H } = pages[page].canvas;
      ["left", "top", "width", "height"].forEach((k, i) => (mark.style[k] = (r[i] * 100) / (i % 2 ? H : W) + "%"));
    }
  };
  const pick = el("select", "studio-btn"),
    pickLabel = el("label", "", "Detected word "),
    masked = el("input"),
    maskedLabel = el("label", "", " Mask this word");
  masked.type = "checkbox";
  pickLabel.append(pick);
  maskedLabel.prepend(masked);
  // The checkbox owns only the word's exact padded box. A larger mask that
  // also covers other content is never removed from here.
  const cover = el("small");
  cover.id = "mask-word-cover";
  masked.setAttribute("aria-describedby", cover.id);
  const wordState = () => {
    const b = words[pick.selectedIndex]?.bbox;
    if (!b) return {};
    const r = padded(b), boxes = pages[page].boxes,
      exact = boxes.findIndex((x) => x.every((v, i) => v === r[i])),
      over = boxes.filter(([a, y, w, h]) => a < b.x1 && b.x0 < a + w && y < b.y1 && b.y0 < y + h),
      full = over.some(([a, y, w, h]) => a <= b.x0 && y <= b.y0 && a + w >= b.x1 && y + h >= b.y1);
    return { r, exact, full, part: over.length > 0 };
  };
  const syncWord = () => {
    const s = wordState(), own = s.exact >= 0;
    masked.checked = own || !!s.full;
    masked.indeterminate = !own && !s.full && !!s.part;
    masked.disabled = !!kb || !s.r || (!own && !!s.full);
    cover.textContent = own ? "" : s.full ? "Covered by a larger mask." : s.part ? "Partly covered. Check to mask the whole word." : "";
    cover.hidden = !cover.textContent;
    if (!kb) show([pick, masked].includes(document.activeElement) && s.r);
  };
  pick.onchange = (e) => {
    if (e?.isTrusted) control("documents.redact_word_pick", { index: pick.selectedIndex + 1, count: words.length });
    syncWord();
  };
  masked.onchange = (e) => {
    const s = wordState();
    if (e?.isTrusted) control("documents.redact_word_mask", { on: s.exact < 0, index: page + 1 });
    if (s.exact >= 0) edit((boxes) => boxes.splice(s.exact, 1));
    else if (s.r && !s.full) edit((boxes) => boxes.push(s.r));
    draw();
  };
  const help = el("div", "note", "Arrow keys move the box. Shift with arrows resizes it. Enter adds the mask. Escape cancels."),
    where = liveNote("span"),
    stop = (place) => {
      control(place ? "documents.redact_box_place" : "documents.redact_box_cancel", { index: page + 1 });
      if (place) edit((boxes) => boxes.push(kb.map(Math.round)));
      kb = null;
      boxBar.hidden = true;
      for (const a of ["tabindex", "aria-label"]) canvas.removeAttribute(a);
      draw();
      addBox.focus();
    },
    cancel = button("Cancel box", () => stop()),
    addBox = tagged(button("Add box", () => {
      const { width: W, height: H } = pages[page].canvas;
      kb ??= [W * 0.35, H * 0.45, W * 0.3, H * 0.06];
      boxBar.hidden = false;
      // Keep the box reachable if the user tabs away to review another control.
      canvas.tabIndex = 0;
      canvas.setAttribute("aria-label", "Mask box. " + help.textContent);
      draw();
      canvas.focus();
    }), "documents.redact_box_add"),
    boxBar = el("div");
  boxBar.append(help, where, " ", cancel);
  boxBar.hidden = true;
  canvas.onkeydown = (e) => {
    if (!kb) return;
    if (e.key === "Escape" || e.key === "Enter") return e.preventDefault(), e.stopPropagation(), stop(e.key === "Enter");
    const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!d) return;
    e.preventDefault();
    const { width: W, height: H } = pages[page].canvas,
      [x, y, w, h] = kb,
      sx = W / 50,
      sy = H / 50;
    if (e.shiftKey) {
      kb[2] = Math.min(W - x, Math.max(sx, w + d[0] * sx));
      kb[3] = Math.min(H - y, Math.max(sy, h + d[1] * sy));
    } else {
      kb[0] = Math.min(W - w, Math.max(0, x + d[0] * sx));
      kb[1] = Math.min(H - h, Math.max(0, y + d[1] * sy));
    }
    draw();
  };
  const wordBar = line(pickLabel, maskedLabel, cover, addBox);
  wordBar.classList.add("mask-words");
  wordBar.addEventListener("focusin", syncWord);
  wordBar.addEventListener("focusout", () => { if (!kb) show(null); });
  const paintPage = (g, p) => {
    g.fillStyle = "#fff";
    g.fillRect(0, 0, p.canvas.width, p.canvas.height);
    g.drawImage(p.canvas, 0, 0);
    g.fillStyle = "#111";
    for (const box of p.boxes) g.fillRect(...box);
  };
  const paint = (target, p) => {
    target.width = p.canvas.width;
    target.height = p.canvas.height;
    paintPage(target.getContext("2d"), p);
  };
  const draw = () => {
    const current = pages[page];
    preview = null;
    visited.add(page);
    updateExport();
    sheet.style.setProperty("--ratio", current.canvas.width / current.canvas.height);
    paint(canvas, current);
    const focused = document.activeElement;
    prev.disabled = !!(drag || kb) || !page;
    next.disabled = !!(drag || kb) || page === pages.length - 1;
    undo.disabled = !!(drag || kb) || !(current.boxes.length || current.history?.length);
    if (listed !== page) {
      listed = page;
      words = current.lines.flatMap((l) => l.words).filter((w) => w.text?.trim());
      pick.replaceChildren(...words.map((w, i) => new Option(i + 1 + ". " + w.text)));
      pickLabel.hidden = maskedLabel.hidden = cover.hidden = !words.length;
    }
    syncWord();
    if (kb) {
      show(kb);
      const pct = (v, t) => Math.round((v * 100) / t) + "%";
      announce(where, `Box ${pct(kb[0], current.canvas.width)} across, ${pct(kb[1], current.canvas.height)} down, ${pct(kb[2], current.canvas.width)} wide, ${pct(kb[3], current.canvas.height)} tall.`);
    }
    announce(
      index,
      (pages.length > 1 ? page + 1 + " / " + pages.length + " · " : "") +
        current.boxes.length +
        (current.boxes.length === 1 ? " mask" : " masks"),
    );
    if (!drag && focused?.disabled && [prev, next, undo].includes(focused)) index.focus();
  };
  const point = (e, b = canvas.getBoundingClientRect()) => {
    return [
      ((e.clientX - b.left) * canvas.width) / b.width,
      ((e.clientY - b.top) * canvas.height) / b.height,
    ];
  };
  // The lens mirrors the already masked canvas. It never touches export pixels.
  const sheet = el("div", "mask-sheet");
  const lens = el("canvas", "mask-lens");
  lens.width = 224;
  lens.height = 144;
  lens.hidden = true;
  lens.setAttribute("aria-hidden", "true");
  sheet.append(canvas, lens, mark);
  function magnify(e, bounds) {
    if (e.pointerType !== "touch") return;
    bounds ??= canvas.getBoundingClientRect();
    const [x, y] = point(e, bounds);
    const k = canvas.width / bounds.width / 5;
    const g = lens.getContext("2d");
    g.clearRect(0, 0, 224, 144);
    g.drawImage(canvas, x - 112*k, y - 72*k, 224*k, 144*k, 0, 0, 224, 144);
    g.strokeStyle = "#ef542d";
    g.lineWidth = 3;
    g.beginPath();
    g.arc(112, 72, 9, 0, 2*Math.PI);
    g.stroke();
    lens.style.left = x > canvas.width/2 ? "4px" : "auto";
    lens.style.top = y > canvas.height/2 ? "4px" : "auto";
    lens.hidden = false;
  }
  canvas.onpointerdown = (e) => {
    if (drag && e.pointerType === "touch") {
      // A pinch must never turn the first contact into a tap that removes a mask.
      canvas.onpointercancel(drag);
      return;
    }
    if (drag || kb || e.button !== 0 || e.isPrimary === false) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { pointerId: e.pointerId, start: point(e), moved: false, t: performance.now(),
      exceedsSlop: (p) => Math.hypot(p.clientX - e.clientX, p.clientY - e.clientY) > (e.pointerType === "touch" ? 6 : 3) };
    draw();
    magnify(e);
  };
  const rectangle = (e, bounds = canvas.getBoundingClientRect()) => {
    const [x, y] = point(e, bounds),
      [a, b] = drag.start;
    const left = Math.floor(Math.min(x, a)),
      top = Math.floor(Math.min(y, b));
    return [left, top, Math.ceil(Math.max(x, a)) - left, Math.ceil(Math.max(y, b)) - top];
  };
  canvas.onpointermove = (e) => {
    if (drag?.pointerId === e.pointerId) {
      const bounds = canvas.getBoundingClientRect();
      drag.moved ||= drag.exceedsSlop(e);
      // Restore only the previous preview, including any masks beneath it.
      if (preview) {
        c.save();
        c.beginPath();
        c.rect(...preview);
        c.clip();
        paintPage(c, pages[page]);
        c.restore();
      }
      preview = rectangle(e, bounds);
      c.fillStyle = "#ef542dbb";
      c.fillRect(...preview);
      magnify(e, bounds);
    }
  };
  canvas.onpointercancel = canvas.onlostpointercapture = (e) => {
    if (drag?.pointerId !== e.pointerId) return;
    drag = null;
    lens.hidden = true;
    draw();
  };
  canvas.onpointerup = (e) => {
    if (drag?.pointerId !== e.pointerId) return;
    review.checked = false;
    const before = pages[page].boxes.length;
    if (drag.exceedsSlop(e)) {
      const box = rectangle(e);
      if (box[2] && box[3]) {
        edit((boxes) => boxes.push(box));
        control("documents.redact_drag", { drag: true, drag_ms: performance.now() - drag.t, index: page + 1 });
      }
    } else if (!drag.moved) {
      toggle(...drag.start);
      const after = pages[page].boxes.length;
      if (after !== before) control("documents.redact_tap", { on: after > before, index: page + 1 });
    }
    drag = null;
    lens.hidden = true;
    draw();
  };
  const nav = pages.length > 1 ? line(prev, index, next) : line(index);
  const exportBtn = button(
    pages.length === 1 ? "Save flattened PNG" : "Save flattened PDF",
    () => {
      control("documents.redact_export", { count: pages.length });
      ctx.run(async (job) => {
        try {
          const all = pages.flatMap((p) => p.boxes),
            auto = pages.flatMap((p) => p.auto);
          job.measure?.("redact_export_fixes", all.length,
            all.filter((b) => !auto.includes(b)).length + auto.filter((b) => !all.includes(b)).length);
          if (pages.length === 1) {
            const blob = await png(canvas);
            job.signal.throwIfAborted();
            save(blob, "redacted.png");
            return;
          }
          const url = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";
          const { PDFDocument } = await verifiedImport(url, "72c052d97b4d5d9fa6cdbdcb7ad709f03d4ddb1122390cb3afeba4d88651d969");
          const pdf = await PDFDocument.create(),
            raster = el("canvas");
          try {
            for (const p of pages) {
              job.status("Flattening pages…");
              paint(raster, p);
              const img = await pdf.embedPng(await (await png(raster)).arrayBuffer());
              pdf.addPage([img.width, img.height]).drawImage(img);
            }
          } finally {
            // Free the page-sized scratch canvas; the PDF holds the encoded pages.
            raster.width = raster.height = 0;
          }
          const bytes = await pdf.save();
          job.signal.throwIfAborted();
          save(new Blob([bytes], { type: "application/pdf" }), "redacted.pdf");
        } catch (err) {
          // The PDF library import, page encoding and save fail here with their own error.
          if (!job.signal.aborted) reported("export", err, ctx.tool.id);
          throw err;
        }
      });
    },
    true,
  );
  const guidance = liveNote("div");
  ctx.measure?.("redact_auto", pages.length, pages.filter((p) => !p.auto.length).length);
  draw();
  ctx.show(
    guidance,
    sheet,
    wordBar,
    boxBar,
    nav,
    ...(pages.length > 1 ? [confirmation] : []),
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
  const blanks = (rs) => rs.reduce((n, r) => n + width - r.filter((c) => String(c ?? "").trim()).length, 0);
  const snapshot = r => {
    let end = r.length;
    while (end && !r[end - 1]) end--;
    return JSON.stringify(r.slice(0, end).map(v => v ?? ""));
  };
  const initial = ctx.measure && new Map(rows.map(r => [r, snapshot(r)]));
  ctx.measure?.(receipts ? "receipt_rows" : "sheet_rows", rows.length, blanks(rows));
  const measureFixes = () => {
    if (!initial) return;
    const current = new Set(rows);
    const deleted = [...initial.keys()].filter(r => !current.has(r)).length;
    ctx.measure("sheet_fixes", rows.length + deleted, rows.filter(r => initial.get(r) !== snapshot(r)).length + deleted);
  };
  const wrap = el("div", "gridwrap"),
    table = el("table"),
    count = el("div", "note"),
    hint = el("div", "note");
  wrap.append(table);
  wrap.onkeydown = e => {
    if (e.target !== wrap || wrap.scrollWidth <= wrap.clientWidth) return;
    const x = { Home: 0, End: wrap.scrollWidth, ArrowLeft: wrap.scrollLeft - 48, ArrowRight: wrap.scrollLeft + 48 }[e.key];
    if (x === undefined) return;
    e.preventDefault();
    wrap.scrollLeft = x;
  };
  // Only an overflowing grid takes keyboard focus and shows the scroll hint.
  hint.id = "sheet-scroll-hint";
  const fits = () => {
    const x = wrap.scrollWidth > wrap.clientWidth + 1,
      y = wrap.scrollHeight > wrap.clientHeight + 1;
    hint.hidden = !(x || y);
    hint.textContent = "Scroll " + (x && y ? "sideways and down" : x ? "sideways" : "down") +
      " to see every " + (x && y ? "row and column" : x ? "column" : "row") + ". Arrow keys scroll when the table is focused.";
    if (x || y) {
      wrap.tabIndex = 0;
      wrap.setAttribute("role", "region");
      wrap.setAttribute("aria-label", "Spreadsheet, scrollable");
      wrap.setAttribute("aria-describedby", hint.id);
    } else for (const n of ["tabindex", "role", "aria-label", "aria-describedby"]) wrap.removeAttribute(n);
  };
  if (typeof ResizeObserver === "function") {
    // Showing the scroll hint changes the enclosing card's height. Let the
    // current resize delivery finish before writing to that layout.
    let frame;
    const watch = new ResizeObserver(() => {
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        fits();
      });
    });
    watch.observe(wrap);
    watch.observe(table);
    ctx.cleanup(() => {
      watch.disconnect();
      if (frame != null) cancelAnimationFrame(frame);
    });
  }
  const focusCell = (i, j = 0) => (table.rows[i]?.cells[j + 1].lastChild || addRow).focus();
  // Adding a row or column only appends cells, so keep the rest of the table.
  const addRow = tagged(button("+ Row", () => {
    rows.push([]);
    refresh(restore, rows.length - 1);
    focusCell(rows.length - 1);
  }), "documents.sheet_add_row");
  const addColumn = tagged(button("+ Column", () => {
    width++;
    // Going from one column to two adds a remove button to the first cell.
    refresh(restore, 0, width > 2 ? width - 1 : 0);
    focusCell(0, width - 1);
  }), "documents.sheet_add_column");
  const download = button(
    "Save CSV",
    () => {
      control("documents.sheet_save_csv", { count: rows.length, index: width });
      measureFixes();
      save(new Blob(["\ufeff", csv(rows)], { type: "text/csv;charset=utf-8" }), "spreadsheet.csv");
    },
    true,
  );
  let restore;
  const undo = tagged(button("Undo delete", () => restore?.()), "documents.sheet_undo_delete");
  const bar = line(addRow, addColumn, undo, download);
  let sending = false;
  const send = button("Send to chat", async () => {
    const text = csv(rows);
    control("documents.sheet_send", { count: rows.length, chars: text.length });
    measureFixes();
    sending = true;
    update(" · Sending…");
    let ok = false;
    try {
      ok = await ctx.onSendToHost({ summary: text, structured: { csv: text } });
    } catch (err) {
      reported("host", err, ctx.tool.id);
    }
    sending = false;
    update(text !== csv(rows) ? "" : ok ? " · Sent" : " · Chat unavailable. Use Save CSV.");
  });
  appendShare(ctx, bar, send);
  count.setAttribute("role", "status");
  const update = (status = "") => {
    send.disabled = sending || !rows.length;
    announce(count, rows.length + " rows · " + width + " columns" + status);
  };
  // Build rows from `from` on, or with `column` add only that column to each row.
  const refresh = (undoDelete, from = 0, column = 0) => {
    restore = undoDelete;
    undo.hidden = !restore;
    update();
    download.disabled = addColumn.disabled = !rows.length;
    if (!from && !column) table.replaceChildren();
    rows.forEach((row, i) => {
      if (i < from) return;
      const tr = column ? table.rows[i] : table.insertRow();
      if (!column) {
        const remove = tagged(button("−", () => {
          rows.splice(i, 1);
          refresh(() => {
            rows.splice(i, 0, row);
            refresh();
            focusCell(i);
          });
          focusCell(Math.min(i, rows.length - 1));
        }), "documents.sheet_remove_row");
        remove.setAttribute("aria-label", "Remove row " + (i + 1));
        tr.insertCell().append(remove);
      }
      for (let j = column; j < width; j++) {
        row[j] ??= "";
        const field = el("input");
        field.value = row[j];
        field.setAttribute("aria-label", "Row " + (i + 1) + ", column " + (j + 1));
        field.oninput = () => {
          row[j] = field.value;
          update();
        };
        field.onkeydown = (e) => {
          if (e.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
          const key = e.key;
          if (key !== "Enter" && (e.shiftKey || (key !== "ArrowUp" && key !== "ArrowDown"))) return;
          const next = i + (e.shiftKey || key === "ArrowUp" ? -1 : 1);
          if (rows[next]) {
            e.preventDefault();
            focusCell(next, j);
          }
        };
        const cell = tr.insertCell();
        if (i === 0 && width > 1) {
          const drop = tagged(button("−", () => {
            const values = rows.map(r => r.splice(j, 1)[0]);
            width--;
            refresh(() => {
              rows.forEach((r, k) => r.splice(j, 0, values[k] ?? ""));
              width++;
              refresh();
              focusCell(0, j);
            });
            focusCell(0, Math.min(j, width - 1));
          }), "documents.sheet_remove_column");
          drop.title = "Remove column " + (j + 1);
          drop.setAttribute("aria-label", drop.title);
          cell.style.cssText = "position:relative;padding-right:44px";
          drop.style.cssText = "position:absolute;right:0;top:0";
          cell.append(drop);
        }
        cell.append(field);
      }
    });
  };
  refresh();
  fits();
  editSession(table, "documents.sheet_cell_edit");
  const source = el("details");
  trackToggle(source, "documents.sheet_source_toggle");
  source.append(
    el("summary", "", "Check scanned text"),
    el("pre", "", pages.map((p) => p.name + "\n" + p.text).join("\n\n")),
  );
  ctx.show(
    el("div", "note", receipts
      ? "Source includes filenames. Edit or remove them before saving or sending."
      : "Check the cells against the scanned text."),
    count,
    hint,
    wrap,
    bar,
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
        throw failure("This document is too large for review. Split it into smaller PDFs.", "too_large");
      p.canvas = canvas;
      p.boxes = maskedLines(lines).map((l) => padded(l.bbox));
      p.auto = p.boxes.slice();
    }
    pages.push(p);
  });
  if (!pages.length) throw failure("No pages found.", "empty_input");
  if (ctx.tool.id === "redact") return pages[0].canvas ? redact(ctx, pages) : textReview(ctx, pages[0].text);
  if (!pages.some((p) => p.text)) throw failure("No text found. Try a sharper image of printed English.", "empty_input");
  if (ctx.tool.id === "spreadsheet") return spreadsheet(ctx, pages);
  ctx.measure?.("extract_pages", pages.length, pages.filter((p) => !p.text?.trim()).length);
  const area = editor(pages.map((p) => p.text).join("\n\n"), "Extracted text");
  const review = quoteReview(() => area.value);
  area.addEventListener("input", () => review.refresh());
  editSession(area, "documents.extract_text_edit", { count: pages.length });
  ctx.show(
    ...reviewActions(
      ctx,
      area,
      "extracted",
      null,
      pages.length + " page" + (pages.length === 1 ? "" : "s") + " · Review the extracted text",
      ...(ctx.onOpenInVoice ? [tagged(button("Text to Speech", () => ctx.onOpenInVoice(area.value)), "documents.extract_to_voice")] : []),
      tagged(button("Redact", () => ctx.openLocal("redact", { text: area.value })), "documents.extract_to_redact"),
    ),
    review,
  );
}
export async function bookInput(ctx, file, narrate) {
  const pages = [];
  await scanFiles(ctx, [file], (p) => pages.push(p.text));
  const text = pages.join("\n\n").trim();
  if (!text) throw failure("No readable text found.", "empty_input");
  narrate(ctx, text);
}
