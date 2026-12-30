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

// Phone numbers, dates and short forms, written out the way a person says them.
const SHORT_RE = /\d|\bapprox\b|\bSt\b/i;
// 555-0142 and 212-555-0142, with or without (212) or a 1 in front.
const PHONE_RE = /(^|[^\w.+/$€£-])(\+?1[- ])?(?:\((\d{3})\) ?|(\d{3})[-\u2011])?(\d{3})[-\u2011](\d{4})(?![\w%\u2011-]|[.,/]\d)/g;
const PHONE_WORD_RE = /\b(?:call|phone|telephone|tel|text|dial|ring|fax|mobile|cell|number|reach)\b/i;
const DATE_RE = /(^|[^\w./-])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\w/-]|[.,]\d)/g;
const MONTH_RE = /\b(Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)\.? (?=(?:\d{1,2}(?:st|nd|rd|th)?|(?:19|20)\d\d)\b(?![:.]\d|[/%]))/gi;
const MONTHS = "January February March April June July August September October November December".split(" ");
const UNIT_RE = /(\d) ?(?:(lbs?)\b\.?|in\.)(?![\w-])/g;
const APPROX_RE = /\bapprox\b\.?/gi;
const STREET_RE = /((?:\p{Lu}[\p{L}'’-]+|\d(?:st|nd|rd|th)) )St(?:\.|(?![.\w]))(?! \p{Lu}|[\w-])/gu;
const SAINT_RE = /\bSt\.? (?=\p{Lu}\p{Ll})/gu;
const spaced = digits => digits.split("").join(" ");

function shortForms(text) {
  if (!SHORT_RE.test(text)) return text;
  // A short form that ends the sentence keeps its full stop.
  const stop = (match, at, whole) => match.endsWith(".") && !HAS_SPOKEN_RE.test(whole.slice(at + match.length)) ? "." : "";
  return text.replace(PHONE_RE, (match, before, one, area, code = area, three, four, at, whole) => {
    // 3 digits and 4 can also be a range: 500-1000 people.
    if (!code && four[0] !== "0" && three !== "555" &&
        !(PHONE_WORD_RE.test(whole.slice(0, at + 1)) && (three % 10 || four % 10))) return match;
    return before + [one && "1", code, three, four].filter(Boolean).map(spaced).join(", ");
  }).replace(DATE_RE, (match, before, a, b, year) =>
    // Which one is the month depends on the country, so say only the numbers.
    !+a || !+b || Math.min(a, b) > 12 || Math.max(a, b) > 31 ? match : `${before}${+a}, ${+b}, ${year}`)
    .replace(MONTH_RE, (_, short) => MONTHS.find(month => month.startsWith(short[0].toUpperCase() + short.slice(1, 3).toLowerCase())) + " ")
    .replace(UNIT_RE, (match, digit, pounds, at, whole) => {
      const before = whole.slice(0, at + 1);
      const one = /(?:^|[^\d.,/])1$/.test(before) || (/(?:^|[^\d/])\d+\/\d+$/.test(before) && !/\d \d+\/\d+$/.test(before));
      return digit + (pounds ? " pound" : " inch") + (one ? "" : pounds ? "s" : "es") + stop(match, at, whole);
    })
    .replace(APPROX_RE, (match, at, whole) => (match[0] === "A" ? "A" : "a") + "pproximately" + stop(match, at, whole))
    .replace(STREET_RE, (match, name, at, whole) => name + "Street" + stop(match, at, whole))
    // After a name, "Main St. Then" is as likely as "Mount St. Helens".
    .replace(SAINT_RE, (match, at, whole) => /(?:[^\p{L}]\p{Lu}[\p{L}'’-]*|\d(?:st|nd|rd|th)) $/u.test(whole.slice(0, at)) ? match : "Saint ");
}

// The browser reads "€5" as "euros five" and the local dictionary drops
// the sign. Expand only the spoken sentence, keeping the person's script intact.
const EURO_PRICE = /€ ?(\d{1,3}(?:,\d{3})+|\d+)(?:[.,](\d{1,2}))?(?![\da-z]|[.,]\d)(?: (thousand|million|billion|trillion)\b)?/gi;
export function speechText(sentence) {
  const text = shortForms(readable(sentence).text);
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

// Marks that only format a word: a pair that hugs it, or a link around it. A
// lone * or _ and one inside a sum or a name (5 * 3, snake_case) is text.
const MARKED_RE = /[*_`]|\]\(/;
const LINK_RE = /!?\[([^[\]]*)\]\((?=[^()\s]*[/:#.])(?:[^()\s]|\([^()\s]*\))+(?: (?:"[^"]*"|'[^']*'))?\)/g;
const CODE_RE = /(`+)([^`]+)\1(?!`)/g;
const [STAR_RE, UNDERSCORE_RE] = ["*", "_"].map(mark => new RegExp(
  `(^|[^\\p{L}\\p{N}_${mark}])([${mark}]{1,3})(?=[\\p{L}\\p{N}"'“‘([$€£#*_~])([^\\s${mark}](?:[^${mark}]*[^\\s${mark}])?)\\2(?![\\p{L}\\p{N}_${mark}])`, "gu"));
function unmark(text) {
  // Marks can sit inside each other, so the inner pair goes first.
  for (let i = 0, last; i < 4 && last !== text && MARKED_RE.test(text); i++) {
    last = text;
    text = text.replace(LINK_RE, "$1").replace(CODE_RE, "$2").replace(STAR_RE, "$1$3").replace(UNDERSCORE_RE, "$1$3");
  }
  return text;
}

// Marks at the start of a line. A minus (-4) has no space after it.
const QUOTE_RE = /^(?:>(?!\d) ?)+/;
const HEADING_RE = /^#{1,6} (.*?)(?: #+)?$/;
const ITEM_RE = /^(?:[-*+] |[•◦▪‣] ?)(?:\[[ xX]\] )?/;
const NUMBERED_RE = /^\(?(?:\d{1,3}|[a-z])[.)] /;
const FENCE_RE = /^(?:```|~~~)[\w-]*$/;

// True when the script was only wrapped here, as text from an email or a PDF is:
// a full line in a block of long ones, a title waiting for its name, or a line
// too long for a list item with no end mark and then a small letter.
function wraps(before, row, next, width) {
  if (/(?:^| )(?:[DM]rs?|Ms|Prof)\.$/.test(before)) return true;
  if (width >= 55 && width <= 100 && row.length + 1 + next.split(" ", 1)[0].length > width) return true;
  const end = /[.!?…:](?=["'”’)\]*_`]*$)/.exec(before);
  return row.length >= 25 && /^["'“‘(*_`]*\p{Ll}/u.test(next) &&
    (!end || (end[0] === "." && continuesSentence(before + " " + next, end.index)));
}

// The lines of a script without their formatting marks. A blank line, a heading
// or a list item ends a part. So does any other line break that is not a wrap.
function scriptLines(text) {
  const rows = text.split(/\r\n?|[\n\u2028\u2029]/).map(normalizeText), lines = [];
  // `open`: the next row may continue the last line. `width`: the longest row
  // of a block of three or more.
  let open = false, gap = false, width = -1;
  rows.forEach((raw, i) => {
    let row = raw.replace(QUOTE_RE, "");
    if (!HAS_SPOKEN_RE.test(row) || FENCE_RE.test(row)) {
      open = false;
      gap ||= row[0] !== "|";
      width = -1;
      return;
    }
    if (width < 0) {
      let end = i;
      for (width = 0; rows[end]; end++) width = Math.max(width, rows[end].length);
      if (end - i < 3) width = 0;
    }
    const heading = HEADING_RE.exec(row), table = row[0] === "|", item = ITEM_RE.test(row) || NUMBERED_RE.test(row);
    if (heading) row = heading[1];
    else if (table) row = row.replace(/^[| ]+|[| ]+$/g, "").replace(/ *\|[| ]*/g, ", ");
    else row = row.replace(ITEM_RE, "");
    const last = lines.at(-1);
    if (open && !heading && !table && !item && wraps(last.text, rows[i - 1], row, width)) last.text += " " + row;
    else lines.push({ text: row, gap });
    open = !heading && !table;
    gap = false;
  });
  for (const line of lines) line.text = unmark(line.text);
  return lines;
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
  // Without the preceding digit the English reader says "am" as a verb.
  if (/^(?:[%°]|[ap]\.?m\b)/i.test(next)) return /\d$/.test(left);
  return /^(?:[Tt]housand|[Mm]illion|[Bb]illion|[Tt]rillion)(?![A-Za-z])/.test(next) &&
    /(?:\$|€ ?)(?:\d{1,3}(?:,\d{3})+|\d+)(?:[.,]\d+)?$/.test(left);
}

// Bound long unpunctuated text before Kokoro's tokenizer truncates it.
// Prefer word boundaries and keep Unicode code points intact.
// `starts`, when given, gets how each part begins: one of the four below.
export const CUT = 0, SENTENCE = 1, LINE = 2, PARAGRAPH = 3;
export function splitSentences(text, starts) {
  const out = [];
  for (const line of scriptLines(text)) splitLine(line.text, out, starts, !out.length ? SENTENCE : line.gap ? PARAGRAPH : LINE);
  return out;
}

function splitLine(clean, out, starts, begins) {
  // Do not turn a decimal, a domain or an email address into separate utterances.
  const emit = (a, b) => {
    if (b > a && clean.charCodeAt(b - 1) === 32) b--;
    if (b > a) {
      const part = clean.slice(a, b);
      if (HAS_SPOKEN_RE.test(part)) {
        out.push(part);
        starts?.push(begins);
        begins = CUT;
      }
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
    begins ||= SENTENCE;
    start = end;
  }
  push(start, clean.length);
}

// The parts of a script a panel shows and voices, one take each. A sentence with
// nothing the voice can say stays beside one that has something.
export function voiceParts(text, starts) {
  const parts = [], begins = [];
  splitSentences(text, begins).forEach((part, i) => {
    const last = parts.length - 1;
    if (last >= 0 && !(canRead(part) && canRead(parts[last]))) parts[last] += " " + part;
    else {
      parts.push(part);
      starts?.push(begins[i]);
    }
  });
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
