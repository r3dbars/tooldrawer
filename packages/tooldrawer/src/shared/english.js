// Kokoro's usual English phonemizer needs WebAssembly. Convert CMUdict
// pronunciations (ARPAbet) to the English symbols in Kokoro's tokenizer.
const phones = {
  AA: "ɑ",
  AE: "æ",
  AH: "ʌ",
  AO: "ɔ",
  AW: "aʊ",
  AY: "I",
  B: "b",
  CH: "ʧ",
  D: "d",
  DH: "ð",
  EH: "ɛ",
  ER: "ɜːɹ",
  EY: "A",
  F: "f",
  G: "ɡ",
  HH: "h",
  IH: "ɪ",
  IY: "i",
  JH: "ʤ",
  K: "k",
  L: "l",
  M: "m",
  N: "n",
  NG: "ŋ",
  OW: "O",
  OY: "ɔɪ",
  P: "p",
  R: "ɹ",
  S: "s",
  SH: "ʃ",
  T: "t",
  TH: "θ",
  UH: "ʊ",
  UW: "uː",
  V: "v",
  W: "w",
  Y: "j",
  Z: "z",
  ZH: "ʒ",
};

const letters = "A bi si di i ɛf ʤi Aʧ I ʤA kA ɛl ɛm ɛn O pi kju ɑɹ ɛs ti ju vi dʌbəlju ɛks wI zi".split(
  " ",
);
const digits =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split(" ");

function spellLetters(key) {
  let out = "";
  for (let i = 0; i < key.length; i++) {
    const idx = key.charCodeAt(i) - 97;
    if (idx >= 0 && idx < 26) {
      out = out ? out + " " + letters[idx] : letters[idx];
    }
  }
  return out;
}

const pronunciations = Object.assign(Object.create(null), {
  kokoro: "kˈOkəɹO",
  tooldrawer: "tˈuːl dɹˌɔɹ",
  grok: "ɡɹˈɑk",
  grokbot: "ɡɹˈɑk bˌɑt",
  the: "ðə",
  a: "ə",
  an: "ən",
  to: "tə",
  of: "əv",
  and: "ænd",
  for: "fɔɹ",
  in: "ɪn",
  is: "ɪz",
  it: "ɪt",
});
for (const acronym of ["ai", "mcp", "gpt", "tts", "cpu", "gpu", "url", "api", "usb", "ui"]) {
  pronunciations[acronym] = spellLetters(acronym);
}

const phonesUS = Object.create(null);
const phonesUK = Object.create(null);
for (const [code, sound] of Object.entries(phones)) {
  const ukSound = code === "OW" ? "əʊ" : code === "ER" ? "ɜː" : sound;
  phonesUS[code] = sound;
  phonesUS[code + "0"] = code === "AH" ? "ə" : code === "ER" ? "ɚ" : sound;
  phonesUS[code + "1"] = "ˈ" + sound;
  phonesUS[code + "2"] = "ˌ" + sound;
  phonesUK[code] = ukSound;
  phonesUK[code + "0"] = code === "AH" || code === "ER" ? "ə" : ukSound;
  phonesUK[code + "1"] = "ˈ" + ukSound;
  phonesUK[code + "2"] = "ˌ" + ukSound;
}

