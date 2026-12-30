export const endsPhrase = text => /[.!?…]["'”’)\]]*$/.test(text);

export function phrases(words) {
  const out = [];
  for (const word of words) {
    const last = out.at(-1);
    const split = !last ||
      word.start - last.end > 0.65 ||
      word.end - last.start > 4 ||
      last.text.length + word.text.length >= 40 ||
      endsPhrase(last.text);
    if (last && word.start < last.end) {
      const start = subtitleMilliseconds(last.start);
      const at = subtitleMilliseconds(word.start);
      const end = subtitleMilliseconds(word.end);
      if (split && start < at && at < end) {
        last.end = word.start;
      } else if (split || start === end) {
        // A split needs a tick on each side. Keep the combined span
        // when the clock cannot show both, with at least one tick.
        last.text += " " + word.text;
        last.end = Math.max(last.end, word.end);
        if (subtitleMilliseconds(last.end) === start) last.end = (start + 1) / 1000;
        continue;
      }
    }
    if (split) out.push({ ...word });
    else {
      last.text += " " + word.text;
      last.end = word.end;
    }
  }
  return out;
}

export function subtitleMilliseconds(seconds) {
  // Compare in seconds because scaling can move a value onto or off a half millisecond.
  const whole = Math.floor(seconds * 1000);
  return seconds >= (whole + 0.5) / 1000 ? whole + 1 : whole;
}

export const cueSeconds = seconds => subtitleMilliseconds(seconds) / 1000;

export function timestamp(seconds, sep = ".") {
  const ms = subtitleMilliseconds(seconds);
  if (!Number.isSafeInteger(ms) || ms < 0) throw new RangeError("Invalid subtitle time.");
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

export const TRANSCRIPT_ENCODING_ADVICE = "Save this file as UTF-8 or as UTF-16 with a byte order mark.";

// Decoding with File.text() or readFile(..., "utf8") silently replaces damaged
// characters, which can then be permanently painted into a video.
export function decodeTranscript(bytes) {
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const encoding = data[0] === 0xff && data[1] === 0xfe ? "utf-16le"
    : data[0] === 0xfe && data[1] === 0xff ? "utf-16be" : "utf-8";
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(data);
    if (!text.includes("\0")) return text;
  } catch {
    // Keep the advice independent of the decoder's error and the file contents.
  }
  throw new Error(TRANSCRIPT_ENCODING_ADVICE);
}

const srtTiming = /^\d+:\d{2}:\d{2}[.,]\d{1,3}\s+-->\s+\d+:\d{2}:\d{2}[.,]\d{1,3}(?:\s|$)/;
const vttHeader = /^WEBVTT(?:[ \t]|$)/;

export function isWebVtt(source) {
  // Even the first SRT cue can have the identifier WEBVTT.
  const [first, second] = String(source ?? "").trimStart().split(/\r\n?|\n/, 2);
  return vttHeader.test(first) && !srtTiming.test(second);
}

// Share cue boundaries and plain text, leaving clock validation to each reader.
export function* subtitleBlocks(source) {
  const normalized = String(source ?? "").replace(/^\uFEFF/, "").trim().replace(/\r\n?/g, "\n");
  let webVtt = false;
  for (const block of normalized.split(/\n(?:[^\S\n]*\n)+/)) {
    if (!block.trim()) continue;
    // Extra blank lines can leave a leading newline on the next cue.
    const lines = block.replace(/^\n+/, "").split("\n");
    const first = lines[0].trim();
    // NOTE can introduce a comment after a space or tab. NOTE-1 is a cue ID.
    const header = vttHeader.test(first);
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

const vttEscapes = { amp: "&", lt: "<", gt: ">", nbsp: " ", lrm: "\u200e", rlm: "\u200f" };

export function subtitleText(lines, vtt = false) {
  // Only remove subtitle markup. A literal comparison can span multiple words.
  const text = lines.join(" ")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/?(?:b|i|u|s|c|ruby|rt)(?:\.[^\s<>]+)?\s*>/gi, "")
    .replace(/<\/?(?:v|lang|font)(?:\.[^\s<>]+)?(?:\s[^<>]*)?>/gi, "")
    .replace(/<(?:\d+:)?\d{2}:\d{2}\.\d{3}>/g, "");
  // Decode once, after removing tags, so escaped markup stays readable.
  const plain = vtt ? text.replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name) => vttEscapes[name]) : text;
  return plain.replace(/\s+/g, " ").trim();
}

export function escapeVttPayload(text) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function subtitles(rows, vtt = false) {
  const sep = vtt ? "." : ",";
  return (
    (vtt ? "WEBVTT\n\n" : "") +
    rows
      // A blank payload line ends the cue in both formats.
      .map(r => ({ ...r, text: r.text.trim().replace(/\r\n?/g, "\n").replace(/\n(?:[^\S\n]*\n)+/g, "\n") }))
      .filter(r => r.text)
      .map(
        (r, i) =>
          i +
          1 +
          "\n" +
          timestamp(r.start, sep) +
          " --> " +
          timestamp(r.end, sep) +
          "\n" +
          (vtt ? escapeVttPayload(r.text) : r.text) +
          "\n",
      )
      .join("\n")
  );
}
