import { editor, el } from "./controls.js";
import { checkQuote } from "./quote.js";
import { control } from "../ui/metrics.js";
import { editShape } from "../telemetry/vocab.js";

// One `control` event per editing session of a field inside root: it fires on
// the committed change, with lengths only, never the text.
export function editSession(root, id, data) {
  const before = new WeakMap();
  // Test stubs and detached nodes may not take listeners; edits then go unreported.
  if (typeof root?.addEventListener !== "function") return root;
  try {
    root.addEventListener("focusin", (e) => {
      try { if (typeof e.target.value === "string") before.set(e.target, e.target.value); } catch {}
    });
    root.addEventListener("change", (e) => {
      try {
        const field = e.target;
        if (!e.isTrusted || typeof field.value !== "string" || field.type === "checkbox" || field.type === "file") return;
        control(id, { ...data, ...editShape(before.get(field) ?? "", field.value) });
        before.set(field, field.value);
      } catch {}
    });
  } catch {}
  return root;
}

// Report a <details> opening or closing under a fixed label.
export function trackToggle(details, id) {
  try { details.addEventListener("toggle", () => control(id, { on: !!details.open })); } catch {}
  return details;
}

let graphemes;

function preview(text, limit, keepEnd = false) {
  if (text.length <= limit) return text;
  if (!Intl.Segmenter) {
    const edge = keepEnd ? text.length - limit : limit;
    const split = /[\uDC00-\uDFFF]/.test(text[edge]);
    return keepEnd ? "…" + text.slice(edge + split) : text.slice(0, edge - split) + "…";
  }
  graphemes ??= new Intl.Segmenter();
  const segments = graphemes.segment(text);
  if (keepEnd) {
    const { index, segment } = segments.containing(text.length - limit - 1);
    return "…" + text.slice(index + segment.length);
  }
  return text.slice(0, segments.containing(limit).index) + "…";
}

export function quoteReview(getText) {
  const details = el("details", "quote-review");
  const quote = editor("", "Quote to check");
  quote.rows = 2;
  const result = el("output", "quote-result");
  result.setAttribute("aria-live", "polite");
  const context = el("p", "quote-context");
  context.hidden = true;
  const note = el("small", "", "Checks the displayed text only.");
  details.append(el("summary", "", "Check a quote"), note, quote, result, context);

  function refresh() {
    const value = quote.value.trim() ? quote.value : "";
    const text = value ? getText() : "";
    const match = value && checkQuote(text, value);
    const label = !value ? "" : !match ? "No match" : match.exact ? "Exact match" : "Formatting differs";
    if (result.textContent !== label) result.textContent = label;
    context.textContent = "";
    context.hidden = !match;
    if (!match) return;

    const { start, end } = match;
    const excerpt = text.slice(start, end);
    const mark = el("mark");
    mark.textContent = excerpt.length > 160 ? preview(excerpt, 157) : excerpt;
    context.append(
      preview(text.slice(0, start), 48, true),
      mark,
      preview(text.slice(end), 48),
    );
  }
  quote.oninput = details.refresh = refresh;
  editSession(quote, "documents.quote_check_edit");
  trackToggle(details, "documents.quote_check_toggle");
  return details;
}