const NON_ASCII_RE = /[^\x00-\x7f]/;
const NON_ASCII_RUN_RE = /[^\x00-\x7f]+/g;
const MARK_RE = /\p{Mark}/gu;
const CURLY_APOS_RE = /’/g;
// Money first, then grouped thousands (1,250), then plain or dotted numbers.
const SPECIAL_ASCII_RE =
  /[&%]|\$(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?(?: (?:[Tt]housand|[Mm]illion|[Bb]illion|[Tt]rillion)(?![A-Za-z]))?|\d{1,3}(?:,\d{3})+(?!\d)(?:\.\d+)?|\d+(?:\.\d+)*/g;
const COMMA_RE = /,/g;
const SPECIAL_ASCII_TEST_RE = /[%&\d]/;
const TRAILING_DIGIT_RE = /\d$/;
const HAS_ENGLISH_RE = /[a-zA-Z\u0250-\u02af]/;

const MAX_WORD_CACHE = 16384;
const MAX_NON_ASCII_CACHE = 512;
const usCaches = new WeakMap();
const ukCaches = new WeakMap();
const nonAsciiCache = new Map();

const LUT_SIZE = 1024;
const LUT_MISSING = -2147483648;
const LUT_FALLBACK = -2147483647;
const vocabLuts = new WeakMap();

function normalizeNonAscii(run) {
  let cached = nonAsciiCache.get(run);
  if (cached !== undefined) return cached;
  cached = run.normalize("NFKD").replace(MARK_RE, "").replace(CURLY_APOS_RE, "'");
  if (nonAsciiCache.size < MAX_NON_ASCII_CACHE) nonAsciiCache.set(run, cached);
  return cached;
}

function number(n) {
  if (n < 20) return digits[n];
  if (n >= 1000000000) {
    const r = n % 1000000000;
    return number(Math.floor(n / 1000000000)) + " billion" + (r ? " " + number(r) : "");
  }
  if (n >= 1000000) {
    const r = n % 1000000;
    return number(Math.floor(n / 1000000)) + " million" + (r ? " " + number(r) : "");
  }
  if (n >= 1000) {
    const r = n % 1000;
    return number(Math.floor(n / 1000)) + " thousand" + (r ? " " + number(r) : "");
  }
  if (n >= 100) {
    const r = n % 100;
    return number(Math.floor(n / 100)) + " hundred" + (r ? " " + number(r) : "");
  }
  const r = n % 10;
  return tens[Math.floor(n / 10)] + (r ? " " + digits[r] : "");
}

function spellDigits(s) {
  let out = digits[s.charCodeAt(0) - 48];
  for (let i = 1; i < s.length; i++) out += " " + digits[s.charCodeAt(i) - 48];
  return out;
}

// Up to 9 digits read as a count; longer runs and leading zeros (phone
// numbers, codes, 007) are read digit by digit. Grouped digits (1,250,000)
// are always a count, up to 12 digits.
function expandDigits(s, grouped) {
  if (s.length > (grouped ? 12 : 9) || s.charCodeAt(0) === 48) return spellDigits(s);
  return number(+s);
}

// A bare 1100-1999 is almost always a year: "nineteen ninety nine".
function expandInteger(s) {
  if (s.length === 4 && s < "2000" && s >= "1100") {
    const hi = number(+s.slice(0, 2));
    const lo = +s.slice(2);
    return hi + (lo === 0 ? " hundred" : lo < 10 ? " oh " + digits[lo] : " " + number(lo));
  }
  return expandDigits(s);
}

// One dot is a decimal: fractional digits are read one by one ("three point
// one four"). Several dots are a version or address: each part is a count.
function expandAmount(whole, frac) {
  const grouped = whole.indexOf(",") !== -1;
  const out = expandDigits(grouped ? whole.replace(COMMA_RE, "") : whole, grouped);
  return frac === undefined ? out : out + " point " + spellDigits(frac);
}

function replaceMoney(match) {
  let end = match.indexOf(" ");
  const scale = end === -1 ? "" : " " + match.slice(end + 1).toLowerCase();
  if (end === -1) end = match.length;
  const dot = match.indexOf(".");
  const whole = match.slice(1, dot === -1 ? end : dot);
  const frac = dot === -1 ? undefined : match.slice(dot + 1, end);
  if (scale) return " " + expandAmount(whole, frac) + scale + " dollars ";
  if (frac !== undefined && frac.length !== 2) return " " + expandAmount(whole, frac) + " dollars ";
  const amount = expandAmount(whole);
  const cents = frac === undefined ? 0 : +frac;
  const centWords = cents ? number(cents) + (cents === 1 ? " cent" : " cents") : "";
  if (centWords && amount === "zero") return " " + centWords + " ";
  const out = " " + amount + (amount === "one" ? " dollar" : " dollars");
  return out + (centWords ? " and " + centWords : "") + " ";
}

function replaceSpecialAscii(match) {
  const first = match.charCodeAt(0);
  if (first === 38) return " and ";
  if (first === 37) return " percent ";
  if (first === 36) return replaceMoney(match);
  let dot = match.indexOf(".");
  if (dot === -1) return match.indexOf(",") === -1 ? expandInteger(match) : expandAmount(match);
  let start = dot + 1;
  let next = match.indexOf(".", start);
  if (next === -1) return expandAmount(match.slice(0, dot), match.slice(start));
  let out = expandDigits(match.slice(0, dot));
  do {
    out += " point " + expandDigits(match.slice(start, next));
    start = next + 1;
  } while ((next = match.indexOf(".", start)) !== -1);
  return out + " point " + expandDigits(match.slice(start));
}

// Say written forms the way a reader would before digits become words:
// ordinals, money, clock times, years, a.m. and p.m., Dr. before a name and
// degrees. Without this, "3rd" became "threerd" and was spelled letter by
// letter, "Dr." was read as "drive", "Mr." ended a sentence and "$5" lost its unit. Rules follow the
// web runtime's normalizer. No lookbehind: older iOS WebKit rejects it.
const SPOKEN_TEST_RE = /\d|[$£€°]|\b(?:Dr|Mrs?|Ms)\./;
const YEAR_RE = /(^|[^\d,.$£€])(1[1-9]|20)(\d\d)(s?)(?!\d|,\d|\.\d)/g;
const GROUPED_RE = /\d{1,3}(?:,\d{3})+(?!\d)/g;
const MONEY_RE = /([$£€])\s?(\d+(?:\.\d+)?)(?:\s(hundred|thousand|million|billion|trillion)\b)?/gi;
const TIME_RE = /\b(\d{1,2}):([0-5]\d)\b(?!:\d)/g;
const MERIDIEM_RE = /(\d)\s?([ap])\.?m\b(\.?)(\s*)(?=(.?))/gi;
const ORDINAL_RE = /\b(\d{1,9})(st|nd|rd|th)\b/gi;
const DIGIT_LETTER_RE = /(\d)([A-Za-z])/g;
const LETTER_DIGIT_RE = /([A-Za-z])(\d)/g;
const DEGREES_RE = /\s?°\s?([CF]\b)?/g;
const TITLE_RE = /\b(Dr|Mrs?|Ms)\.(?=\s+[A-Z])/g;
const IRREGULAR_ORDINALS = { one: "first", two: "second", three: "third", five: "fifth", eight: "eighth", nine: "ninth", twelve: "twelfth" };
// A verbatim phoneme span, for letters the dictionary reads as a word ("a").
const IPA_START = "\u0002", IPA_END = "\u0003";

function year(_, before, high, low, plural) {
  const n = +low;
  // "2005" stays "two thousand five"; "1905" is "nineteen oh five".
  if (high === "20" && n < 10) return before + high + low + plural;
  const tail = n === 0 ? "hundred" : n < 10 ? "oh " + digits[n] : number(n);
  // "1990s" is "nineteen nineties".
  return before + high + " " + (plural ? tail.replace(/y$/, "ie") + "s" : tail);
}

function money(_, sign, amount, scale) {
  const unit = sign === "$" ? "dollar" : sign === "£" ? "pound" : "euro";
  if (scale) return amount + " " + scale.toLowerCase() + " " + unit + "s";
  const dot = amount.indexOf(".");
  const whole = dot === -1 ? amount : amount.slice(0, dot);
  const main = whole + " " + unit + (whole === "1" ? "" : "s");
  if (dot === -1) return main;
  const fraction = amount.slice(dot + 1);
  if (fraction.length > 2) return amount + " " + unit + "s";
  const cents = parseInt(fraction.padEnd(2, "0"), 10);
  const coin = sign === "£" ? (cents === 1 ? "penny" : "pence") : cents === 1 ? "cent" : "cents";
  if (!cents) return main;
  return (+whole ? main + " and " : "") + cents + " " + coin;
}

function meridiem(_, digit, letter, dot, space, next) {
  // Keep the full stop when "p.m." also ends the sentence.
  const end = dot && (next === "" || (next >= "A" && next <= "Z"));
  return digit + " " + IPA_START + spellLetters(letter.toLowerCase() + "m") + IPA_END + (end ? "." : "") + space;
}

function ordinal(_, digits, suffix) {
  if (digits.charCodeAt(0) === 48) return digits + " " + suffix;
  const words = number(+digits);
  const at = words.lastIndexOf(" ") + 1;
  const last = words.slice(at);
  const nth = IRREGULAR_ORDINALS[last] || (last.endsWith("y") ? last.slice(0, -1) + "ieth" : last + "th");
  return words.slice(0, at) + nth;
}

function spoken(s) {
  if (s.includes("°")) s = s.replace(DEGREES_RE, (_, unit) => " degrees" + (unit ? (unit === "C" ? " Celsius" : " Fahrenheit") : ""));
  s = s.replace(TITLE_RE, (_, title) => (title === "Dr" ? "Doctor" : title));
  s = s.replace(YEAR_RE, year)
    .replace(GROUPED_RE, (m) => m.replaceAll(",", ""))
    .replace(MONEY_RE, money)
    .replace(MERIDIEM_RE, meridiem)
    .replace(TIME_RE, (_, h, m) => (+m === 0 ? h + " o'clock" : m[0] === "0" ? h + " oh " + m[1] : h + " " + m))
    .replace(ORDINAL_RE, ordinal);
  return s.replace(DIGIT_LETTER_RE, "$1 $2").replace(LETTER_DIGIT_RE, "$1 $2");
}

function fallbackPhone(phone, british) {
  const code = phone.replace(TRAILING_DIGIT_RE, "");
  if (phone === "AH0") return "ə";
  if (phone === "ER0") return british ? "ə" : "ɚ";
  const sound = british && code === "OW" ? "əʊ" : british && code === "ER" ? "ɜː" : phones[code];
  const last = phone.charCodeAt(phone.length - 1);
  return (last === 49 ? "ˈ" : last === 50 ? "ˌ" : "") + sound;
}

function resolveWord(key, dict, british, phoneTable, cache) {
  let ipa = pronunciations[key];
  if (ipa === undefined) {
    if (!Object.hasOwn(dict, key)) {
      ipa = spellLetters(key);
    } else {
      const entry = dict[key];
      const len = entry.length;
      ipa = "";
      let start = 0;
      while (true) {
        const sp = entry.indexOf(" ", start);
        const end = sp === -1 ? len : sp;
        const phone = entry.slice(start, end);
        const mapped = phoneTable[phone];
        ipa += mapped !== undefined ? mapped : fallbackPhone(phone, british);
        if (sp === -1) break;
        start = sp + 1;
      }
    }
  }
  if (cache && cache.size < MAX_WORD_CACHE) cache.set(key, ipa);
  return ipa;
}

export function phonemes(text, dict, british = false) {
  let s = text;
  if (NON_ASCII_RE.test(s)) s = s.replace(NON_ASCII_RUN_RE, normalizeNonAscii);
  if (SPOKEN_TEST_RE.test(s)) s = spoken(s);
  if (SPECIAL_ASCII_TEST_RE.test(s)) s = s.replace(SPECIAL_ASCII_RE, replaceSpecialAscii);

  let cache = null;
  if (dict && typeof dict === "object") {
    const cacheMap = british ? ukCaches : usCaches;
    cache = cacheMap.get(dict);
    if (!cache) {
      cache = new Map();
      cacheMap.set(dict, cache);
    }
  }
  const phoneTable = british ? phonesUK : phonesUS;

  const len = s.length;
  let out = "";
  let i = 0;
  while (i < len) {
    const c = s.charCodeAt(i);
    const lc = c | 32;
    if (lc >= 97 && lc <= 122) {
      const start = i;
      let hasUpper = c <= 90;
      i++;
      while (i < len) {
        const ch = s.charCodeAt(i);
        const lch = ch | 32;
        if (lch >= 97 && lch <= 122) {
          if (ch <= 90) hasUpper = true;
          i++;
        } else if (ch === 39 && i + 1 < len) {
          const next = s.charCodeAt(i + 1);
          const lnext = next | 32;
          if (lnext >= 97 && lnext <= 122) {
            if (next <= 90) hasUpper = true;
            i += 2;
          } else {
            break;
          }
        } else {
          break;
        }
      }
      let key = s.slice(start, i);
      if (hasUpper) key = key.toLowerCase();
      let ipa = cache ? cache.get(key) : undefined;
      if (ipa === undefined) ipa = resolveWord(key, dict, british, phoneTable, cache);
      out = out ? out + " " + ipa : ipa;
    } else if (c > 32 && c <= 63 && (c === 46 || c === 44 || c === 63 || c === 33 || c === 58 || c === 59)) {
      out += s[i++];
    } else if (c === 2 && s.indexOf(IPA_END, i) !== -1) {
      const end = s.indexOf(IPA_END, i);
      const ipa = s.slice(i + 1, end);
      out = out ? out + " " + ipa : ipa;
      i = end + 1;
    } else {
      i++;
    }
  }
  return out;
}

function getVocabLut(vocab) {
  let lut = vocabLuts.get(vocab);
  if (lut) return lut;
  lut = new Int32Array(LUT_SIZE).fill(LUT_MISSING);
  for (const key in vocab) {
    if (key.length === 1) {
      const code = key.charCodeAt(0);
      if (code < LUT_SIZE) {
        const v = vocab[key];
        if (Number.isInteger(v)) {
          lut[code] = v > LUT_FALLBACK && v <= 2147483647 ? v : LUT_FALLBACK;
        }
      }
    }
  }
  vocabLuts.set(vocab, lut);
  return lut;
}

export function groups(ipa, vocab) {
  if (!HAS_ENGLISH_RE.test(ipa)) throw Object.assign(Error("Missing English words"), { code: "empty_input" });
  const lut = getVocabLut(vocab);
  const result = [];
  const spaceId = vocab[" "];
  let group = [0];
  let wordStart = 1;
  let tokensStart = 1;
  const len = ipa.length;

  for (let i = 0; i <= len; ) {
    const code = i < len ? ipa.charCodeAt(i) : 32;
    if (code === 32) {
      if (wordStart > 1 && group.length > 201) {
        const nextGroup = [0];
        for (let k = tokensStart; k < group.length; k++) nextGroup.push(group[k]);
        group.length = wordStart;
        group.push(0);
        result.push(group);
        group = nextGroup;
      }
      if (i === len) break;
      wordStart = group.length;
      if (wordStart > 1) {
        group.push(spaceId);
        tokensStart = wordStart + 1;
      } else {
        tokensStart = 1;
      }
      i++;
      continue;
    }
    if (code < LUT_SIZE) {
      const mapped = lut[code];
      if (mapped !== LUT_MISSING) {
        if (group.length - tokensStart === 200) throw Object.assign(Error("Word too long"), { code: "too_large" });
        group.push(mapped !== LUT_FALLBACK ? mapped : vocab[ipa[i]]);
      }
      i++;
    } else {
      let ch;
      if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
        const lo = ipa.charCodeAt(i + 1);
        if (lo >= 0xdc00 && lo <= 0xdfff) {
          ch = ipa.slice(i, i + 2);
          i += 2;
        } else {
          ch = ipa[i++];
        }
      } else {
        ch = ipa[i++];
      }
      const id = vocab[ch];
      if (Number.isInteger(id)) {
        if (group.length - tokensStart === 200) throw Object.assign(Error("Word too long"), { code: "too_large" });
        group.push(id);
      }
    }
  }
  if (group.length > 1) {
    group.push(0);
    result.push(group);
  }
  return result;
}
