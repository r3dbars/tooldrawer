import { continuesSentence } from "./voice-boundary.js";

const WS_RE = /\s{2,}|[^\S ]/g;
const SENT_END_RE = /[.!?]+["'”’)\]]*(?= |$)/g;
const ASCII_ALNUM_RE = /[A-Za-z0-9]/;
const HAS_SPOKEN_RE = /[\p{L}\p{N}]/u;

export const normalizeText = s => s.replace(WS_RE, " ").trim();

// Bound long unpunctuated text before Kokoro's tokenizer truncates it.
// Prefer word boundaries and keep Unicode code points intact.
export function splitSentences(text) {
  // Do not turn a decimal, a domain or an email address into separate utterances.
  const clean = normalizeText(text);
  if (!clean) return [];
  const out = [];
  const emit = (a, b) => {
    if (b > a && clean.charCodeAt(b - 1) === 32) b--;
    if (b > a) {
      const part = clean.slice(a, b);
      if (ASCII_ALNUM_RE.test(part) || HAS_SPOKEN_RE.test(part)) out.push(part);
    }
  };
  const push = (from, to) => {
    if (from < to && clean.charCodeAt(from) === 32) from++;
    if (to > from && clean.charCodeAt(to - 1) === 32) to--;
    while (to - from > 220) {
      let cut = from + 220, min = from + 90;
      while (cut >= min && clean.charCodeAt(cut) !== 32) cut--;
      if (cut < min) cut = from + ((clean.charCodeAt(from + 219) & 0xfc00) === 0xd800 ? 219 : 220);
      emit(from, cut);
      from = cut + (clean.charCodeAt(cut) === 32 ? 1 : 0);
    }
    emit(from, to);
  };
  SENT_END_RE.lastIndex = 0;
  let start = 0, m;
  while ((m = SENT_END_RE.exec(clean)) !== null) {
    const idx = m.index;
    if (m[0] === "." && idx && idx + 1 < clean.length) {
      const p = clean.charCodeAt(idx - 1);
      if ((p >= 128 || (p >= 65 && p <= 90) || p === 114 || p === 115 || p === 102 || p === 116 || clean.charCodeAt(idx - 2) === 46) &&
          continuesSentence(clean.slice(Math.max(0, idx - 24), idx + 3), Math.min(idx, 24))) continue;
    }
    const end = idx + m[0].length;
    push(start, end);
    start = end;
  }
  push(start, clean.length);
  return out;
}

// In the workerless player the first complete utterance gates playback.
// Split once at a balanced pause, leaving short openers and quoted speech intact.
export function splitOpeningClause(parts) {
  const first = parts[0];
  if (!first || first.length < 90 || /["“”()[\]]/.test(first)) return parts;
  for (const m of first.matchAll(/[,;:—] /g)) {
    const cut = m.index + 1;
    if (cut < first.length * .45 || cut > first.length * .6) continue;
    const left = first.slice(0, cut), right = first.slice(cut + 1);
    if ([left,right].every(s => (s.match(/[a-z]+/gi) || []).length >= 4))
      return [left, right, ...parts.slice(1)];
  }
  return parts;
}
