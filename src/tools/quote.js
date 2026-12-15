const HAS_NON_WS = /\S/;
const WS_FIX_RE = / \s+|[^\S ]\s*/g;
const HAS_SMART_RE = /[‘’“”]/;
const COMBINED_NORM_RE = / \s+|[^\S ]\s*|[‘’“”]/g;
const MULTI_WS_RE = /\s{2,}/g;

function replaceNorm(m) {
  const c = m.charCodeAt(0);
  if (c === 0x2018 || c === 0x2019) return "'";
  if (c === 0x201c || c === 0x201d) return '"';
  return " ";
}

function normalize(text) {
  return HAS_SMART_RE.test(text) ? text.replace(COMBINED_NORM_RE, replaceNorm) : text.replace(WS_FIX_RE, " ");
}

// Single-entry cache for the active document/transcript so keystroke-by-keystroke
// quote checks avoid re-normalizing and rescanning the entire source.
let cachedSource = null;
let cachedNorm = "";
let cachedRunNormPos = null;
let cachedRunCumSkip = null;
let cachedScanIndex = 0;
let cachedScanCumSkip = 0;
let cachedScanDone = true;

function getNormalizedSource(source) {
  if (source !== cachedSource) {
    cachedSource = source;
    cachedNorm = normalize(source);
    cachedRunNormPos = null;
    cachedRunCumSkip = null;
    cachedScanIndex = 0;
    cachedScanCumSkip = 0;
    // Only collapsed whitespace (\s{2,}) reduces UTF-16 length.
    cachedScanDone = cachedNorm.length === source.length;
  }
  return cachedNorm;
}

function skipBefore(source, targetNormPos) {
  if (cachedScanDone && !cachedRunNormPos) return 0;
  let positions = cachedRunNormPos;
  let skips = cachedRunCumSkip;
  if (!positions) {
    positions = cachedRunNormPos = [];
    skips = cachedRunCumSkip = [];
  }
  if (!cachedScanDone && (positions.length === 0 || positions[positions.length - 1] < targetNormPos)) {
    MULTI_WS_RE.lastIndex = cachedScanIndex;
    let m;
    while ((m = MULTI_WS_RE.exec(source)) !== null) {
      const normIdx = m.index - cachedScanCumSkip;
      cachedScanCumSkip += m[0].length - 1;
      cachedScanIndex = MULTI_WS_RE.lastIndex;
      positions.push(normIdx);
      skips.push(cachedScanCumSkip);
      if (normIdx >= targetNormPos) break;
    }
    if (m === null) cachedScanDone = true;
  }
  let lo = 0;
  let hi = positions.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (positions[mid] < targetNormPos) lo = mid + 1;
    else hi = mid;
  }
  return lo > 0 ? skips[lo - 1] : 0;
}

// Return UTF-16 offsets suitable for source.slice(start, end).
export function checkQuote(source, quote) {
  if (typeof source !== "string" || typeof quote !== "string" || !HAS_NON_WS.test(quote)) return null;

  const exact = source.indexOf(quote);
  if (exact !== -1) return { start: exact, end: exact + quote.length, exact: true };

  const needle = normalize(quote);
  const normSource = getNormalizedSource(source);
  const normStart = normSource.indexOf(needle);
  if (normStart === -1) return null;

  const normEnd = normStart + needle.length;
  if (cachedScanDone && !cachedRunNormPos) {
    return { start: normStart, end: normEnd, exact: false };
  }

  // Only collapsed whitespace changes offsets. Restore skipped units as we
  // cross each run, keeping both boundaries in the same coordinates.
  const endSkip = skipBefore(source, normEnd);
  const startSkip = skipBefore(source, normStart);
  return { start: normStart + startSkip, end: normEnd + endSkip, exact: false };
}
