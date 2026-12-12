import { actions, button, editor, el, line, save } from "./controls.js";
export const note = (text) => el("div", "note", text);
export function field(label, value = "") {
  const input = el("input", "wf-input");
  input.value = value;
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  return input;
}
export function check(text, onchange, checked = false) {
  const label = el("label", "wf-check"),
    box = el("input");
  box.type = "checkbox";
  box.checked = checked;
  box.onchange = () => onchange(box.checked);
  label.append(box, document.createTextNode(text));
  return label;
}
export function report(ctx, text, review = false) {
  const area = editor(text, "Review result"),
    { bar, resetFeedback } = actions(ctx, area, ctx.tool.id);
  const gate = check("I checked this copy for private details", refresh);
  function refresh() {
    resetFeedback();
    for (const b of bar.children) b.disabled = !area.value.trim() || (review && !gate.firstChild.checked);
  }
  area.oninput = () => {
    gate.firstChild.checked = false;
    refresh();
  };
  refresh();
  const wrapper = el("section", "wf-report");
  wrapper.append(area, ...(review ? [gate] : []), bar);
  return wrapper;
}
export function ordered(rows, render) {
  const list = el("div", "wf-list");
  list.tabIndex = -1;
  function draw(focus) {
    list.replaceChildren();
    rows.forEach((row, i) => {
      const up = button("Move up", () => {
        rows.splice(i, 1);
        rows.splice(i - 1, 0, row);
        draw(i - 1);
      });
      up.disabled = i === 0;
      const card = el("section", "wf-card");
      card.append(line(el("strong", "", row.name), up), ...render(row, i));
      list.append(card);
      if (i === focus) (up.disabled ? list : up).focus();
    });
  }
  draw();
  return list;
}
export async function downloadBatch(job, items, name) {
  job.signal.throwIfAborted();
  if (items.length === 1)
    return save(items[0], name + "." + (items[0].type === "application/pdf" ? "pdf" : "png"));
  const url = "https://cdn.jsdelivr.net/npm/fflate@0.8.2/esm/browser.js";
  const { zipSync } = await import(url);
  const files = {};
  for (const [i, item] of items.entries()) {
    job.signal.throwIfAborted();
    files[name + "-" + (i + 1) + (item.type === "application/pdf" ? ".pdf" : ".png")] = new Uint8Array(
      await item.arrayBuffer(),
    );
  }
  job.signal.throwIfAborted();
  return save(new Blob([zipSync(files, { level: 0 })], { type: "application/zip" }), name + ".zip");
}
export async function pdfLib() {
  const url = "https://cdn.jsdelivr.net/npm/pdf-lib@1.17.1/dist/pdf-lib.esm.min.js";
  return import(url);
}
