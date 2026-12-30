// True when the period at dotIndex sits inside a sentence: a decimal or domain,
// a title (Dr.), a month/day (Oct., Mon.), an initial (J.) or an abbreviation
// such as U.S., e.g. or i.e. A lone capital is an initial only when a name can
// follow it: another initial, a lowercase word or a capitalised word that
// rarely starts a sentence ("J. R. R. Tolkien", but "Plan B. Then we go."). "I." ends.
// "approx. 5 km" and "10 in. wide" are short forms with more of the phrase after them.
// One look at the text around the period, which \0 stands for: a token, a title or
// date, a short form, an initial. No lookbehind: older iOS WebKit rejects it.
export function continuesSentence(text, dotIndex) {
  return text[dotIndex] === "." && /\0[\p{L}\p{N}]|(^|[^\p{L}.])([DM]rs?|Ms|Prof|St|vs|Jan|Feb|Mar|Apr|Ju[nl]|Aug|Sept?|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun|(\p{L}\.)+\p{L})\0\s*\S|(\d ?(lbs?|in)|(^|\P{L})[Aa]pprox)\0\s+[\p{Ll}\p{N}$€£]|(^|[^\p{L}.])[^\P{Lu}I]\0\s+(\p{Lu}\.|\p{Ll}|(?!(Th(e(re|ir)?|[aei][nsty]|[eo]se)|[HW]e|Here?|I[fnt]?|Its|A[nst]?|And|O[nr]|Our|Now?|Wh(at|en|ere|ich|ile|o|y)|She|You|But|So|My|His|How)(?!\p{L}))\p{Lu}\p{Ll})/u
    .test(text.substring(dotIndex - 24, dotIndex) + "\0" + text.substring(dotIndex + 1, dotIndex + 99));
}
