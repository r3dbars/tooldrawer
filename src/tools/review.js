import { el, button, line, editor, actions, select } from "./controls.js";
import { scanFiles } from "./local-vision.js";
import { infer } from "./inference.js";
import { editSession } from "./quote-review.js";
import { passages, compareRows, reviewNames, rankedLines, THREAD_BUDGETS } from "./review-rules.js";
import { control } from "../ui/metrics.js";

export { passages, compareRows, reviewNames, rankedLines };

// A fixed reason the collector can group by. The message stays the person's guidance.
const failure = (message, code) => Object.assign(new Error(message), { code });

export const samples = {
  cluster: [[
    "Send the invoice for May",
    "Book flights to Lisbon",
    "Fix the password reset link",
    "Check if the client paid the bill",
    "Reserve a hotel in Portugal",
    "Login fails after changing my password",
    "Email the receipt for the payment",
    "Find a return ticket from Lisbon",
    "Forgotten passwords should be easier to recover",
  ].join("\n")],
  compare: [
    "Included\nInstallation\nDelivery\nPrice $900\nExcluded\nPainting",
    "Included\nPainting\nDelivery\nPrice $1,200\nExcluded\nInstallation",
  ],
  "client-check": [
    "Prepared for: Northwind Studio\nOur project team will work with Contoso Ltd on the new storefront.\nInvoice to: Northwind Studio",
    "Northwind Studio",
  ],
  "fit-thread": [
    "Mira: Delivery is planned for May 12.\nSam: Can we get blue posters?\nMira: Correction, delivery is now May 16.\nSam: I can meet the driver at noon.",
    "When will the delivery arrive?",
  ],
};

async function read(ctx, file) {
  const pages = [];
  if (file.size > 32e6) throw failure("Choose a file under 32 MB.", "too_large");
  await scanFiles(ctx, [file], ({ text }) => pages.push(text));
  const value = pages.join("\n\n");
  if (!value.trim()) throw failure("No readable text. Paste your text instead.", "empty_input");
  return value;
}
function field(label, value) {
  const input = el("input", "review-field");
  input.placeholder = label;
  input.setAttribute("aria-label", label);
  input.value = value || "";
  return input;
}
export async function openReview(ctx, file, example) {
  const type = ctx.tool.id,
    compare = type === "compare",
    thread = type === "fit-thread";
  const first = editor(await read(ctx, file), compare ? "Original" : "Source text");
  const prompt = compare
    ? "Revised version"
    : thread
      ? "What do you need from this thread?"
      : "Intended client";
  const second = compare ? editor("", prompt) : field(prompt);
  if (example) second.value = samples[type][1];
  const budget = select("Character budget", THREAD_BUDGETS);
  const result = el("section", "review-result");
  const go = button(
    compare ? "Compare versions" : thread ? "Find excerpts" : "Check names",
    () => {
      control("documents.review_run", { count: first.value.length && first.value.split("\n").length });
      ctx.run(analyze);
    },
    true,
  );
  function reset() {
    result.replaceChildren();
    go.disabled = !second.value.trim() || !first.value.trim();
  }
  first.oninput = second.oninput = reset;
  budget.onchange = (e) => {
    if (e?.isTrusted) control("documents.review_budget", { count: Number(budget.value) });
    reset();
  };
  editSession(first, "documents.review_source_edit");
  editSession(second, "documents.review_second_edit");
  reset();
  const nodes = [el("strong", "", compare ? "Original" : "Source text"), first];
  if (compare) {
    const pick = el("input");
    pick.type = "file";
    pick.accept = ctx.tool.accept;
    pick.hidden = true;
    pick.onchange = () => {
      const file = pick.files[0];
      pick.value = "";
      if (file)
        ctx.run(async (job) => {
          const text = await read(job, file);
          job.signal.throwIfAborted();
          second.value = text;
          reset();
        });
    };
    const choose = button("Choose a revision", () => pick.click());
    choose.dataset.tdControl = "documents.review_pick_revision";
    nodes.push(pick, choose);
  }
  nodes.push(el("strong", "", prompt), second);
  if (thread) nodes.push(budget);
  ctx.show(...nodes, line(go), result);
  async function analyze(job) {
    const a = passages(first.value),
      b = compare ? passages(second.value) : [];
    const inputs = [...a, ...b].map((r) => r.value);
    if (thread) inputs.unshift(second.value);
    if (!compare && second.value.length > 500)
      throw failure("Keep your question or client name under 500 characters.", "too_large");
    const vectors = await infer(job, type, inputs);
    job.signal.throwIfAborted();
    const out = editor("", "Reviewed excerpts");
    out.readOnly = true;
    const { bar, resetFeedback } = actions(ctx, out, type);
    const details = el("div", "review-list");
    const note = el("p", "note");
    if (thread) {
      const limit = Number(budget.value),
        selected = rankedLines(a, vectors, limit);
      job.measure?.("thread_excerpts", a.length, selected.size ? 0 : 1);
      const checks = a.map(({ value, n }, i) => {
        const label = el("label", "review-option");
        const box = el("input");
        box.type = "checkbox";
        box.checked = selected.has(i);
        box.onchange = (e) => {
          if (e?.isTrusted) control("documents.review_line_toggle", { on: box.checked, index: i + 1, count: a.length });
          refresh();
        };
        label.append(box, el("span", "", "L" + n + " · " + value));
        details.append(label);
        return box;
      });
      function refresh() {
        out.value = a
          .filter((_, i) => checks[i].checked)
          .map((r) => r.value)
          .join("\n");
        const over = out.value.length > limit;
        note.textContent =
          out.value.length +
          " / " +
          limit +
          " characters · " +
          (over ? "Deselect some lines." : "Check senders and later corrections.");
        for (const btn of bar.children) btn.disabled = over || !out.value;
        resetFeedback();
      }
      refresh();
    } else {
      const changes = compare ? compareRows(a, b, vectors) : reviewNames(a, vectors, second.value);
      job.measure?.(
        compare ? "compare_changes" : "client_name_flags",
        compare ? a.length + b.length : a.length,
        compare ? changes.filter((c) => c[0] === "Review pair").length : changes.length,
      );
      note.textContent = compare
        ? changes.length
          ? changes.length + " changes to review. Check suggested pairs against the originals."
          : "No changes in the trimmed text lines. Formatting is not compared."
        : "Intended client · " +
          second.value +
          "\nCheck the actual recipient and original document. Names can be missed.";
      for (const [kind, before, after] of changes) {
        const card = el("div", "revision");
        card.append(el("strong", "", kind));
        if (before) card.append(el("div", "", (compare ? "− " : "") + before));
        if (after) card.append(el("div", "", (compare ? "+ " : "") + after));
        details.append(card);
      }
      if (!compare && !changes.length)
        details.append(el("p", "note", "No recipient lines or other companies detected. Review manually."));
      out.value = [note.textContent, ...changes.map((c) => c.filter(Boolean).join("\n"))].join("\n\n");
    }
    if (!thread) {
      out.setAttribute("aria-label", "Report text");
      out.hidden = true;
    }
    result.replaceChildren(note, details, out, bar);
    note.tabIndex = -1;
    note.focus();
  }
}
