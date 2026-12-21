// True when the period at dotIndex sits inside a sentence: a decimal or domain,
// a title (Dr.), a month/day (Oct., Mon.), an initial (J.) or an abbreviation
// such as U.S., e.g. or i.e. A lone capital is an initial only when a name can
// follow it: another initial, a lowercase word or a capitalised word that
// rarely starts a sentence ("J. R. R. Tolkien", but "Plan B. Then we go."). "I." ends.
export function continuesSentence(text, dotIndex) {
  const rest = text.slice(dotIndex + 1);
  if (text[dotIndex] !== "." || !/\S/.test(rest)) return false;
  if (/^[\p{L}\p{N}]/u.test(rest)) return true;
  const word = /[\p{L}.]*$/u.exec(text.slice(dotIndex > 24 ? dotIndex - 24 : 0, dotIndex))[0];
  if (/^(?:[DM]rs?|Ms|Prof|St|vs|Jan|Feb|Mar|Apr|Aug|Sept?|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun|(?:\p{L}\.)+\p{L})$/u.test(word)) return true;
  return /^(?!I$)\p{Lu}$/u.test(word) && /^\s+(?:\p{Lu}\.|\p{Ll}|(?!(?:Th(?:e(?:re|ir)?|[aei][nsty]|[eo]se)|He|Here?|I[fn]?|Its?|A[st]?|And?|O[nr]|Our|Now?|Wh(?:at|en|ere|ich|ile|o|y)|We|She|You|But|So|My|His|How)(?!\p{L}))\p{Lu}\p{Ll})/u.test(rest);
}
