// Treat automatic masks as suggestions. The final document is rasterized.
const email = /[\w.+-]+\s?@\s?[\w.-]+\.[a-z]{2,}/;
const otherPrivateText =
  /\+?\d?[ \t.-]?\(?\d{3}\)?[ \t.-]?\d{3}[ \t.-]?\s*\d{4}\b|\b\d(?:[ -]?\d){12,18}\b|\b\d{3}-\d\d-\d{4}\b|\b(?:name|address|patient|customer|account)\s*[:#]\s*[^\n]+/gi;
const privateText = new RegExp(email.source + "|" + otherPrivateText.source, "gi");

// Without @, skip retrying the email pattern at every suffix of long OCR tokens.
export const maskPattern = (text) => (text.includes("@") ? privateText : otherPrivateText);
export const mask = (text) => text.replace(maskPattern(text), "[redacted]");
export function csv(rows) {
  return rows
    .map((row) =>
      row
        .map((value) => {
          const safe = /^\s*[=+\-@\t\r]/.test(value) ? "'" + value : value;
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
      .map((row) => row.trim().split(/\t| {2,}|\s*\|\s*|,\s*/));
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
  for (const match of text.matchAll(maskPattern(text))) {
    while (offset < spans.length && spans[offset].end <= match.index) offset++;
    for (let i = offset; i < spans.length && spans[i].start < match.index + match[0].length; i++)
      found.add(spans[i].line);
  }
  return [...found];
}
