import { actions, button, editor, el, line, save } from "./controls.js";
import { control, reportError } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";

// Telemetry for every workflow drawer. Labels are fixed workflow.* IDs; edits
// send only character counts. None of this changes what people see or when.
const stages = new WeakMap();
// Tags an error already reported, so studio.js and outer runners skip it.
// Symbol.for keeps the tag shared with files that do not import this one.
export const REPORTED = Symbol.for("td.reported");
// Mark an error reported without reporting it. Returns the error. Never throws.
export function markReported(err) {
  try {
    if (err && typeof err === "object" && !err[REPORTED]) Object.defineProperty(err, REPORTED, { value: true, writable: true, configurable: true });
  } catch {}
  return err;
}
// A plain message for people with a fixed reason (ERROR_CODES) for telemetry.
export const coded = (message, code) => Object.assign(Error(message), { code });
// A control event with the drawer's tool id: fixed labels, counts, lengths and
// positions only, never text. Never throws.
export function ctl(ctx, id, data) {
  try {
    control(id, { tool: ctx?.tool?.id, ...data });
  } catch {}
}
const GUARDED = Symbol.for("td.guarded");
// Remember where an error started so the step runner reports the right stage.
export function markStage(err, stage) {
  try {
    if (err && typeof err === "object" && !stages.has(err)) stages.set(err, stage);
  } catch {}
  return err;
}
// Report a failed workflow step once with its original error (err_name/err_code).
// The error object is tagged so an outer runner can skip a second report.
export function reportStep(ctx, err, stage = "run") {
  try {
    if (err == null || ctx?.signal?.aborted) return;
    if (typeof err === "object") {
      if (err[REPORTED]) return;
      markReported(err);
    }
    // Unmarked errors use the drawer's own stage rules so either reporter agrees.
    const where =
      stages.get(err) ??
      (err?.name === "EncodingError"
        ? "input_decode"
        : /dynamically imported module|Importing a module script failed/i.test(err?.message)
          ? "network"
          : stage);
    reportError(where, err, ctx?.tool?.id ? { tool: ctx.tool.id } : {});
  } catch {}
}
// Every later step a workflow starts with ctx.run reports its own failure.
export function guardSteps(ctx) {
  const run = ctx?.run;
  if (typeof run !== "function" || run[GUARDED]) return ctx;
  const guarded = (work, ...rest) =>
    run(async (job) => {
      guardSteps(job);
      try {
        return await work(job);
      } catch (e) {
        reportStep(job, e);
        throw e;
      }
    }, ...rest);
  guarded[GUARDED] = true;
  ctx.run = guarded;
  return ctx;
}
// One event per editing session: change fires once after a person edits a
// field and leaves it, with the length change only, never the words.
// Programmatic value changes fire nothing. onEdit errors are swallowed.
export function editSession(input, onEdit) {
  let before = input.value;
  input.addEventListener("focus", () => (before = input.value));
  input.addEventListener("change", () => {
    try {
      onEdit(editShape(before, input.value));
    } catch {}
    before = input.value;
  });
  return input;
}
// editSession reported as one control event. data is an object or a function
// that returns one at the time of the edit. Returns the input.
export const trackEdits = (input, id, data) =>
  editSession(input, (shape) => control(id, { ...(typeof data === "function" ? data() : data), ...shape }));
export const note = (text) => el("div", "note", text);
export function field(label, value = "") {
  const input = el("input", "wf-input");
  input.value = value;
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  return input;
}
// Pass a control id to count presses here; callers that report their own
// control for the box leave it out so one press is one event.
export function check(text, onchange, checked = false, id) {
  const label = el("label", "wf-check"),
    box = el("input");
  box.type = "checkbox";
  box.checked = checked;
  box.onchange = () => {
    if (id) control(id, { on: box.checked });
    onchange(box.checked);
  };
  label.append(box, document.createTextNode(text));
  return label;
}
export function report(ctx, text, review = false) {
  const area = editor(text, "Review result"),
    { bar, resetFeedback } = actions(ctx, area, ctx.tool.id);
  const gate = check("I checked this copy for private details", refresh, false, "workflow.review_gate");
  function refresh() {
    resetFeedback();
    for (const b of bar.children) b.disabled = !area.value.trim() || (review && !gate.firstChild.checked);
  }
  area.oninput = () => {
    gate.firstChild.checked = false;
    refresh();
  };
  trackEdits(area, "workflow.result_edit", { tool: ctx.tool?.id });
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
        control("workflow.move_up", { index: i - 1, count: rows.length });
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
  try {
    return await zipAndSave(job, items, name);
  } catch (e) {
    throw markStage(e, "export");
  }
}
async function zipAndSave(job, items, name) {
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
