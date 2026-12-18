import { actions, button, editor, el, line, select } from "./controls.js";
import { infer } from "./inference.js";
import { control } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";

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

// The message stays the person's guidance. err.code is a fixed reason for diagnostics.
const coded = (message, code) => Object.assign(Error(message), { code });

export function noteLines(text) {
  if (text.length > 30000) throw coded("Use up to 30,000 characters per list.", "too_large");
  const notes = text.split(/\r\n?|\n/).map(s => s.trim()).filter(Boolean);
  if (notes.length < 2 || notes.length > 120)
    throw coded("Use 2 to 120 notes, one per line.", notes.length < 2 ? "empty_input" : "too_large");
  if (notes.some(note => note.length > 1000)) throw coded("Split notes longer than 1,000 characters across lines.", "too_large");
  return notes;
}

// Average-link clustering on normalized sentence embeddings. Keep source indices
// so identical lines remain distinct and each group reads in its original order.
export function groupNotes(vectors, target = 0) {
  const groups = vectors.map((_, i) => [i]);
  // A plain loop sums in the same order as reduce, without a callback per element.
  const scores = vectors.map(a => vectors.map(b => {
    let s = 0;
    for (let i = 0; i < a.length; i++) s += a[i] * b[i];
    return s;
  }));
  while (groups.length > Math.max(1, target)) {
    let best = -Infinity, left, right;
    for (const [i, a] of groups.entries()) {
      for (let j = i + 1; j < groups.length; j++) {
        const score = scores[a[0]][groups[j][0]];
        if (score > best) { best = score; left = i; right = j; }
      }
    }
    if (!target && best < 0.58) break;
    const a = groups[left], b = groups[right];
    for (const [k] of groups) {
      const mean = (scores[a[0]][k] * a.length + scores[b[0]][k] * b.length) / (a.length + b.length);
      scores[k][a[0]] = scores[a[0]][k] = mean;
    }
    a.push(...b);
    groups.splice(right, 1);
  }
  return groups.map(group => group.sort((a, b) => a - b));
}

// Labels are hints taken from the notes themselves. Prefer terms that recur
// within a group and are uncommon elsewhere in the list.
export function groupedText(notes, groups) {
  const skip = new Set("and are but can could for from have how into need our should that the their this was with would you your".split(" "));
  const terms = notes.map(note => new Set((note.toLowerCase().match(/[a-z]{3,}/g) || []).filter(w => !skip.has(w))));
  const counts = new Map();
  for (const words of terms) for (const w of words) counts.set(w, (counts.get(w) || 0) + 1);
  return groups.map((group, i) => {
    const scores = new Map();
    for (const index of group) for (const w of terms[index]) {
      scores.set(w, (scores.get(w) || 0) + 1 / Math.sqrt(counts.get(w)));
    }
    const words = [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a) || b.length - a.length);
    const heading = words.slice(0, 2).map(w => w[0].toUpperCase() + w.slice(1)).join(" · ");
    return ["# " + (heading || "Group " + (i + 1)), ...group.map(index => notes[index])].join("\n");
  }).join("\n\n");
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
