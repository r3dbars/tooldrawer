import { continuesSentence } from "./voice-boundary.js";

const WS_RE = /\s{2,}|[^\S ]/g;
const SENT_END_RE = /[.!?]+["'”’)\]]*(?= |$)/g;
const HAS_SPOKEN_RE = /[\p{L}\p{N}]/u;

export const normalizeText = s => s.replace(WS_RE, " ").trim();

// Every voice reads English letters and digits. In any other script the browser
// voices say "Chinese letter" once per character, and the package drops the
// words. Find those words so nothing is spoken wrong and the person is told.
// Accented letters, currency signs, emoji and curly quotes never count.
const NON_ASCII_RE = /[^\x00-\x7f]/;
const UNREADABLE_RE = /(?!\p{Script=Latin}|\p{Lm}|[0-9])[\p{L}\p{Nd}](?:(?!\p{Script=Latin}|[0-9])[\p{L}\p{M}\p{Nd}])*/gu;
const READABLE_RE = /[a-z0-9]/i;
// A lone Greek letter in English text is a symbol with a name: π, 5 µm.
const GREEK = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda micro nu xi omicron pi rho sigma sigma tau upsilon phi chi psi omega".split(" ");

export const ENGLISH_ONLY = "This voice reads English text only.";
export const canRead = text => READABLE_RE.test(readable(text).text.normalize("NFKD"));

// The words a voice can say, and the ones it has to skip.
export function readable(text) {
  if (!NON_ASCII_RE.test(text)) return { text, skipped: [] };
  const words = [], skipped = [];
  for (const word of normalizeText(text).split(" ")) {
    // Compatibility forms first: a full-width letter or a ligature is readable.
    let foreign = false;
    const said = word.normalize("NFKD").replace(UNREADABLE_RE, run => {
      foreign = true;
      const symbol = run.length === 1 && GREEK[run.toLowerCase().charCodeAt(0) - 945];
      if (symbol) return " " + symbol + " ";
      skipped.push(run.normalize("NFC"));
      return "";
    }).replace(/ +(?=[.!?,;:]|$)/g, "").normalize("NFC").trim();
    if (!foreign) words.push(word);
    else if (READABLE_RE.test(said)) words.push(said);
    else {
      // Keep the pause or full stop the skipped word carried.
      const end = /[.!?,;:]/.exec(said), last = words.length - 1;
      if (end && last >= 0 && !/[.!?,;:]$/.test(words[last])) words[last] += end[0];
    }
  }
  return { text: words.join(" "), skipped };
}

// The browser reads "€5" as "euros five" and the local dictionary drops
// the sign. Expand only the spoken sentence, keeping the person's script intact.
const EURO_PRICE = /€ ?(\d{1,3}(?:,\d{3})+|\d+)(?:[.,](\d{1,2}))?(?![\da-z]|[.,]\d)(?: (thousand|million|billion|trillion)\b)?/gi;
export function speechText(sentence) {
  const { text } = readable(sentence);
  if (!text.includes("€")) return text;
  return text.replace(EURO_PRICE, (_, whole, fraction, scale) => {
    if (scale) return whole + (fraction ? "." + fraction : "") + " " + scale + " euros";
    const amount = whole + (whole === "1" ? " euro" : " euros");
    const cents = fraction ? Number(fraction.padEnd(2, "0")) : 0;
    if (!cents) return amount;
    return (whole === "0" ? "" : amount + " and ") + cents + (cents === 1 ? " cent" : " cents");
  });
}

// What to tell the person, or nothing when every word can be read.
export function unreadableNote(text) {
  const words = [...new Set(readable(text).skipped)];
  if (!words.length) return "";
  if (!canRead(text)) return ENGLISH_ONLY;
  const shown = words.slice(0, 3).map(word => {
    const letters = [...word];
    return letters.length > 20 ? letters.slice(0, 20).join("") + "…" : word;
  });
  return `${ENGLISH_ONLY} It skips ${shown.join(", ")}${words.length > 3 ? ` and ${words.length - 3} more` : ""}.`;
}

// A unit alone can be discarded as punctuation. Splitting "$3.50 million"
// also makes the English reader expand the decimal as dollars and cents.
function splitsQuantity(text, from, cut) {
  // Look ahead one scale word (up to eight letters) and its boundary.
  // Match compatibility forms like ℃ the same way the reader does.
  const next = text.slice(cut + 1, cut + 10).normalize("NFKD");
  if (text[cut - 1] === "°") return /^[CF]\b/.test(next);
  if (text[cut - 1] === "€") return /^\d/.test(next);
  const left = text.slice(from, cut).normalize("NFKD");
  if (/^[%°]/.test(next)) return /\d$/.test(left);
  return /^(?:[Tt]housand|[Mm]illion|[Bb]illion|[Tt]rillion)(?![A-Za-z])/.test(next) &&
    /(?:\$|€ ?)(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d+)?$/.test(left);
}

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
      if (HAS_SPOKEN_RE.test(part)) out.push(part);
    }
  };
  const push = (from, to) => {
    if (from < to && clean.charCodeAt(from) === 32) from++;
    if (to > from && clean.charCodeAt(to - 1) === 32) to--;
    while (to - from > 220) {
      let cut = from + 220, min = from + 90;
      while (cut >= min && (clean.charCodeAt(cut) !== 32 || splitsQuantity(clean, from, cut))) cut--;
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
    if (m[0] === "." && continuesSentence(clean, idx)) continue;
    const end = idx + m[0].length;
    push(start, end);
    start = end;
  }
  push(start, clean.length);
  return out;
}

// The parts of a script a panel shows and voices, one take each. A sentence with
// nothing the voice can say stays beside one that has something.
export function voiceParts(text) {
  const parts = [];
  for (const part of splitSentences(text)) {
    const last = parts.length - 1;
    if (last >= 0 && !(canRead(part) && canRead(parts[last]))) parts[last] += " " + part;
    else parts.push(part);
  }
  return parts;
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
