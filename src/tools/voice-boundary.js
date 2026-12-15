// True when the period at dotIndex sits inside a sentence: a decimal or domain,
// a title (Dr.), an initial (J.) or an abbreviation such as U.S., e.g. or i.e.
// A lone "I." is treated as a sentence end ("...than I. Then").
export function continuesSentence(text, dotIndex) {
  const rest = text.slice(dotIndex + 1);
  if (text[dotIndex] !== "." || !/\S/.test(rest)) return false;
  if (/^[\p{L}\p{N}]/u.test(rest)) return true;
  const word = /[\p{L}.]*$/u.exec(text.slice(Math.max(0, dotIndex - 24), dotIndex))[0];
  return /^(?:[DM]rs?|Ms|Prof|St|vs|(?:\p{L}\.)+\p{L}|(?!I)\p{Lu})$/u.test(word);
}
