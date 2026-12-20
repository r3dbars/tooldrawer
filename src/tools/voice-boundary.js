// True when the period at dotIndex sits inside a sentence: a decimal or domain,
// a title (Dr.), an initial (J.) or an abbreviation such as U.S., e.g. or i.e.
// A lone capital is an initial only when a name can follow it: another
// initial, a lowercase word or a capitalised word that rarely starts a
// sentence ("J. R. R. Tolkien", but "Plan B. Then we go."). "I." ends.
export function continuesSentence(text, dotIndex) {
  const rest = text.slice(dotIndex + 1);
  if (text[dotIndex] !== "." || !/\S/.test(rest)) return false;
  if (/^[\p{L}\p{N}]/u.test(rest)) return true;
  const word = /[\p{L}.]*$/u.exec(text.slice(Math.max(0, dotIndex - 24), dotIndex))[0];
  if (/^(?:[DM]rs?|Ms|Prof|St|vs|(?:\p{L}\.)+\p{L})$/u.test(word)) return true;
  return /^(?!I$)\p{Lu}$/u.test(word) && /^\s+(?:\p{Lu}\.|\p{Ll}|(?!(?:The|Th[aei][nsty]|Th[eo]se|There|Their|Here|It|Its|We|He|She|You|I|A|An|And|But|Or|So|No|Now|If|In|On|At|As|My|Our|His|Her|What|When|Where|Which|While|Who|Why|How)(?!\p{L}))\p{Lu}\p{Ll})/u.test(rest);
}
