const MARKDOWN_HINT = /text\/markdown/i;
const Q_PARAM = /^q\s*=/;
const Q_VALUE = /^(?:0|0?\.\d{1,3}|1(?:\.0{0,3})?)$/;

function isAsciiSpace(code) {
  return code === 32 || (code >= 9 && code <= 13);
}

function parseQ(lower, semiIdx, endIdx) {
  let pos = semiIdx + 1;
  while (pos < endIdx) {
    let nextSemi = lower.indexOf(";", pos);
    if (nextSemi === -1 || nextSemi > endIdx) nextSemi = endIdx;
    let s = pos;
    while (s < nextSemi && isAsciiSpace(lower.charCodeAt(s))) s++;
    if (s < nextSemi) {
      const ch = lower.charCodeAt(s);
      if (ch === 113 /* 'q' */) {
        let eq = s + 1;
        while (eq < nextSemi && isAsciiSpace(lower.charCodeAt(eq))) eq++;
        if (eq < nextSemi && lower.charCodeAt(eq) === 61 /* '=' */) {
          let vEnd = lower.indexOf("=", eq + 1);
          if (vEnd === -1 || vEnd > nextSemi) vEnd = nextSemi;
          const value = lower.slice(eq + 1, vEnd).trim();
          return Q_VALUE.test(value) ? Number(value) : 0;
        }
        if (eq < nextSemi && lower.charCodeAt(eq) > 127) {
          const param = lower.slice(s, nextSemi).trim();
          if (Q_PARAM.test(param)) {
            const value = param.slice(param.indexOf("=") + 1).split("=")[0].trim();
            return Q_VALUE.test(value) ? Number(value) : 0;
          }
        }
      } else if (ch > 127) {
        const param = lower.slice(s, nextSemi).trim();
        if (Q_PARAM.test(param)) {
          const value = param.slice(param.indexOf("=") + 1).split("=")[0].trim();
          return Q_VALUE.test(value) ? Number(value) : 0;
        }
      }
    }
    pos = nextSemi + 1;
  }
  return 1;
}

// Markdown requires an explicit preference. HTML wins ties.
export function prefersMarkdown(accept) {
  if (!accept) return false;
  if (accept === "text/markdown") return true;
  if (accept.indexOf("k") === -1 && accept.indexOf("K") === -1) return false;
  if (!MARKDOWN_HINT.test(accept)) return false;

  const lower = accept.toLowerCase();
  const len = lower.length;
  let md = -1;
  let html = -1;
  let textAny = -1;
  let any = -1;

  let start = 0;
  while (start <= len) {
    let comma = lower.indexOf(",", start);
    if (comma === -1) comma = len;
    let semi = lower.indexOf(";", start);
    const typeEnd = semi !== -1 && semi < comma ? semi : comma;

    let ts = start;
    let te = typeEnd;
    while (ts < te && isAsciiSpace(lower.charCodeAt(ts))) ts++;
    while (te > ts && isAsciiSpace(lower.charCodeAt(te - 1))) te--;

    const typeLen = te - ts;
    let kind = 0;
    if (typeLen === 13 && lower.startsWith("text/markdown", ts)) {
      kind = 1;
    } else if (typeLen === 9 && lower.startsWith("text/html", ts)) {
      kind = 2;
    } else if (typeLen === 6 && lower.startsWith("text/*", ts)) {
      kind = 3;
    } else if (typeLen === 3 && lower.startsWith("*/*", ts)) {
      kind = 4;
    } else if (typeLen > 3 && (lower.charCodeAt(ts) > 127 || lower.charCodeAt(te - 1) > 127)) {
      const type = lower.slice(ts, te).trim();
      if (type === "text/markdown") kind = 1;
      else if (type === "text/html") kind = 2;
      else if (type === "text/*") kind = 3;
      else if (type === "*/*") kind = 4;
    }

    if (kind !== 0) {
      const q = typeEnd < comma ? parseQ(lower, typeEnd, comma) : 1;
      if (kind === 1) {
        if (q > md) md = q;
      } else if (kind === 2) {
        if (q > html) html = q;
      } else if (kind === 3) {
        if (q > textAny) textAny = q;
      } else if (q > any) {
        any = q;
      }
    }

    if (comma === len) break;
    start = comma + 1;
  }

  // A more specific range overrides a wildcard even when its weight is zero.
  const bestHtml = html >= 0 ? html : textAny >= 0 ? textAny : any >= 0 ? any : 0;
  return (md >= 0 ? md : 0) > bestHtml;
}

export const acceptsBrotli = (acceptEncoding) => (acceptEncoding || "").toLowerCase().split(",").some(entry => {
  const semi = entry.indexOf(";");
  return (semi < 0 ? entry : entry.slice(0, semi)).trim() === "br" && (semi < 0 || parseQ(entry, semi, entry.length) > 0);
});
