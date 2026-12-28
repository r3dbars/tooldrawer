// Works out which tool somebody means from what they typed. A short list of words, read from top to bottom, and the first line that fits wins.
// A line with null is something these tools can't do, so that it doesn't end up with a tool that merely sounds like it.
// It all happens on the page: nothing that is typed is sent or kept.
const MEANS = [
  ['voice', /text to (speech|audio|voice)|voice ?over|audio ?book|audio version|narrat|\b(text|article|blog|script|post|story|book|page|words|newsletter|e?-?mail|letter|essay|chapter|pdf|document|recipe|this)\b.*\b(in)?to\b.*\b(audio|sound|speech|voice|podcast|mp3)/],
  // Taking music away, who is talking, and the good part of a video. They come first because the lines under them use the same words.
  [null, /\b(make|generate|create|write|compose|add|put|find|play)\b( me)?( an?| some| the)? ((?!this|that|these|my)\w+ )?(music|song|soundtrack|beat|playlist)\b/],
  ['music', /\b(remov(e|ing)|without|no|tak(e|ing)|get(ting)? rid|strip|mute|kill|cut|lose|separate|isolate|delete|turn off|silence|filter)\b.*\b(music|soundtrack|backing track|background songs?)\b|\b(music|soundtrack|background songs?)\b.*\b(out|off|away|gone|removed|too loud|drown\w*|behind|under)\b/],
  ['speakers', /\bwho(’|')?s?\b.*\b(sa(ys?|id|ying)|sp(eaks?|oke|eaking)|talk(s|ed|ing)?)\b|\b(which|label|identify|name|names|split|separate|different|each|every|by|tell)\b.*\bspeakers?\b|\bspeaker (labels?|names?)\b|diari[sz]/],
  ['moments', /\bhighlights?\b|\bbest (bits?|parts?|moments?|clips?|scenes?)\b|\b(find|search|locate|spot)\b(?!.*\b(u+m+s?|u+h+s?|fillers?|pauses?|silences?|captions?|subtitles?)\b).*\b(videos?|scenes?|moments?|footage|clips?)\b|\bmoments?\b.*\bvideo\b/],
  // Other kinds of work, and making something out of nothing.
  [null, /\b(summari[sz]e|translate|rewrite|proofread|grammar|colou?ri[sz]e|rotate|flip|join|merge|download|slow|speed up|record my|clone|cloning)\b|\bblur (the|my|out)\b|\bwrite (me )?(a|an|my) (?!transcript|summary of what)/],
  [null, /\b(make|draw|generate|create|paint|design)\b( me)? (an? |some )?((?!this|that|these|my|the)\w+ )?(video|picture|image|photo|drawing|logo|card|song|playlist|website) (of|for|with|about)\b|^(draw|paint)\b/],
  ['transcribe', /\b(to|as|into) (text|words)\b|transcri|\b(text|words|quotes)\b.*\b(out of|from)\b|\btype\b.*\bup\b|\bwrite\b.*\b(up|down|out)\b|written|\bnotes?\b|minutes|dictat|\bwhat\b.*\bsa(y|ys|id|ying)\b|\b(recording|audio|meeting|lecture|podcast|memo)\b.*\binto\b.*\b(post|blog|article|doc|text)/],
  ['captions', /caption|subtitle|\blyrics\b|\b(text|words)\b.*\b(on|to|over|while|as)\b/],
  ['reframe', /vertical|\btall\b|portrait|\bshorts?\b|\breels?\b|tik ?tok|instagram|\bstor(y|ies)\b.*\bvideo|\bvideo\b.*\bstor(y|ies)\b|\bresize\b.*\bvideo|9 ?[:x] ?16|\b(for|fits?)\b.*\bphones?\b|\bcrop\b.*\bvideo|\bre-?frame/],
  ['fillers', /\bu+m+s?\b|\bu+h+s?\b|\ber+m*s?\b|filler|pauses?\b|silen(ce|t)|dead air|\bgaps?\b|\bvideo\b.*\bshorter\b|\bshorter\b.*\bvideo\b|\b(edit|trim|cut|shorten|tighten)\b.*\b(video|clip)/],
  ['clean', /nois|traffic|drilling|barking|hiss|\bhum(ming)?\b|\bfans?\b|wind|\broad\b|clean|sweep|recording|audio|sound|\bmic\b|\b(clear|loud|better|muffled)\w*\b.*\bvoice|\bvoice\b.*\b(clear|loud|better|muffled)|isolat.*(voice|vocal|speech)/],
  ['transcribe', /interview|lecture|meeting/],
  [null, /\bvideo\b.*\b(bigger|larger|smaller|background)|\b(upscale|enlarge|compress|background)\b.*\bvideo/],
  [null, /\bsmaller\b/],
  ['upscale', /\bbig|enlarge|upscale|larger|sharp|blur|clearer|resolution|\bres\b|\bresize|\bhd\b|\b4k\b|\bsmall|tiny|pixel|\bprint|poster|blow\b.*\bup\b|zoom|quality|enhanc|improv/],
  [null, /\b(change|replace|swap)\b.*\bbackground (to|with|for) (?!white|black|dark|transparent|plain)/],
  ['cutout', /\btake\b.+\bout of\b.*\b(photo|picture|image)\b|back ?ground|\bbg\b|isolat|\bcut\b|\bcut ?outs?\b|transparent|sticker|\bon (plain )?(white|black)\b|\b(remove|erase|get rid of|take out)\b.*\b(person|people|man|woman|guy|behind)/],
  ['voice', /\bread|voice|speak|\bsay\b|talk|listen|out loud|aloud|speech|george|script|article/],
];
// Other things people type into a chat: [words, answer, whether to show the way to the drawer].
const HELLO = [/^(hi|hiya|hey|hello|yo|good (morning|evening|afternoon))\b/, 'Hello. What needs doing?'];
const SMALL_TALK = [
  HELLO,
  [/\bthank|cheers/, 'Any time.'],
  [/\bfree\b|\bcosts?\b|\bprice|how much|\bpay\b/, 'It’s free.'],
  [/who (made|built|makes|runs|is behind)|\bjustin\b/, 'Justin. You’ll meet him further down.'],
  [/\bsafe\b|priva|\bupload|\bmy (files?|data)\b|\btrain/, 'Your files stay on your device.'],
  [/\bare you\b|\breal\b|\bbots?\b|who is this/, 'This is a demo chat. The tools are real.'],
  [/what( i|’|')?s? (is )?(this|tool ?drawer)|how does (this|it) work/, 'Eleven small AI tools that run on your device. Have a look.', true],
  [/\b(chat ?gpt|claude|cursor|codex|terminal|install|set ?up)\b/, 'Open a drawer under this box for the setup steps.'],
  [/\b(phone|iphone|android|mobile)\b/, 'Most of the tools work on a phone.', true],
  [/\bhelp\b|what can|what do you|what else|\btools?\b/, 'Sound, photos and video. Have a look.', true],
];
const NOTHING = [null, 'There’s nothing in the drawer for that yet.', true];
// Only the kind of file, and no word about what should happen to it.
const KINDS = [
  [/video|movie|\bclips?\b|\bfilm/, 'There are four tools for video.', true],
  [/photo|picture|\bpics?\b|image|logo|selfie/, 'There are two tools for photos.', true],
  [/audio|sound|\bsongs?\b|music|podcast|recording/, 'There are five tools for sound.', true],
];
const BARE = /^(((my|an?|this|these|the|some|with|i have|help with)\s+)*)(videos?|photos?|pictures?|pics?|images?|audio|sounds?)[.?! ]*$/;

// Returns { tool, says, more }. tool is null when nothing in the drawer fits. nameOf: the name of a tool.
export const answer = (typed, nameOf) => {
  const text = typed.toLowerCase().replaceAll('’', '\''), fits = row => row[0].test(text), kind = KINDS.find(fits);
  const hit = BARE.test(text) || (fits(HELLO) && text.split(' ').length < 3) ? null : MEANS.find(([, words]) => words.test(text));
  if (hit?.[0]) return { tool: hit[0], says: `That sounds like ${nameOf(hit[0])}.`, more: false };
  // The kind of file is a hint, but not for something that can't be done with it.
  const [, says, more = false] = (BARE.test(text) && kind) || SMALL_TALK.find(fits) || (!hit && kind) || NOTHING;
  return { tool: null, says, more };
};
