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
