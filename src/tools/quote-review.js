import { editor, el } from "./controls.js";
import { checkQuote } from "./quote.js";

const HAS_NON_WS = /\S/;
let graphemes;

// A printable ASCII unit after another ASCII unit always starts a grapheme, and
// nothing before it changes later boundaries. A non-ASCII predecessor may be a
// Prepend character that joins the next unit, so it is not a safe cut.
function safeCut(text, i) {
  const ch = text.charCodeAt(i);
  return ch >= 0x20 && ch <= 0x7e && text.charCodeAt(i - 1) < 0x80;
}

function previewSlice(text, from, to, limit, keepEnd = false) {
  const len = to - from;
  if (len <= limit) return text.slice(from, to);
  if (!Intl.Segmenter) {
    const edge = from + (keepEnd ? len - limit : limit);
    const code = text.charCodeAt(edge);
    const split = code >= 0xdc00 && code <= 0xdfff ? 1 : 0;
    return keepEnd ? "…" + text.slice(edge + split, to) : text.slice(from, edge - split) + "…";
  }
  if (keepEnd) {
    const pos = to - limit - 1;
    const c0 = text.charCodeAt(pos);
    const c1 = text.charCodeAt(pos + 1);
    if (c0 >= 0x20 && c0 <= 0x7e && c1 >= 0x20 && c1 <= 0x7e) {
      return "…" + text.slice(to - limit, to);
    }
    let winStart = pos;
    while (winStart > from) {
      if (safeCut(text, winStart)) break;
      winStart--;
    }
    let winEnd = pos + 1;
    while (winEnd < to) {
      if (safeCut(text, winEnd)) break;
      winEnd++;
    }
    graphemes ??= new Intl.Segmenter();
    const { index, segment } = graphemes.segment(text.slice(winStart, winEnd)).containing(pos - winStart);
    return "…" + text.slice(winStart + index + segment.length, to);
  }
  const edge = from + limit;
  if (safeCut(text, edge)) {
    return text.slice(from, edge) + "…";
  }
  let winStart = edge;
  while (winStart > from) {
    if (safeCut(text, winStart)) break;
    winStart--;
  }
  let winEnd = edge + 1;
  while (winEnd < to) {
    if (safeCut(text, winEnd)) break;
    winEnd++;
  }
  graphemes ??= new Intl.Segmenter();
  const { index } = graphemes.segment(text.slice(winStart, winEnd)).containing(edge - winStart);
  return text.slice(from, winStart + index) + "…";
}

export function quoteReview(getText) {
  const details = el("details", "quote-review");
  const quote = editor("", "Quote to check");
  quote.rows = 2;
  const result = el("output", "quote-result");
  result.setAttribute("aria-live", "polite");
  const context = el("p", "quote-context");
  context.hidden = true;
  const mark = el("mark");
  const note = el("small", "", "Checks the displayed text only.");
  details.append(el("summary", "", "Check a quote"), note, quote, result, context);

  function refresh() {
    const raw = quote.value;
    const value = raw && HAS_NON_WS.test(raw) ? raw : "";
    const text = value ? getText() : "";
    const match = value && checkQuote(text, value);
    const label = !value ? "" : !match ? "No match" : match.exact ? "Exact match" : "Formatting differs";
    if (result.textContent !== label) result.textContent = label;
    if (!match) {
      if (!context.hidden || context.childNodes.length) context.replaceChildren();
      context.hidden = true;
      return;
    }

    const { start, end } = match;
    mark.textContent = end - start > 160 ? previewSlice(text, start, end, 157) : text.slice(start, end);
    context.replaceChildren(
      previewSlice(text, 0, start, 48, true),
      mark,
      previewSlice(text, end, text.length, 48),
    );
    context.hidden = false;
  }
  quote.oninput = details.refresh = refresh;
  return details;
}
