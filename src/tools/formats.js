// Treat automatic masks as suggestions. The final document is rasterized.
// OCR and line wraps can split an address beside a dot, plus, underscore or
// hyphen ("jordan. lee@", "riley.\nm.ortiz@"), so the part before @ may cross
// one space or line break next to one of those, into a piece with a letter or
// digit. A capitalized word ending a sentence before a lowercase address
// ("London. alex@", "Thanks. sam@") stays out (see addressStart). A phone may
// wrap after "555-".
const email = /(?:[.+-]*\w[\w.+-]*(?:(?<=[.+_-])\s|\s(?=[.+_-])))*[\w.+-]+\s?@\s?[\w.-]+\.[a-z]{2,}/;
const otherPrivateText =
  /(?:\+?\d[ \t.-]?|\+)?\(?\d{3}\)?(?:[.-]\s?|[ \t])?\d{3}[ \t.-]?\s*\d{4}\b|\b\d(?:[ -]?\d){12,18}\b|\b\d{3}-\d\d-\d{4}\b|\b(?:name|address|patient|customer|account|(?:ship|bill)[ \t]+to)\s*[:#]\s*[^\n]+/gi;
const privateText = new RegExp(email.source + "|" + otherPrivateText.source, "gi");

// Without @, skip retrying the email pattern at every suffix of long OCR tokens.
export const maskPattern = (text) => (text.includes("@") ? privateText : otherPrivateText);

// Where an address matched from `start` really begins: after the last
// sentence break in its name part, a dot and a space or line break between a
// capitalized word and a lowercase piece ("London. alex@"). "jordan. lee@" and
// "Jordan. Lee@" stay whole. Other matches are returned unchanged.
export function addressStart(text, start, end) {
  const at = text.indexOf("@", start);
  if (at < 0 || at >= end || !/^[\w.+\s-]*$/.test(text.slice(start, at))) return start;
  // A labeled field can start with a capital even when OCR splits a name.
  // Inspect a bounded prefix so repeated addresses never rescan the document.
  if (/\be-?mail\s{0,4}:\s{0,4}$/i.test(text.slice(Math.max(0, start - 16), start))) return start;
  let cut = start;
  for (let b = text.indexOf(".", start); b >= 0 && b < at - 2; b = text.indexOf(".", b + 1)) {
    if (!/\s/.test(text[b + 1]) || !/[a-z0-9]/.test(text[b + 2])) continue;
    let piece = b;
    while (piece > start && !/\s/.test(text[piece - 1])) piece--;
    if (/[A-Z]/.test(text[piece])) cut = b + 2;
  }
  return cut;
}

// The matches of maskPattern(text) as [start, end] pairs, with the email first
// at equal starts as in privateText, each trimmed by addressStart. Emails are
// found from each "@" instead of trying every position, which rescans long OCR
// tokens.
export function privateSpans(text) {
  const spans = [], local = /[\w.+-]/, joiner = /[.+_-]/, domain = /\s?[\w.-]+\.[a-z]{2,}/iy;
  // The leftmost email match starting at or after `from`.
  const findEmail = (from) => {
    for (let at = from - 1; (at = text.indexOf("@", at + 1)) >= 0; ) {
      let end = /\s/.test(text[at - 1]) ? at - 1 : at, start = end;
      while (start > from && local.test(text[start - 1])) start--;
      // Cross one space or line break that has a joiner on either side.
      while (start < end && start - 2 >= from && /\s/.test(text[start - 1]) && local.test(text[start - 2]) &&
        (joiner.test(text[start - 2]) || joiner.test(text[start]))) {
        let piece = start - 1;
        while (piece > from && local.test(text[piece - 1])) piece--;
        if (!/\w/.test(text.slice(piece, start - 1))) break;
        start = piece;
      }
      domain.lastIndex = at + 1;
      if (start < end && domain.test(text)) return [start, domain.lastIndex];
    }
  };
  const findOther = (from) => {
    otherPrivateText.lastIndex = from;
    const match = otherPrivateText.exec(text);
    return match && [match.index, otherPrivateText.lastIndex];
  };
  let email = findEmail(0), other = findOther(0), span;
  while ((span = !email || other?.[0] < email[0] ? other : email)) {
    spans.push([addressStart(text, span[0], span[1]), span[1]]);
    if (email?.[0] < span[1]) email = findEmail(span[1]);
    if (other?.[0] < span[1]) other = findOther(span[1]);
  }
  return spans;
}
export function mask(text) {
  let out = "", last = 0;
  for (const [start, end] of privateSpans(text)) {
    out += text.slice(last, start) + "[redacted]";
    last = end;
  }
  return out + text.slice(last);
}
export function csv(rows) {
  return rows
    .map((row) =>
      row
        .map((cell) => {
          // Guard formula-like cells, but keep negative numbers such as -12.00 as numbers.
          const value = String(cell ?? "");
          const safe = /^\s*[=+\-@\t\r]/.test(value) && !/^\s*-[$€£]?\d[\d,]*(?:\.\d+)?\s*$/.test(value) ? "'" + value : value;
          return '"' + safe.replaceAll('"', '""') + '"';
        })
        .join(","),
    )
    .join("\r\n");
}
export function receipt({ name, text }) {
  const lines = text
    .split(/\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  // A settled receipt often ends with an outstanding balance of zero.
  const amounts = lines.filter(s => /[\d,]+\.\d{2}\b/.test(s) && !/\b(sub\s*total|tax|savings)\b/i.test(s));
  const total = amounts.findLast(s => /\btotal\b/i.test(s) && !/\b(?:balance|amount) due\b/i.test(s))
    ?? amounts.findLast(s => /\b(?:paid|total|amount due|balance due)\b/i.test(s) && !/\bbalance due/i.test(s))
    ?? amounts.findLast(s => /\bbalance due\b/i.test(s));
  const date = text.match(/\b\d{1,4}[-/.]\d{1,2}[-/.]\d{1,4}\b/)?.[0] || "";
  return [name, lines[0] || "", date, total?.match(/[\d,]+\.\d{2}\b/g)?.at(-1) || ""];
}
export function tableRows({ lines, text }) {
  if (!lines?.length)
    return text
      .split("\n")
      .filter(Boolean)
      // A comma between a digit and three more digits groups thousands, as in 1,200.00.
      .map((row) => row.trim().split(/\t| {2,}|\s*\|\s*|(?<!\d),\s*|,(?!\d{3}(?!\d))\s*/));
  return lines
    .map((l) => {
      let right = 0;
      const row = [];
      for (const { text, bbox: b } of l.words) {
        if (!row.length || b.x0 - right > Math.max(10, (b.y1 - b.y0) * 1.2)) row.push(text);
        else row[row.length - 1] += " " + text;
        right = b.x1;
      }
      return row;
    })
    .filter((row) => row.length);
}
export function phrases(words) {
  const out = [];
  for (const word of words) {
    const last = out.at(-1);
    if (
      !last ||
      word.start - last.end > 0.65 ||
      word.end - last.start > 4 ||
      last.text.length + word.text.length >= 40 ||
      /[.!?]$/.test(last.text)
    )
      out.push({ ...word });
    else {
      last.text += " " + word.text;
      last.end = word.end;
    }
  }
  return out;
}
export function timestamp(seconds, sep = ".") {
  const ms = Math.round(seconds * 1000);
  const pair = (n) => String(Math.floor(n)).padStart(2, "0");
  return (
    pair(ms / 3600000) +
    ":" +
    pair((ms / 60000) % 60) +
    ":" +
    pair((ms / 1000) % 60) +
    sep +
    String(ms % 1000).padStart(3, "0")
  );
}
export function subtitles(rows, vtt = false) {
  const sep = vtt ? "." : ",";
  return (
    (vtt ? "WEBVTT\n\n" : "") +
    rows
      .filter((r) => r.text.trim())
      .map(
        (r, i) =>
          i +
          1 +
          "\n" +
          timestamp(r.start, sep) +
          " --> " +
          timestamp(r.end, sep) +
          "\n" +
          r.text.trim() +
          "\n",
      )
      .join("\n")
  );
}

// Match across OCR line wraps, then cover every line touched by a match.
export function maskedLines(lines) {
  let text = "";
  const spans = lines.map((line) => {
    const start = text.length;
    text += line.text.trim();
    const end = text.length;
    text += "\n";
    return { start, end, line };
  });
  const found = new Set();
  let offset = 0;
  for (const [start, end] of privateSpans(text)) {
    while (offset < spans.length && spans[offset].end <= start) offset++;
    for (let i = offset; i < spans.length && spans[i].start < end; i++) found.add(spans[i].line);
  }
  return [...found];
}
