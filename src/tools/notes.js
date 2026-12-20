import { actions, button, editor, el, line, select } from "./controls.js";
import { infer } from "./inference.js";
import { control } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";
import { noteLines, groupNotes, groupedText, coded } from "./note-groups.js";

export { noteLines, groupNotes, groupedText };

const TOOL = "cluster";
const tag = (node, id) => { try { node.dataset.tdControl = id; } catch {} };
// One control event per editing visit, with lengths only.
function watchEdits(area, id) {
  try {
    let before = area.value;
    area.addEventListener("focus", () => { before = area.value; });
    area.addEventListener("change", () => {
      control(id, { tool: TOOL, ...editShape(before, area.value) });
      before = area.value;
    });
  } catch {}
}

export async function sortNotes(ctx, file) {
  if (file.size > 120000 || (!/\.(txt|md|markdown)$/i.test(file.name) && !file.type.startsWith("text/")))
    throw coded("Choose a small TXT or Markdown list, or paste your notes.", file.size > 120000 ? "too_large" : "unsupported_format");
  const source = editor(await file.text(), "Source notes");
  const hint = el("div", "note", "One English note per line. Keep 2 to 120 notes, including repeats.");
  const go = button("Group notes", () => ctx.run(analyze), true);
  tag(go, "board.notes_group");
  watchEdits(source, "board.notes_source_edit");
  const result = el("section", "review-result");
  const original = el("details");
  const summary = el("summary", "", "Source notes");
  try {
    summary.addEventListener("click", (e) => {
      if (e.isTrusted) control("board.notes_source_toggle", { tool: TOOL, on: !original.open });
    });
  } catch {}
  original.append(summary, hint, source, line(go));
  original.open = true;
  source.oninput = () => {
    result.replaceChildren();
    go.disabled = !source.value.trim();
  };
  source.oninput();
  ctx.show(original, result);

  async function analyze(job) {
    const notes = noteLines(source.value);
    const vectors = await infer(job, "cluster", notes);
    job.signal.throwIfAborted();
    const auto = groupNotes(vectors);
    job.measure?.("note_groups", notes.length, auto.filter(group => group.length === 1).length);
    const labelFor = n => n + (n === 1 ? " group" : " groups");
    const count = select("Number of groups", { auto: "Auto · " + labelFor(auto.length) });
    for (let i = 1; i <= Math.min(12, notes.length); i++)
      count.add(new Option(labelFor(i), i));
    const output = editor("", "Grouped notes");
    const { bar, resetFeedback } = actions(ctx, output, "grouped-notes");
    const redact = button("Redact", () => ctx.openLocal("redact", { text: output.value }));
    tag(redact, "board.notes_redact");
    bar.append(redact);
    watchEdits(output, "board.notes_output_edit");
    try {
      count.addEventListener("change", () =>
        control("board.notes_count", { tool: TOOL, count: count.value === "auto" ? 0 : Number(count.value) }));
    } catch {}
    const drafts = new Map();
    function feedback() {
      resetFeedback();
      for (const btn of bar.children) btn.disabled = !output.value.trim();
    }
    output.oninput = () => {
      drafts.set(count.value, output.value);
      feedback();
    };
    count.onchange = () => {
      output.value = drafts.get(count.value) ?? groupedText(notes,
        count.value === "auto" ? auto : groupNotes(vectors, Number(count.value)));
      feedback();
    };
    count.onchange();
    const label = el("strong", "", notes.length + " notes");
    label.tabIndex = -1;
    result.replaceChildren(line(label, count),
      el("div", "note", "Edit headings or move lines before saving. Each group count keeps its own edits."),
      output, bar);
    go.disabled = true;
    original.open = false;
    label.focus();
  }
}
