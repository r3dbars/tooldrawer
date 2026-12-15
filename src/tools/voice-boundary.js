// True when the period at dotIndex sits inside a sentence: a decimal or domain,
// a title (Dr.), an initial (J.) or an abbreviation such as U.S., e.g. or i.e.
// A lone "I." is treated as a sentence end ("...than I. Then").
const NON_SPACE = /\S/g;
const ALNUM = /[\p{L}\p{N}]/uy;
const ABBR = /(?<![\p{L}.])(?:[DM]rs?|Ms|Prof|St|vs|(?:\p{L}\.)+\p{L}|(?!I)\p{Lu})$/u;
// Bitmask over charCode & 31 for lowercase endings f, r, s, t (Prof/Dr/Mr/Mrs/Ms/St/vs).
const ABBR_END = 1835072;

export function continuesSentence(text, dotIndex) {
  let prev;
  return text[dotIndex] === "." && (
    text[dotIndex + 1] !== " " && (ALNUM.lastIndex = dotIndex + 1, ALNUM.test(text)) ||
    (prev = text.charCodeAt(dotIndex - 1)) > 64 &&
    (prev < 97 || prev > 122 || (ABBR_END >> prev & 1) !== 0 || text[dotIndex - 2] === ".") &&
    ABBR.test(text.slice(dotIndex > 24 ? dotIndex - 24 : 0, dotIndex)) &&
    (NON_SPACE.lastIndex = dotIndex + 1, NON_SPACE.test(text))
  );
}
