import { editor, el } from "./controls.js";
import { checkQuote } from "./quote.js";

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
  return details;
}
