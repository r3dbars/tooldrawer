const SUBTITLE_RE = /\d\d:\d\d[.,]\d+[^\S\r\n]+-->/;
const LINE_SEP_RE = /[\u2028\u2029]/;
const STAMP_RE = /^\[?(?:(\d{1,3}):)?(\d{1,3}):([0-5]\d)(?:[.,](\d{1,3}))?\]?(?:\s+|$)(.*)$/;

function isAsciiSpace(c) {
  return c === 32 || c === 9 || c === 11 || c === 12;
}

function isWordChar(c) {
  return (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;
}

let stampWords = "";

// Parse a leading timestamp without regex/object allocations in the common ASCII case.
// Returns ms (>= 0) and writes remaining words to stampWords, or returns -1 if not a timestamp.
function parseStamp(source, s, e) {
  let p = s;
  const c0 = source.charCodeAt(p);
  if (c0 === 91) {
    p++;
    if (p >= e) return -1;
  } else if (c0 < 48 || c0 > 57) {
    return -1;
  }

  let n1 = 0, d1 = 0;
  while (p < e && d1 < 3) {
    const c = source.charCodeAt(p);
    if (c < 48 || c > 57) break;
    n1 = n1 * 10 + (c - 48);
    d1++;
    p++;
  }
  if (d1 === 0 || p >= e || source.charCodeAt(p) !== 58) return -1;
  p++; // skip ':'

  let n2 = 0, d2 = 0, n2First = 0;
  while (p < e && d2 < 3) {
    const c = source.charCodeAt(p);
    if (c < 48 || c > 57) break;
    if (d2 === 0) n2First = c;
    n2 = n2 * 10 + (c - 48);
    d2++;
    p++;
  }
  if (d2 === 0) return -1;

  let hours = 0, minutes = 0, seconds = 0;
  if (p < e && source.charCodeAt(p) === 58) {
    p++; // skip second ':'
    if (p + 2 > e) return -1;
    const s0 = source.charCodeAt(p);
    const s1 = source.charCodeAt(p + 1);
    if (s0 < 48 || s0 > 53 || s1 < 48 || s1 > 57) return -1;
    hours = n1;
    minutes = n2;
    seconds = (s0 - 48) * 10 + (s1 - 48);
    p += 2;
  } else {
    if (d2 !== 2 || n2First > 53) return -1;
    minutes = n1;
    seconds = n2;
  }

  let frac = 0;
  if (p < e) {
    const sep = source.charCodeAt(p);
    if (sep === 46 || sep === 44) {
      p++;
      let fd = 0;
      while (p < e && fd < 3) {
        const c = source.charCodeAt(p);
        if (c < 48 || c > 57) break;
        frac = frac * 10 + (c - 48);
        fd++;
        p++;
      }
      if (fd === 0) return -1;
      if (fd === 1) frac *= 100;
      else if (fd === 2) frac *= 10;
    }
  }

  if (p < e && source.charCodeAt(p) === 93) p++;

  if (p < e) {
    const ws = source.charCodeAt(p);
    if (ws >= 128) {
      // Unicode whitespace fallback for full spec parity.
      const m = source.slice(s, e).match(STAMP_RE);
      if (!m) return -1;
      const [, h, min, sec, f = "", words] = m;
      stampWords = words && !words.startsWith("-->") ? words : "";
      return ((Number(h || 0) * 60 + Number(min)) * 60 + Number(sec)) * 1000 + Number(f.padEnd(3, "0"));
    }
    if (!isAsciiSpace(ws)) return -1;
    p++;
    while (p < e) {
      const ch = source.charCodeAt(p);
      if (ch >= 128) {
        const m = source.slice(s, e).match(STAMP_RE);
        if (!m) return -1;
        const [, h, min, sec, f = "", words] = m;
        stampWords = words && !words.startsWith("-->") ? words : "";
        return ((Number(h || 0) * 60 + Number(min)) * 60 + Number(sec)) * 1000 + Number(f.padEnd(3, "0"));
      }
      if (!isAsciiSpace(ch)) break;
      p++;
    }
  }

  if (p >= e) {
    stampWords = "";
  } else {
    const words = source.slice(p, e);
    // STAMP_RE ends in `(.*)$`, which cannot cross U+2028 or U+2029. Keep such a line as text.
    if (LINE_SEP_RE.test(words)) return -1;
    stampWords = words.startsWith("-->") ? "" : words;
  }
  return ((hours * 60 + minutes) * 60 + seconds) * 1000 + frac;
}

// YouTube copies timestamps either on a separate line or beside the words.
// Keep untimed text searchable without inventing jump targets.
export function pastedCaptions(source) {
  const len = source.length;
  if (len > 500000) return [];
  const cues = [];
  let text = "";
  let ms = null;
  const subtitles = source.indexOf("-->") !== -1 && SUBTITLE_RE.test(source);
  const hasCR = source.indexOf("\r") !== -1;

  let pos = 0;
  let nextNL = source.indexOf("\n", 0);
  let nextCR = hasCR ? source.indexOf("\r", 0) : -1;

  while (pos < len) {
    let lineEnd, nextPos;
    if (!hasCR) {
      if (nextNL === -1) {
        lineEnd = len;
        nextPos = len;
      } else {
        lineEnd = nextNL;
        nextPos = nextNL + 1;
        nextNL = source.indexOf("\n", nextPos);
      }
    } else {
      if (nextCR !== -1 && (nextNL === -1 || nextCR < nextNL)) {
        lineEnd = nextCR;
        if (nextNL === nextCR + 1) {
          nextPos = nextNL + 1;
          nextNL = source.indexOf("\n", nextPos);
        } else {
          nextPos = nextCR + 1;
        }
        nextCR = source.indexOf("\r", nextPos);
      } else if (nextNL !== -1) {
        lineEnd = nextNL;
        nextPos = nextNL + 1;
        nextNL = source.indexOf("\n", nextPos);
      } else {
        lineEnd = len;
        nextPos = len;
      }
    }

    let s = pos;
    let e = lineEnd;
    pos = nextPos;

    while (s < e && isAsciiSpace(source.charCodeAt(s))) s++;
    if (s === e) continue;
    while (e > s && isAsciiSpace(source.charCodeAt(e - 1))) e--;

    // Handle rare non-ASCII Unicode whitespace at line boundaries via native trim().
    let trimmed = null;
    if (source.charCodeAt(s) >= 128 || source.charCodeAt(e - 1) >= 128) {
      trimmed = source.slice(s, e).trim();
      if (!trimmed) continue;
    }

    if (subtitles) {
      const c0 = trimmed ? trimmed.charCodeAt(0) : source.charCodeAt(s);
      if (c0 === 87) {
        // /^WEBVTT\b/
        const str = trimmed || source;
        const off = trimmed ? 0 : s;
        const end = trimmed ? trimmed.length : e;
        if (end - off >= 6 && str.startsWith("WEBVTT", off) && (end - off === 6 || !isWordChar(str.charCodeAt(off + 6)))) {
          continue;
        }
      } else if (c0 >= 48 && c0 <= 57) {
        // /^\d+$/ && next raw line includes "-->"
        const str = trimmed || source;
        const off = trimmed ? 0 : s;
        const end = trimmed ? trimmed.length : e;
        let allDigits = true;
        for (let k = off + 1; k < end; k++) {
          const ch = str.charCodeAt(k);
          if (ch < 48 || ch > 57) {
            allDigits = false;
            break;
          }
        }
        if (allDigits && nextPos < len) {
          const nextEnd = hasCR
            ? nextCR !== -1 && (nextNL === -1 || nextCR < nextNL)
              ? nextCR
              : nextNL !== -1
                ? nextNL
                : len
            : nextNL !== -1
              ? nextNL
              : len;
          const arrow = source.indexOf("-->", nextPos);
          if (arrow !== -1 && arrow + 3 <= nextEnd) continue;
        }
      }
    }

    const stampMs = trimmed ? parseStamp(trimmed, 0, trimmed.length) : parseStamp(source, s, e);
    if (stampMs !== -1) {
      if (text) {
        cues.push({ ms, text });
        text = "";
      }
      ms = stampMs;
      if (stampWords) text = stampWords;
    } else if (ms !== null) {
      const line = trimmed ?? source.slice(s, e);
      text = text ? text + " " + line : line;
    } else if (!subtitles) {
      cues.push({ ms, text: trimmed ?? source.slice(s, e) });
    }
    if (cues.length >= 15000) return [];
  }

  stampWords = "";
  if (text) cues.push({ ms, text });
  return cues;
}
