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
  // Compare in seconds because scaling can move a value onto or off a half millisecond.
  const whole = Math.floor(seconds * 1000);
  const ms = seconds >= (whole + 0.5) / 1000 ? whole + 1 : whole;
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

// Share cue boundaries and plain text, leaving clock validation to each reader.
export function* subtitleBlocks(source) {
  const normalized = String(source ?? "").replace(/^\uFEFF/, "").trim().replace(/\r\n?/g, "\n");
  const srtTiming = /^\d+:\d{2}:\d{2}[.,]\d{1,3}\s+-->\s+\d+:\d{2}:\d{2}[.,]\d{1,3}(?:\s|$)/;
  let webVtt = false;
  for (const block of normalized.split(/\n(?:[^\S\n]*\n)+/)) {
    if (!block.trim()) continue;
    // Extra blank lines can leave a leading newline on the next cue.
    const lines = block.replace(/^\n+/, "").split("\n");
    const first = lines[0].trim();
    // NOTE can introduce a comment after a space or tab. NOTE-1 is a cue ID.
    const header = /^WEBVTT(?:[ \t]|$)/.test(first);
    if (header || /^NOTE(?:[ \t]|$)/.test(first) || /^(?:STYLE|REGION)$/.test(first)) {
      // Headerless SRT can use even a reserved word as the ID before a clock.
      if (webVtt) continue;
      if (!srtTiming.test(lines[1])) {
        webVtt = header;
        continue;
      }
    }
    yield lines;
  }
}

export function subtitleText(lines) {
  // Only remove subtitle markup. A literal comparison can span multiple words.
  return lines.join(" ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:b|i|u|s|c|ruby|rt)(?:\.[^\s<>]+)?\s*>/gi, "")
    .replace(/<\/?(?:v|lang|font)(?:\.[^\s<>]+)?(?:\s[^<>]*)?>/gi, "")
    .replace(/<(?:\d+:)?\d{2}:\d{2}\.\d{3}>/g, "")
    .replace(/\s+/g, " ")
    .trim();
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
