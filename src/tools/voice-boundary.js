// True when the period at dotIndex sits inside a sentence: a decimal or domain,
// a title (Dr.), a month/day (Oct., Mon.), an initial (J.) or an abbreviation
// such as U.S. or p.m. A common opener ("Then we") starts a new sentence
// after a dotted abbreviation, except e.g. and i.e., which introduce what follows.
// A lone capital is an initial only when a name can
// follow it: another initial, a lowercase word or a capitalised word that
// rarely starts a sentence ("J. R. R. Tolkien", but "Plan B. Then we go."). "I." ends.
// "approx. 5 km" and "10 in. wide" are short forms with more of the phrase after them.
// One look at the text around the period, which \0 stands for: a token, a title or
// date, a short form, an initial. No lookbehind: older iOS WebKit rejects it.
export function continuesSentence(text, dotIndex) {
  return text[dotIndex] === "." && /\0[\p{L}\p{N}]|(\d ?(lbs?|in)|(^|\P{L})[Aa]pprox)\0\s+[\p{Ll}\p{N}$€£]|(^|[^\p{L}.])(([DM]rs?|Ms|Prof|St|vs|Jan|Feb|Mar|Apr|Ju[nl]|Aug|Sept?|Oct|Nov|Dec|Mon|Tue|Wed|Thu|Fri|Sat|Sun|[Ee]\.[Gg]|[Ii]\.[Ee])\0\s*\S|((\p{L}\.)+\p{L}\0\s*|[^\P{Lu}I]\0\s+(?=\p{Lu}[\p{Ll}.]|\p{Ll}))(\p{Lu}\.|(?!(Th(e(re|ir)?|[aei][nsty]|[eo]se)|[HW]e|Here?|I[fnt]?|Its|A[nst]?|And|O[nr]|Our|Now?|Next|Wh(at|en|ere|ich|ile|o|y)|She|You|But|So|My|His|How)(?!\p{L}))\S))/u
    .test(text.substring(dotIndex - 24, dotIndex) + "\0" + text.slice(dotIndex + 1, dotIndex + 99));
}
