// What each tool's job sounds like, for find_tool (src/worker/find-tool-search.js).
//
// The keyword index in src/worker/catalog.js matches the words a tool uses
// about itself. Agents and people describe the same job with other words:
// the input they have ("a .m4a", "screen grabs"), the result they want ("an
// .srt", "something I can Ctrl+F"), trade jargon ("diarize", "packshot",
// "bid leveling") or a typo. This module turns a request into a few general
// facts about it and scores each tool on the facts that point to its job.
//
// Rules for editing:
// - Add vocabulary, not sentences. A term belongs here when it names an
//   input, a result or an action that would mean the same job in any request.
// - A term that fits several tools goes in a shared fact, and each tool
//   weighs the combination that is specific to it.
// - Run node tests/discovery-bench.mjs on every set. See docs/search-measurement.md
//   for which sets are for tuning and which are sealed.
//
// Plain module apart from the extra unsupported-job rules it hands to find_tool.
export { moreBoundaryRules as boundaryRules } from "./search-boundary-more.js";

// Distinctive words people misspell. A query word one edit away from one of
// these, and not itself a known word, is read as the term. Short words are
// left alone because a one-letter change there is usually a different word.
const typoTargets = [
  "transcribe", "transcript", "transcription", "background", "subtitles", "subtitle", "captions", "receipts",
  "receipt", "spreadsheet", "recording", "coloring", "colouring", "attention", "heatmap", "handwriting",
  "handwritten", "duplicate", "duplicates", "contacts", "screenshot", "screenshots", "applause", "laughter",
  "audiobook", "youtube", "whiteboard", "upscale", "estimates", "contractor", "summarize", "fillable",
  "multiple", "different", "several", "searchable", "scanned", "extract", "picture", "pictures", "graphs",
  "figures", "conversation", "relevant", "proposal", "compare", "versions", "diarization", "speakers",
  "separate", "evidence", "product", "dumpling", "animation", "sticker", "feedback", "address", "gesture",
  "statement", "pseudonymize", "pseudonymise", "anonymize", "narration", "generate", "voiceover", "podcast",
  "spanish", "english", "translate", "straighten", "profanity", "chapters", "transparent", "categorize",
  "brainstorm", "document", "documents", "silences", "redact", "quote", "object", "photos", "images", "video",
  "audio", "tables", "faces", "client", "survey", "remove", "speech",
];

// Real words one edit from a target, checked against a word list. Never
// "correct" these. Inflections of one stem ("changed", "changes") are left
// alone by sameStem below.
const realWords = new Set([
  "abject", "audit", "summaries", "conversion", "difference", "differences", "recurring", "reporting", "translator", "translators", "cables", "captious", "chanters", "charters", "chatters", "clint", "compart", "contact",
  "contactor", "contract", "contracts", "daughter", "dumping", "extrait", "fables", "faced", "facet", "facts",
  "fades", "fakes", "fames", "fares", "fates", "fazes", "gables", "grapes", "laces", "laugher", "maces",
  "multiplex", "multiply", "paces", "photon", "produce", "quite", "quota", "races", "react", "sables",
  "scanner", "sneakers", "spanned", "straighter", "tablet", "tablets", "tales", "remote", "remover", "removed",
]);

const suffixes = ["", "s", "es", "d", "ed", "ing", "er", "ers", "e"];
function sameStem(a, b) {
  for (const x of suffixes) {
    if (!a.endsWith(x)) continue;
    const stemA = a.slice(0, a.length - x.length);
    for (const y of suffixes) if (b.endsWith(y) && stemA === b.slice(0, b.length - y.length) && stemA.length >= 3) return true;
  }
  return false;
}

function editDistanceAtMost1(a, b) {
  if (a === b) return true;
  const la = a.length, lb = b.length;
  if (Math.abs(la - lb) > 1) return false;
  let i = 0;
  while (i < la && i < lb && a[i] === b[i]) i++;
  if (la === lb) {
    // Substitution, or two neighbours swapped.
    if (a.slice(i + 1) === b.slice(i + 1)) return true;
    return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2);
  }
  return la > lb ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

function editDistanceAtMost2(a, b) {
  if (Math.abs(a.length - b.length) > 2) return false;
  // Small strings: plain dynamic programming with an early exit.
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      best = Math.min(best, row[j]);
    }
    if (best > 2) return false;
    prev = row;
  }
  return prev[b.length] <= 2;
}

const typoSet = new Set(typoTargets);
const typoMemo = new Map();

/** The intended key term for a misspelled word, or the word itself. */
export function correctWord(word) {
  if (word.length < 5 || typoSet.has(word) || realWords.has(word) || /\d/.test(word)) return word;
  const memo = typoMemo.get(word);
  if (memo !== undefined) return memo;
  let found = word;
  for (const target of typoTargets) {
    if (target[0] !== word[0] && target[1] !== word[1]) continue;
    // A dropped final "e" ("youtub") is a typo, not an inflection.
    if (target === word + "e") { found = target; break; }
    if (sameStem(word, target)) break;
    if (editDistanceAtMost1(word, target) || (word.length >= 9 && target.length >= 9 && editDistanceAtMost2(word, target))) {
      found = target;
      break;
    }
  }
  if (typoMemo.size < 2000) typoMemo.set(word, found);
  return found;
}

/** Lowercase words with file names split from their extensions and typos read as key terms. */
export function normalizeRequest(query) {
  return " " + String(query ?? "")
    .slice(0, 512)
    .toLowerCase()
    .replace(/\.([a-z0-9]{2,5})\b/g, " $1")
    // "who's" and "doesn't" become "who s" and "doesn t", as the patterns below expect.
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean)
    .map(correctWord)
    .join(" ") + " ";
}

const re = (source) => new RegExp(String.raw`\b(?:${source})\b`);

// General facts about a request. Each is one regular expression over the normalized words.
const facts = {
  // Inputs
  audio: re(String.raw`audio|recordings?|recorded|voice ?(?:memos?|notes?|mails?)|mic|microphone|podcasts?|episodes?|interviews?|(?:phone |sales |video |conference )?calls?|meetings?|lectures?|sermons?|webinars?|standups?|town ?halls?|mp3|m4a|wav|ogg|flac|aac|opus|tapes?|dialogue|spoken|narration track|dialogue track|vo track|voice track|sound ?bites?|soundtracks?`),
  video: re(String.raw`videos?|mp4|mov|webm|mkv|m4v|footage|films?|movies?|vlogs?|clips?|reels?|shorts?|screen recordings?|youtube`),
  image: re(String.raw`photos?|photographs?|photographed|pictures?|pics?|images?|imgs?|jpe?g|png|webp|heic|snapshots?|shots?|selfies?|headshots?|portraits?|stills?|camera roll|thumbnails?`),
  doc: re(String.raw`pdfs?|documents?|docs?|docx|scans?|scanned|printed|packet|pages?|letters?|contracts?|reports?|papers?|handouts?|manuals?|files?|txt|markdown|md`),
  screenshot: re(String.raw`screenshots?|screenshotted|screen ?shots?|screen ?grabs?|screen ?caps?|screencaps?|screen captures?|captures|picture of (?:my|the) screen|screens`),
  textIn: re(String.raw`text|script|draft|paragraphs?|sentences?|lines?|copy|words|message|greeting|toast|intro|essay|article|blog post|story|announcement`),
  // Results
  wantText: re(String.raw`text|txt|transcripts?|written|writing|typed|type (?:up|out)|words|plain text|notes|minutes|readable|editable text|paragraphs|document`),
  wantTimed: re(String.raw`srt|vtt|webvtt|subtitles?|subs|captions?|closed captions|cc|cues?|timed text|on screen text|words on (?:the )?screen|burn(?:ed)? in|hardcoded?|open captions`),
  wantTable: re(String.raw`csv|spreadsheet|excel|xlsx|rows|into (?:\w+ )?row|columns?|cells|ledger|grid|tabular|(?:printed|price|data|schedule|scanned|photographed) table|table (?:of|in|from) (?:a |the |this |my )?(?:photo|picture|scan|pdf|screenshot|image|textbook|report)|tables? (?:in)?to (?:a )?(?:csv|rows|excel|spreadsheet)`),
};

// Signals that name a more specific job. A general tool loses points when a
// more specific sibling's signal is present, so "Spanish SRT to English" goes
// to Translate Subtitles before Caption, and "with context as proof" to Clip
// the Proof before Clip.
const signal = {
  spanish: String.raw`spanish|espanol|es to en|es en|es (?:srt|vtt|subtitles?|subs|captions?|cues)|(?:srt|vtt|subtitles?|subs|captions?|cues) (?:\w+ ){0,3}(?:in)?to english|translat\w*|locali[sz]\w*`,
  proof: String.raw`proof|prove|evidence|context|surrounding|before and after|(?:audio|seconds?|context|bit) around (?:it|the quote)|either side|lead in|pre ?roll|post ?roll|out of context|leading (?:up )?(?:in)?to it|time ?code|time noted|admission|(?:audio|sound) around (?:his|her|their|the|that) \w+|(?:with|note|noting|log) the (?:time|timestamp)|admits?|admitted|complaint|verification|promis\w*|timecode|for the record|on record`,
  faces: String.raw`faces?|heads|bystanders|strangers|crowd|kids faces|unrecogni[sz]able`,
  aliases: String.raw`pseudonym\w*|alias\w*|fake (?:names?|ones)|made up (?:names?|ones)|stand ins?|placeholders?|participant codes|real names|de ?identif\w*|consistent\w*|reversible|restore (?:key|them|the names|names)|undo it|key to (?:undo|restore)|(?:separate |a )key (?:so|to)|keep a key|anonymous (?:text )?cop(?:y|ies)|who s who`,
  bug: String.raw`bug|bugs|defect|glitch|crash\w*|repro\w*|steps to reproduce|help ?desk|tech support|customer service|support (?:request|ticket|case)|issue (?:report|writeup|write up)|problem report|went wrong|expected vs actual`,
  searchablePdf: String.raw`searchable|ctrl f|full text|text layer|ocr layer|one pdf|single pdf|(?:combine|merge|bundle)\w* (?:\w+ ){0,4}(?:pdf|file|document)|(?:in)?to (?:a |one )pdf|pdf (?:\w+ ){0,2}(?:i|we) can (?:copy|search|select|highlight)|highlight and copy|(?:scans?|images?|photos?|pictures?|pages?) (?:in)?to (?:a |one )?pdf|(?:one|single) file (?:\w+ ){0,3}(?:search|find (?:\w+ )?words)|find words in|(?:select|highlight) and copy|(?:keeping|keep|leave|leaving) it (?:as )?a pdf|sandwich|invisible (?:ocr|text)|hidden text|text under (?:the )?image|without changing how (?:the )?pages? look|ctrl f`,
  handwritten: String.raw`handwrit\w*|hand writ\w*|written by hand|pen (?:notes|line|writing)|written in (?:pen|ink)|jotted (?:\w+ ){0,5}(?:on|in) (?:a |an |the |my )?(?:\w+ )?(?:pad|notepad|notebook|note|card|napkin|paper|sticky)|cursive|scribbl\w*|scrawl\w*|pen written|htr|icr`,
  findShot: String.raw`which of (?:my|these|the) (?:\w+ ){0,3}(?:screenshots|screen ?grabs|screen ?caps|captures)|(?:across|among|through|in) (?:\w+ ){0,3}(?:screenshots|screen ?grabs|screen captures)|(?:i|we) screenshotted|(?:only |just )?remember (?:\w+ ){0,3}(?:said|says|had|mentioned|showed)|which (?:of (?:my|these) )?(?:screenshot|screen ?grab|screen ?cap|capture|image|picture|photo)s?|find (?:\w+ ){0,3}screenshots?|search (?:\w+ ){0,3}(?:screenshots|screen captures|screen grabs)|camera roll|somewhere in my|dig (?:it )?(?:out|up)`,
  speakers: String.raw`diari[sz]\w*|speakers|(?<!the |a |no |without )speaker|without my questions|drop my questions|(?:all|just|only) (?:his|her|their) (?:parts|lines|answers|side)|everything (?:the |my )?(?:caller|customer|guest|interviewee|host|agent|interviewer|receptionist|patient|other person|candidate) (?:says|said)|who (?:said|spoke|talks|is talking|s talking|is speaking)|two (?:people|voices|person)|tell apart|my side|their side|one side|other person|interviewer|versus themselves|who s talking|who is talking|talking when|host and guest|guest turns|not my questions|which parts are (?:mine|me)|(?:caller|customer|guest|interviewee|host) s side|(?:my|her|his|their) side of|(?:keep|only want|want only|keep only) (?:\w+ ){0,3}(?:her|his|their|my) (?:answers|side|parts|lines)|only (?:want |keep )?(?:the |my |their )?(?:customer|guest|interviewee|host|agent|caller|interviewer) s?(?:transcript|side|lines|parts|answers)?`,
  // Looking for where a sound happens, not removing it.
  soundEvent: String.raw`(?:find|search|locate|detect|list|mark|spot|where|which|when|parts with|moments? (?:with|of)) (?:\w+ ){0,8}(?:applause|laugh\w*|cheer\w*|crowd|clapp\w*|bark\w*|doorbell|siren|music|horn|alarm)`,
  fillers: String.raw`filler|fillers|ums?|uhs?|you knows?|false starts?|restarts?|stumbl\w*|stutter\w*|flub\w*|fumbl\w*|tangent|ripple delete|paper edit|text based edit\w*|edit (?:\w+ ){0,3}like a (?:text )?document`,
  // One object picked out of a photo that holds several things.
  oneObject: (() => {
    const pick = String.raw`(?:just|only|one|single|isolate|select) (?:the |my |a |that )?(?:\w+ )?\w+|\w+ (?:by itself|on its own|alone)`;
    const clutter = String.raw`busy|cluttered|crowded|lots of|full of|several|many|multiple|shelf|desk|table|tray|closet|counter|(?:group|family|party|team|class) (?:photo|shot|picture|pic)|place setting|bouquet|arrangement|lineup|display|(?:two|three|four|five|six|a few|a dozen|dozens of|bunch of) (?:other )?(?:\w+ )?(?:bags|items|things|objects|toys|papers|people|cups|mugs|shoes|sneakers|bottles|plants|pets|animals|tools|products)|other (?:items|things|objects|people|stuff)|everything else|whole|pile`;
    return String.raw`(?:${pick}).*\b(?:${clutter})|(?:${clutter}).*\b(?:${pick})|the \w+ (?:from|out of) (?:a |the |this |my )?(?:busy|cluttered|crowded|messy) |(?:from|out of|in) (?:this |the |a )?(?:pile|lineup|row|stack|bunch|collection|group|set) of|(?:i|we) point (?:at|to)|leftmost|rightmost|\w+ on the (?:left|right)|(?:middle|second|third|fourth) (?:\w+ )?(?:one|item|bag|shoe|cup|mug|bottle|guitar|boat|bike|toy|cupcake|suitcase|piece|figure|vase|chair|plant|book|candle|jar)|tap\w*|click to|segment\w*|single object|one object|one item|lift\w* (?:\w+ ){0,2}out|onto nothing`;
  })(),
  shop: String.raw`products?|listings?|shop|store|storefront|marketplace|catalog|e ?commerce|packshots?|merchandise|resale|selling`,
  missingReceipts: String.raw`(?:missing|no|without|lack\w*|unmatched|backup) (?:\w+ ){0,2}receipts?|receipts? (?:\w+ ){0,3}(?:missing|statement|card|charges|transactions)|(?:statement|charges|transactions|purchases|card|swipes) (?:\w+ ){0,6}receipts?|unreceipted|unsubstantiated|undocumented|reconcil\w*|proof of (?:payment|purchase)|can t (?:i )?(?:prove|back up)|prove (?:\w+ ){0,2}with a receipt|(?:don t|doesn t|do not) have (?:a |any )?(?:\w+ )?(?:slip|receipt)s?|bank bill|pair\w* (?:\w+ ){0,3}receipts?|have receipts`,
  dupes: String.raw`(?:everyone|contacts?|people|entries|details|names|records|rows) (?:\w+ ){0,3}twice|dedup\w*|de dup\w*|duplicates?|dupes|double entries|(?:only )?(?:appears|shows up|listed) once|(?:appear|listed) (?:twice|more than once)|repeats|repeated (?:people|entries|contacts|names)|listed (?:\w+ ){0,3}times|same (?:people|person|email)|consolidat\w*`,
  survey: String.raw`surveys?|feedback|customers?|reviews|(?:course )?evaluations?|questionnaires?|complain\w*|nps|verbatims|respondents|voice of (?:the )?customer|form answers|feedback form|poll|support chat`,
  multiDoc: String.raw`multiple|several|various|(?:different|three|four|five|two) (?:files|documents|docs|pdfs|articles|sources|reports|papers|handouts|manuals|sections|parts)|across (?:\w+ ){0,2}(?:files|documents|docs|pdfs|sources)|back to back|in order|in sequence|in a row|one after (?:the )?other|from one (?:file|pdf|document|doc|book|report)|(?:from|of) each (?:of (?:these|the|my) )?(?:\w+ )?(?:books|files|documents|docs|pdfs|papers|reports|articles|handouts)|parts of each|followed by|(?:that|the) other one|queue|playlist|run sheet|rundown|sections from|then (?:the )?(?:conclusion|section|chapter|pages?)`,
  long: String.raw`audiobooks?|chapters?|ebook|novel|manuscript|thesis|whitepaper|textbook|handbook|\d+ pages?|\d+ page`,
  longish: String.raw`book|long|lengthy|whole|entire|report|article|essay|blog post|paper`,
  estimates: String.raw`estimates?|quotes from|bids?|bidding|tenders?|contractors?|builders|plumbers?|mechanics?|roofers?|caterers?|landscapers|movers|moving company|subcontractors?|submittals`,
  clientNames: String.raw`(?:wrong|old|previous|leftover|stale|other|another|last|intended|different) (?:\w+ ){0,2}(?:client|customer|company|business|brand|account|employer|firm|recipient|organi[sz]ation|agency|vendor|partner)s?|(?:client|company|organi[sz]ation|business) names?`,
};

// Scores: how strongly each fact or phrase points at one tool.
// [pattern, weight]. A pattern is a regular expression source, a fact name or
// a signal name. Negative weights only reorder tools that already match.
const terms = {
  // A source and a destination identify the conversion even when the
  // request also mentions unrelated tools. Keep the direction explicit.
  voice: [
    [String.raw`(?:narrate|narrating) (?:\w+ ){0,3}(?:script|draft|text)|(?:narrat\w*|voice track|voice ?over) (?:\w+ ){0,4}from (?:\w+ ){0,2}(?:script|draft|text)|(?:script|draft|text) (?:\w+ ){0,3}(?:into|as|to) (?:\w+ ){0,2}(?:narration|voice track)|(?:wav|file) of (?:\w+ ){0,2}(?:saying|reading)`, 22],
    [String.raw`spoken narration|read (?:\w+ ){1,4}to me|audio version of (?:\w+ ){0,3}(?:instructions|script|message|announcement)`, 10],
    [String.raw`tts|text to (?:speech|audio|voice)|voice ?over|voice ?overs|scratch vo|temp (?:vo|narration)|vo|speech synthesis|synthes\w+|computer voice|robot\w* voice|ai voice|ivr|phone greeting|greeting|voicemail greeting`, 10],
    [String.raw`read (?:\w+ ){0,6}(?:aloud|out loud|out|back to me|slowly)|say (?:this|it|these|that|the words|hello|welcome)|(?:wav|mp3|recording|audio|file|clip) of (?:someone |a voice )?saying|spoken (?:recording|version|audio|greeting)|into (?:a )?(?:spoken|audio) (?:recording|file|version)|phone line|voicemail greeting|hear how (?:it|this|my \w+) (?:\w+ )?sounds?|sounds? spoken|make (?:\w+ ){0,3}(?:say|talk|speak)|speak (?:this|it|these|my|the)|spoken version|out loud|aloud|talk out loud|hear (?:how|what) (?:it|this|my)|in a (?:warm|deep|calm|different|friendly|british|american) voice|different voices?|pick a voice|choose a voice|into a wav|wav of|someone (?:saying|reading)|(?:have|let) a voice|read (?:them|it|this|these) to me|(?:in)?to speech|as speech|generate (?:\w+ ){0,2}(?:speech|voice|narration)|(?:hear|listen to) (?:this|my|the|a) (?:\w+ )?(?:message|line|sentence|paragraph|intro|greeting|text|toast|reminder|draft|email|reply|script)`, 8],
    [String.raw`paste|pasted|couple of lines|few lines|this (?:message|reminder|line|sentence|paragraph|text)|welcome message|listen|hear`, 4],
    [String.raw`(?:record|save|turn|make|read) (?:this|these|the|my) (?:\w+ )?(?:announcement|text|script|line|sentence|paragraph|message|greeting|toast|intro|words|quote|haiku|poem|rhyme) (?:as|into|to) (?:an? )?(?:wav|mp3|audio|voice ?over)|\d+ ?(?:second|sec|word)s? (?:\w+ )?(?:ad|promo|script|intro|greeting|message|announcement|spot|jingle|voiceover|vo)|radio ad|ad copy|(?:short|quick|brief) narration|narrat\w* (?:of )?(?:this|my|the|a) (?:\w+ )?(?:line|sentence|intro|greeting|message|announcement|paragraph|toast)|(?:wav|mp3|audio(?: file| clip)?|recording) (?:of|from|saying) (?:this|my|the) (?:\w+ )?(?:announcement|text|script|line|sentence|paragraph|message|greeting|toast|intro|words|quote)|(?:paragraph|sentences?|text|lines|words|script|message) (?:i|we) (?:just )?(?:typed|wrote|pasted)|(?<!voice )(?:notes?|text|script|draft|list|message) (?:\w+ ){0,2}(?:in)?to (?:an? )?(?:mp3|wav|audio|speech|voice ?over)`, 8],
    ["long", -4], ["longish", -2], ["multiDoc", -4], ["wantTimed", -6], [String.raw`voicemail(?! greeting)|instead of (?:playing|listening)|accidentally (?:read|said|say|mention)\w*|(?:make|keep) (?:that|this|the) (?:bit|part) silent`, -8],
  ],
  transcribe: [
    [String.raw`(?:words|wording|text) (?:from|of) (?:\w+ ){0,3}(?:recording|mp3|wav|m4a|audio|speech|dialogue)|(?:speech|dialogue|recording|audio|mp3|wav|m4a) (?:\w+ ){0,6}(?:as|into|to) (?:\w+ ){0,2}(?:document|txt|text|writing)|(?:speak|talk|dictat\w*) (?:\w+ ){0,9}(?:save|copy|export) (?:\w+ ){0,2}(?:words|text)`, 14],
    [String.raw`(?:audio|dialogue|voicemail|speech) (?:\w+ ){0,5}in writing|spoken (?:\w+ ){0,2}list|(?:what|everything) (?:he|she|they) said`, 9],
    [String.raw`transcribe|transcript|transcription|transcribed|speech to text|stt|(?:audio|recording|speech|voice|memo) (?:\w+ ){0,2}(?:in)?to words|(?:speak|say|talk|dictate) (?:\w+ ){0,4}(?:get (?:it|them) )?(?:as|into|to) text|speech recognition|asr|dictat\w*|talk to type|voice typing|record (?:myself|me) (?:talking|speaking)|(?:talk|speak|talking|speaking) into the mic`, 10],
    [String.raw`(?:write|type|jot) (?:\w+ ){0,3}(?:down|up|out)|written (?:down|out|up)|typed (?:up|out)|written (?:notes|record|version|copy)|(?:whole|entire|full) (?:conversation|call|meeting|discussion|thing) (?:as|in|into) (?:text|writing)|(?:text|written|typed) version|timestamped (?:text|notes|version)|meeting notes|minutes|verbatim|word for word|every word|into (?:\w+ )?(?:text|words|writing|paragraphs|document)|to text|as text|what (?:was|is|they|he|she|we|i) (?:said|say|says)|what (?:exactly )?(?:does|did|do) (?:he|she|they|i|we|you|it) say|everything (?:that was )?said|read (?:\w+ ){0,3}(?:voicemail|recording|memo|audio)|instead of (?:playing|listening)`, 6],
    [String.raw`(?:make|get|give me|need|want) (?:\w+ ){0,3}transcript|transcript of|readable transcript`, 4],
    ["speakers", -5], ["fillers", -3], ["handwritten", -10], ["youtube", -8],
    [String.raw`picture|photo|image|screenshot|scan\w*|label|printed|menu|box|sign`, -6],
    [String.raw`shorter (?:audio|file|recording|version)|cross(?:ing)? out|strike (?:out|through)`, -8],
    [String.raw`(?:make|cut|save) a clip|clip (?:from|of)|trim\w*|snip\w*|excerpt|sound ?bites?|listen to (?:it|that|the part)|(?:save|keep|export) (?:\w+ ){0,4}(?:audio|wav|mp3)|as (?:its own|an) audio`, -6],
  ],
  youtube: [[String.raw`youtube|youtu be|yt`, 30], [String.raw`(?:public|online|linked) (?:video|lecture|talk|interview)|video (?:link|url)|(?:this|a|the) (?:video )?link|link(?:ed)? to (?:a |the |an )?(?:\w+ )?(?:video|lecture|talk|interview)|(?:existing|published|posted|uploaded|creator s|auto ?generated) (?:captions|subtitles|transcript)|captions (?:the creator|they) (?:posted|published|uploaded)`, 10], [String.raw`upload (?:it )?to youtube|for (?:my )?youtube|youtube upload`, -24]],
  redact: [[String.raw`unreadable|hide (?:\w+ ){0,3}(?:username|login|code)`, 11],
    [String.raw`redact\w*|black ?(?:out|bars?|boxes?)|blacked out|blackout|block out(?! of)|box out|cover(?:ed|ing)? (?:up )?(?:\w+ ){0,3}(?:names?|numbers?|details|info|emails?|address\w*|signatures?)|(?:names?|numbers?|details|info) (?:\w+ ){0,2}(?:covered|blacked out|hidden)|cross out|censor\w*|mask\w*|hide|hidden|scrub|obscure|flatten\w*|sanitize|remove (?:\w+ ){0,3}(?:address|names?|numbers?|details|info)`, 8],
    [String.raw`ssn|social security|account (?:numbers?|id)|phone numbers?|emails?|address\w*|personal (?:info|information|details)|pii|sensitive|confidential|privileged|tin|date of birth|dob|names?|signatures?|street|apartment`, 5],
    ["faces", -6], ["aliases", -6], ["bug", -8], ["audio", -6], [String.raw`tone|beep\w*|bleep\w*|mute\w*|spoken|out loud`, -8], ["clientNames", -6], [String.raw`across (?:\w+ ){0,2}(?:files|documents|docs|transcripts|notes|folder)`, -5],
  ],
  "clean-audio": [
    [String.raw`(?:improve|enhance|clarify) (?:\w+ ){0,2}(?:sound|clarity|quality) (?:\w+ ){0,4}(?:recording|voice|speech|spoken|dialogue|audio)`, 16],
    [String.raw`denoise|de ?noise|de ?hiss|nr|noise|noisy|hiss\w*|hum|humming|buzz\w*|static|crackl\w*|fuzzy|rumble|echo|reverb|room tone|floor noise|air conditioner|fan|traffic|wind|chatter|background sound`, 9],
    [String.raw`clean(?:er)? (?:up )?(?:the )?(?:audio|sound|recording|voice|speech|dialogue)|clearer|make (?:the )?(?:speech|voice) clear\w*|enhance (?:the )?(?:audio|voice|speech)|hard to hear|less (?:noisy|fuzzy)|(?:shorten|tighten|trim|cut|remove) (?:\w+ ){0,3}(?:pauses|silences?|gaps|dead air)`, 8],
    ["wantText", -3], [String.raw`write down|type (?:up|out)|transcri\w*|every word`, -8],
    ["soundEvent", -8],
  ],
  cutout: [
    [String.raw`(?:remove|erase|delete|drop|lose|cut|take out|strip|get rid of|clear) (?:\w+ ){0,4}(?:background|backdrop|bg|scenery|scene|room|sky)|background (?:remov|eras)\w*|bg (?:remov|eras)\w*|no background|transparent|see through|alpha|knockout|knock out|clipping (?:mask|path)|clip path|cut ?out|isolate (?:the )?(?:main )?subject|main subject|on (?:a |an )?(?:plain|solid|clean|blank|pure|simple) (?:white |black |grey |gray |colou?red )?background|(?:put|place) (?:\w+ ){0,4}(?:on|onto) (?:a )?(?:plain|white|dark|black|new|different|solid)|(?:everything|whatever|what s|stuff|all|anything) behind|subject isolation|foreground matte`, 10],
    [String.raw`sticker|headshot|portrait|profile picture`, 3],
    ["oneObject", -7], [String.raw`(?:white|square|uniform|consistent|same size|matching|batch|all my|every)\b.*\b(?:products?|listings?|shop|store|marketplace|catalog)|(?:products?|listings?|shop|store|marketplace|catalog)\b.*\b(?:white|square|uniform|consistent|same size|matching|batch)|packshots?`, -6], [String.raw`the (?:bit|part|line|sentence|quote|moment) where|says|said`, -8],
  ],
  extract: [[String.raw`transcribe (?:\w+ ){0,5}(?:picture|photo|image|menu|label)|copy (?:\w+ ){0,4}(?:from|off) (?:\w+ ){0,2}(?:screen capture|screenshot|photo)`, 12],
    [String.raw`ocr|optical character|image to text|picture to text|photo to text|screenshot to text|pdf to text|scan to text|copy (?:\w+ ){0,3}(?:text|words|wording|paragraph)|(?:get|pull|grab|extract|read) (?:\w+ ){0,4}(?:text|words|wording|paragraphs)|wording|editable text|plain text|exact (?:text|wording|words)|what it says|type (?:\w+ ){0,2}out|what (?:does|did) (?:\w+ ){0,6}say|retype|digitize text|typed (?:print|paragraphs|words|text)|printed|as text|into text|to text|(?:need|want) (?:\w+ ){0,3}(?:text|wording)|type (?:up|out) (?:\w+ ){0,4}(?:from|off|on|in) (?:the |this |a |my )?(?:picture|photo|image|screenshot|scan|label|box|sign|page|menu|card)`, 8],
    ["searchablePdf", -8], ["handwritten", -8], ["findShot", -8], ["audio", -6],
  ],
  spreadsheet: [
    [String.raw`receipts?|invoices?|line items|ledger|expense report|bookkeep\w*|price (?:list|table)|tabular`, 7],
    [String.raw`slips|totals?|amounts|rows|columns|cells|data entry|key in`, 4],
    ["wantTable", 8], ["missingReceipts", -10], [String.raw`searchable|ctrl f|text layer|find words|(?:select|highlight) and copy`, -8], ["dupes", -10], ["survey", -4], [String.raw`type (?:\w+ ){0,2}out|what (?:does|did) (?:\w+ ){0,6}say`, -6],
  ],
  caption: [
    ["wantTimed", 10],
    [String.raw`words on (?:the )?(?:bottom|screen)|(?:on|at|to) the bottom of (?:\w+ ){0,3}video|in time with (?:my|the|their|his|her) (?:voice|speech|words|narration|talking)|text (?:on|under) (?:my |the )?video|on screen (?:text|words)`, 8],
    [String.raw`synced|sync|timed|timing|accessibility|deaf|hard of hearing|on mute|sound off|muted|read along|karaoke|words on (?:the )?(?:bottom|screen)|bottom of (?:my|the) video`, 4],
    ["spanish", -9],
  ],
  audiobook: [
    ["long", 4], ["longish", 2],
    [String.raw`audio version|into audio|to audio|as (?:an? |one )?(?:\w+ )?audio(?: file)?|audio file (?:of|from)|read (?:\w+ ){0,4}(?:aloud|out loud|to me)|narrat\w*|where i left off|pick up where`, 7],
    [String.raw`listen\w*|hear|spoken|by ear|commute|while (?:i )?(?:cook|drive|run|walk|commute)|on the (?:plane|train|bus)|listen later|(?:break|split) (?:\w+ ){0,2}into (?:\w+ ){0,2}(?:sections|parts|chapters)`, 4],
    ["multiDoc", -6], ["fillers", -8], [String.raw`\d+ ?(?:second|sec|word)s?|radio ad|ad copy|promo`, -8], [String.raw`diagrams?|figures?|charts?|graphs?|tables? as|images`, -6], [String.raw`paste|pasted|couple of lines|few lines|sentence|paragraph|this (?:message|reminder|line)|welcome message`, -5],
  ],
  clip: [
    [String.raw`(?<!\b(?:just|only|save|keep)\b.*)(?:delete|remove|take out|cut out|drop|get rid of) (?:\w+ ){0,3}(?:sentence|part|bit|section|segment|words?|line) where(?!.*\b(?:just|only|save|keep)\b)`, -8],
    [String.raw`(?:take|cut|edit|snip) out (?:\w+ ){0,2}(?:part|bit|section|segment|tangent|rant)|(?:remove|delete|drop|lose) (?:\w+ ){0,3}(?:part|bit|section|segment) where|off topic`, -6],
    [String.raw`clip (?:out|the|a|an|one|it|that|this|from|of|just)|make a clip|save a clip|as a clip|snip\w*|excerpt|sound ?bites?|soundbite|sot|pull quote|(?:just|only) (?:the |that |this )?(?:part|bit|line|sentence|quote|moment|audio|answer)|the (?:part|bit|line|moment|sentence|quote|one) where|(?:cut|trim|grab|save|pull|extract|keep) (?:\w+ ){0,4}(?:quote|line|sentence|part|bit|moment|phrase|answer)|quote|own audio file|as (?:its own|an) audio|as a wav|as (?:a |an )?(?:sound|audio) (?:file|clip|bite)|sound file|segment|portion|short (?:part|piece|bit)|trim\w* (?:\w+ ){0,3}(?:recording|audio|podcast|interview|episode)`, 7],
    ["proof", -6], ["fillers", -4], [String.raw`comparison|compare|bids?|estimates?|scope|inclusions|exclusions`, -6],
  ],
  trace: [[String.raw`colou?ring|colou?r in|to colou?r|colou?r (?:it|them|with)|crayons?|markers|line ?art|line drawings?|outlines?|outline drawing|ink(?:ing)? (?:sketch|outline|pass)|trace|tracing|stencil|activity (?:page|sheet)|printable (?:page|sheet|outline)|fill in`, 10], [String.raw`toy|plush|stuffed|teddy|kids?|son|daughter|child`, 3]],
  erase: [
    [String.raw`(?:everything|whatever|what s|stuff|all|anything) behind|background|backdrop`, -8],
    [String.raw`(?:take|get|lift) (?:the |that |this )?(?:\w+ ){0,2}(?:stain|spot|mark|speck|smudge|blemish|crumb|label|tag|sticker)s? off|paint(?:ed)? (?:\w+ ){0,2}out|clone(?:d)? (?:\w+ )?out|heal(?:ed)? (?:\w+ )?out|spot heal\w*`, 10],
    [String.raw`(?:remove|erase|delete|get rid of|paint (?:\w+ )?out|painted out|brush (?:out|over|away)|take out|clean up|heal out|clone out) (?:\w+ ){0,4}(?:object|thing|distraction|leash|cord|cable|wire|power line|can|bottle|cup|sticker|speck|litter|blemish|trash|bag|backpack|person|sign|fly|smudge|item|crumbs|stains?|spots?|dust|debris|wrapper|graffiti|pole|cone|photobomber|stranger|tourist|car)|inpaint\w*|content aware|healing brush|clone stamp|retouch\w*|blemish|disappear|never there|filled in|fill (?:in )?(?:the )?(?:gap|background|hole)|unwanted|distraction|stray|(?:remove|delete|erase|get rid of) (?:a |the |that |this )?(?:random|small|little|tiny) \w+|(?:sock|soda can|bottle|cup|cord|cable|power line|trash can|leash|litter|speck|wire) (?:\w+ ){0,8}(?:get rid of|remove|erase|gone|disappear)`, 10],
  ],
  compare: [
    [String.raw`diff|what changed|redline|blackline|track changes|compare (?:\w+ ){0,3}(?:versions?|drafts?|revisions?|copies|copy|documents?)|revisions?|drafts?|edits? (?:my|the) \w+ made|old and new|old (?:\w+ ){0,2}(?:with|and|vs|versus) (?:the )?new|revised|v\d|new version|what (?:s|is) different|differences? (?:in|between)|highlight changes|changes? between|changed between|(?:what|which) (?:\w+ ){0,5}changed|what (?:did|has) (?:\w+ ){0,3}change|compared to (?:my |the )?original|tracked changes|what (?:they|he|she) (?:touched|changed|edited)|with edits`, 8],
    [String.raw`changes|changed|differences?|versions?|original|updated|edited`, 4],
    ["estimates", -6],
  ],
  "client-check": [["clientNames", 8], [String.raw`(?:wrote|made|written) (?:it |this )?for originally|mention of (?:the |a )?(?:old|previous|other|original)|(?:one|client|company|customer) i (?:wrote|made) it for`, 8], [String.raw`company names?|organi[sz]ation names?|brand s name|proposal|pitch|statement of work|sow|reused|copy pasted|template|before (?:i )?(?:send|email)\w*|only (?:mentions|names)|names? (?:still )?in`, 5]],
  "fit-thread": [
    ["proof", -6], ["audio", -6],
    [String.raw`chat (?:history|log|export|excerpts?)|(?:this|the|our|my|old|group|long|whole) chat|another (?:assistant|ai|chatbot|model|session)|\d+ characters|conversation|thread|email chain|messages|context (?:window|handoff)|handoff|new (?:chat|session|conversation)|fresh (?:chat|session|conversation)|carry over|token budget|top k`, 8],
    [String.raw`length limit|character (?:limit|budget)|chars|fits?|under \d+|within \d+|relevant`, 4],
  ],
  dumpling: [[String.raw`dumplings?|bao|steamed buns?|potstickers?|gyoza|dim sum|dough\w* (?:character|buddy|guy|friend)|face animation|animat\w* (?:\w+ ){0,2}sticker|selfie (?:\w+ ){0,3}(?:sticker|gif|animat\w*|emoji)|sticker (?:from|of) (?:my )?selfie|animated (?:sticker|emoji|avatar)|animate|gif|face ?(?:mirroring|tracked|tracking)|mimic\w*|copies (?:my|your) (?:face|expression)|like me|cartoon (?:food|character|buddy)|food character|reaction|avatar puppet|my (?:face|expression)|expressions?|wink\w*|smiles?`, 9], [String.raw`selfie|face`, 3]],
  upscale: [
    [String.raw`(?:double|triple|increase) (?:\w+ ){0,2}pixel (?:count|dimensions|width|height)`, 12],
    [String.raw`upscal\w*|upsize|enlarge\w*|bigger|larger|blow (?:it )?up|blown up|higher res\w*|resolution|more pixels|increase (?:\w+ ){0,2}(?:resolution|size)|low res\w*|super ?resolution|pixelated|blocky|resample|enhance (?:\w+ ){0,2}(?:image|photo|picture|resolution|quality)|improve (?:\w+ ){0,2}(?:quality|resolution)|sharpen\w*|unblur`, 8],
    [String.raw`blurry|tiny|small|three times|3x|triple|300|print size|2x|4x`, 4],
    [String.raw`\d+ ?(?:px|pixels?)(?: \w+)? (?:\w+ ){0,4}(?:to|up to|into) \d+ ?(?:px|pixels?)|up to \d+ ?(?:px|pixels?)|(?:triple|double|quadruple|increase|boost) (?:\w+ ){0,3}(?:dimensions|size|resolution)`, 8],
  ],
  cluster: [[String.raw`cluster\w*|group\w*|sort\w*|organi[sz]e\w*|categori[sz]\w*|bucket\w*|bundle|piles|affinity|card sort|arrange|split (?:\w+ ){0,3}into (?:\w+ )?(?:topics|groups|themes|categories|buckets)`, 7], [String.raw`by topic|by subject|topics?|topic groups|themes?|similar|sticky notes?|brainstorm\w*|ideas|notes|comments|suggestions|list`, 3], ["survey", -5]],
  "find-source": [["audio", -6], ["proof", -6], [String.raw`which (?:page|file|pdf|document|paper|one)|what page|point me to|(?:with|and|give me|tell me) the page|page it s on|(?:which|what) (?:document|file|pdf) and page|backs? up each|page (?:number|reference)s?|cite|citations?|pin cite|source|passage|clause|section about|where in|where (?:does|did) (?:it|i|they)|backs? up|supporting|answer (?:to|from|in)|answers|look through|search (?:my|the|these|across|inside)|find where|mentions|across (?:my|the|these)`, 7]],
  "private-copy": [["aliases", 9], [String.raw`across (?:\w+ ){0,2}(?:files|documents|docs|transcripts|notes|folder)|(?:several|multiple|many|all (?:my|the|these)) (?:files|documents|docs|transcripts)`, 6], [String.raw`swap (?:out )?(?:\w+ ){0,3}(?:names|details)|replace (?:\w+ ){0,3}names|anonymi[sz]\w*`, 5], [String.raw`across|multiple|several|files|documents|folder|transcripts`, 3]],
  "clip-proof": [[String.raw`(?:sentence|line|question|reply|exchange)s? (?:\w+ ){0,4}before and after|question (?:\w+ ){0,5}(?:reply|answer)`, 10], ["proof", 8], ["screenshot", -8], [String.raw`notes|minutes|transcript|written|write`, -5], [String.raw`quote|said|says|clip|moment|part|bit|line|statement`, 3], [String.raw`timestamp(?:ed)?|timecode|exact (?:time|moment)|dispute|hr complaint`, 3]],
  "missing-receipts": [["missingReceipts", 10], [String.raw`missing|without|unmatched|transactions|charges|purchases|expenses|receipts?`, 3]],
  "blur-faces": [["faces", 7], [String.raw`blur\w*|pixelat\w*|fuzz\w*|obscure|anonymi[sz]\w*|hide|mask\w*|unblurred|recogni[sz]\w*|identit\w*|people|kids|children|students|minors|attendees|everyone`, 5]],
  "support-ticket": [["bug", 9], [String.raw`report|ticket|steps|step by step|write ?up|vendor|developers|dev team|qa|backlog|explain|error|problem|issue|failure|login`, 4], ["screenshot", 3]],
  "compare-estimates": [["estimates", 7], [String.raw`old|new one|revised|revision|updated|previous version|versions?`, -6], [String.raw`(?:line up|compare|side by side) (?:\w+ ){0,3}(?:quotes|prices|offers|proposals)|(?:quotes|prices|offers|proposals) (?:\w+ ){0,3}side by side|repair prices|price offers?|(?:covers?|includ\w*|offers?) different (?:things|items|work|services|scope)|each (?:proposal|quote|bid|offer|estimate)|(?:missing|leave out|left out|leaves out|forgot|includ\w*|exclud\w*|omit\w*) (?:\w+ ){0,4}(?:others?|each)|quotes (?:we|i) (?:got|received)|(?:between|across) (?:the |these )?(?:\w+ )?(?:quotes|bids|offers)|differ between`, 8], [String.raw`quotes|proposals|offers|vendors?|left out|leave out|leaves out|missing|omit\w*|exclud\w*|includ\w*|inclusions|exclusions|doesn t cover|not covered|scope|line items|side by side|line up|hidden costs|leveling|repair prices|prices`, 5]],
  "speaker-turns": [[String.raw`(?:time ranges?|timestamps?) (?:\w+ ){0,4}(?:participant|person|speaker)|(?:hear|keep|save) (?:only|just) (?:the )?(?:caller|guest|interviewer|host)`, 11], ["speakers", 10], [String.raw`no speaker|without speaker|speaker attribution|(?:no|without) (?:speaker )?labels`, -10], ["wantTimed", -6], [String.raw`voices|speaker turns|guest|host b|co host|witness|separate|split (?:up )?(?:the )?(?:voices|speakers|conversation)|label|keep (?:just|only) (?:the )?(?:guest|my|their)`, 4]],
  "product-photos": [["shop", 5], [String.raw`white|square\w*|uniform|consistent|same size|match\w*|center\w*|1 1|1200|items|sell`, 5], [String.raw`portrait|headshot|selfie|profile (?:pic|picture|photo)|linkedin|passport|resume|cv|job application|(?:only |just )?one (?:pic|photo|image|shot|picture)|single (?:pic|photo|image|shot|picture)|not a batch`, -6]],
  "searchable-pdf": [["searchablePdf", 10], [String.raw`selectable|copy from|search inside|merge\w*|combine\w*|scans|scanned pages`, 3]],
  bleep: [[String.raw`bleep\w*|beep (?:out|over)|beeped|(?:with|over|under) a (?:tone|beep)|tone over|(?:make|keep) (?:that|this|the|those) (?:bit|part|word|words|number|name)s? (?:silent|quiet|muted|inaudible)|everything else in sync|(?:word|audio) masking|mask (?:\w+ ){0,2}(?:words?|audio)|no ripple|curse|cuss|swear\w*|profanit\w*|bad language|explicit|expletives?|naughty|rude|radio edit|mut(?:e|ed|ing)|silence (?:\w+ ){0,3}(?:words?|name|address|number|where)|blank\w* out|in place|keep (?:the )?(?:timing|length|runtime|duration)|without changing (?:\w+ ){0,2}length|same length|censor\w*|mask (?:\w+ ){0,2}spoken|spoken (?:\w+ ){0,2}(?:details|names?|numbers?|words)`, 9]],
  "clean-contacts": [["dupes", 9], [String.raw`contacts?|address (?:book|list)|mailing list|subscribers|members?|guest list|crm|leads|customers|clients|phone list|records|merge|combine|people`, 5]],
  feedback: [[String.raw`(?:reviews?|complaints?|comments?|feedback|replies|responses|survey) (?:\w+ ){0,10}(?:verbatim|quot\w*|wording|paraphras\w*|recurring)|(?:verbatim|quot\w*|recurring) (?:\w+ ){0,8}(?:reviews?|complaints?|comments?|feedback|replies|responses|survey)`, 10], ["survey", 7], [String.raw`how many (?:people )?(?:said|mentioned)|what (?:people|customers|attendees|respondents|users|students) (?:said|say|wrote|mentioned)|post event form|form (?:answers|responses|replies)`, 7], [String.raw`feedback|responses|replies|comments|open ended|what (?:people|customers) (?:said|say|are saying|care)|themes?|thematic|recurring|coding|code|counts?|how many|quotes|examples`, 5]],
  "translate-subtitles": [["spanish", 10], ["wantTimed", 5]],
  "edit-audio": [[String.raw`(?:trim|delete|remove|cut) (?:\w+ ){0,3}(?:words|sentences?|aside|phrase)|corrected myself|(?:delete|cut|select|remove) (?:\w+ ){0,6}transcript`, 12], ["fillers", 10], [String.raw`(?:delete|remove|take out|cut out|drop|get rid of) (?:\w+ ){0,3}(?:sentence|part|bit|section|segment|words?|line) where`, 10], [String.raw`no ripple|without ripple|keep (?:the )?(?:timing|length|runtime|duration)|same length|in place`, -8], [String.raw`shorter (?:audio|file|recording|version)`, 8], [String.raw`(?:take|cut|edit|snip) out (?:\w+ ){0,2}(?:part|bit|section|segment|tangent|rant)|(?:remove|delete|drop|lose) (?:\w+ ){0,3}(?:part|bit|section|segment) where|off topic|tangents?`, 9], [String.raw`(?:make|get|need|want|give me) (?:\w+ ){0,3}transcript|transcript of`, -8], [String.raw`ramble\w*|mistakes|repeated|strike (?:out )?|cross\w* out|by transcript|from the (?:text|transcript)|tighter|shorter|delete (?:a |the )?sentence|cut (?:\w+ ){0,3}(?:sentence|words)|take out the sentence|wrong date|cut (?:them|words|it) (?:\w+ ){0,3}from|(?:tap|pick|select) (?:\w+ ){0,2}words`, 6]],
  "fill-forms": [[String.raw`forms?|fillable|fields|boxes|paperwork|applications?|intake|enrollment|registration|onboarding|acroform|autofill|auto fill|populate|retyp\w*|type (?:\w+ ){0,2}once|enter\w* (?:\w+ ){0,3}once|one time|keep (?:entering|typing|retyping)|same (?:\w+ )?(?:info|answers|details|name)`, 7]],
  "find-screenshot": [["findShot", 9], [String.raw`screenshotted|remember (?:\w+ ){0,3}(?:said|says|had|mentioned|showed)`, 6], [String.raw`grep|recall|remember\w*|pile of|hundreds|folder of|had the|with the|contains?|mentions?|says?`, 4], ["screenshot", 5]],
  handwriting: [[String.raw`by hand|penned|longhand|cursive|hand written|notebook|scribbl\w*`, 10], ["handwritten", 12], [String.raw`messy (?:note|writing)|(?:sticky note|notepad|napkin|journal page)|line of (?:\w+ )?(?:manuscript|writing)|(?:i|we) wrote (?:\w+ ){0,5}on (?:a |my |the )?(?:sticky note|note|card|napkin)`, 8], [String.raw`pen|jotted|penmanship|decipher|make out|note`, 4]],
  "listening-queue": [["multiDoc", 10], [String.raw`entire|whole (?:pdf|book|ebook|manual|report|document|novel|thing)|this (?:entire|whole)`, -8], [String.raw`(?:conclusions|introductions|intros|abstracts|summaries|sections|chapters|methods sections) (?:from|of|in) (?:these|several|the|my|both|all|each|different|multiple) `, 9], [String.raw`which (?:one|page|file|pdf|document|of them)|what page|where (?:in|does|is)|cites?|covers?`, -8], [String.raw`of one (?:pdf|file|document|report) and|of another|reading list|(?:several|multiple|different) sources`, 8], [String.raw`files|documents|docs|pdfs|articles|sources|handouts|manuals|papers|reports|exhibit files|snippets|passages|excerpts`, 2], [String.raw`listen|hear|read (?:\w+ ){0,3}(?:aloud|out)|narrat\w*|audio|tts|playback|play`, 3]],
  "find-sound": [[String.raw`crying|screams?|siren\w*|ringtone|alarm|fireworks|shatter\w*|car horn|explosion`, 10], [String.raw`applause|clapp\w*|clap|laugh\w*|cheer\w*|music|doorbell|siren|barking|bark|dog barking|crowd|sound events?|non speech|sfx|sound effects?|reaction cues|audience|(?:find|list|detect|locate|which) (?:\w+ ){0,3}sounds|sounds in|music (?:stings?|stingers?|cues?|bumpers?|beds?)|stingers?|birds? (?:calls?|songs?)|thunder\w*|bells?|chimes?|whistles?|gunshots?|door (?:slams?|knocks?)|knocks?|footsteps|coughs?|sneez\w*`, 9], ["soundEvent", 6]],
  attention: [[String.raw`heat ?maps?|saliency|salien\w*|attention|eye\w*|look (?:at )?first|notice\w*|stand(?:s)? out|pops?|draws? (?:the )?(?:eye|focus|attention)|grabs? (?:the )?(?:eye|attention)|focus|fixation|glance|visual hierarchy|gaze|catch(?:es)? (?:the |my |your |people s )?eye|eye ?catching|seen first|stands out`, 9]],
  charts: [[String.raw`charts?|graphs?|figures?|diagrams?|exhibits|schedules|illustrations|plots?|pie|bar charts?|tables as images|as (?:images|pictures|pngs|png)|standalone images|images from`, 8]],
  grab: [["oneObject", 10], [String.raw`pull (?:the |a |one |my )?\w+ out of (?:a |the |my |this )?(?:\w+ )?(?:photo|picture|image|shot)`, 8], [String.raw`transparent|alpha|cut ?out|isolate|sticker|png`, 3]],
  whiteboard: [[String.raw`white ?boards?|dry erase|marker board|(?:class(?:room)?|meeting|brainstorm|planning|team|school|kanban) board|board (?:photo|picture|pic|snapshot|image|notes)|photo of (?:the|our|my) board|chalkboard|flip ?chart|straighten\w*|skew\w*|deskew|keystone|perspective|squared? up|crooked|tilted|slanted|at an angle|glare|shadows?|four corners`, 8]],
  takes: [[String.raw`takes|(?:best|good|keeper|approved|marked) takes?|thumbs? ?up|thumb|gesture\w*|hand signals?|keepers?|circle takes|approved|attempts|tries|in and out|in out points|good ones|best ones|signal\w*`, 9]],
  "depth-pop": [[String.raw`three dimensional|selective focus|out of focus|focus shift|shift (?:the )?focus|(?:tilt|tip|rock|wobble)\w* (?:\w+ ){0,4}(?:photo|picture|image)|(?:photo|picture|snapshot) (?:\w+ ){0,6}(?:tilt|tip|rock|wobble)\w*`, 10],
    [String.raw`3d (?:tilt\w*|parallax|photo|pop|depth|spatial|wiggle\w*|wobble|effect|clip|view|orbit|perspective|lenticular)|parallax|depth map|depth of field|bokeh|portrait (?:mode )?blur|rack focus|tap to (?:re)?focus|blur (?:out )?the (?:cluttered )?(?:room|background|backdrop|scenery) behind|displacement (?:depth )?map|monocular depth`, 11],
    [String.raw`3d|depth|spatial|tilt\w*|bokeh|dslr|focus plane|foreground|refocus`, 4],
  ],
  "split-song": [[String.raw`isolat\w* (?:\w+ ){0,5}(?:drummer|percussion|beat|accompaniment)|(?:separate|split|solo|mute|remove|take away) (?:\w+ ){0,4}(?:percussion|accompaniment|singing|instrumentation)|(?:singing|vocals) (?:\w+ ){0,4}(?:track|accompaniment)|drum track|bass line`, 10],
    [String.raw`stem(?:s| split\w*)|karaoke (?:track|version|wav|instrumental|backing|maker)|vocal remov\w*|(?:remove|mute|take out|isolate|extract|separate|pull out|solo) (?:\w+ ){0,3}(?:vocals?|singing|singer|drums?|bass(?:line)?|instruments?)|acapella|a cappella|instrumental (?:backing|track|version|only|wav)|backing track|unmix|demucs|htdemucs|drumless`, 11],
    [String.raw`vocals|drums|bass|stems|karaoke|instrumental|acapella|song|music track`, 4],
    [String.raw`captions?|subtitles?|srt|vtt`, -8],
  ],
};

// The inputs each tool accepts. A request that names only other kinds of input
// gets half the term score, so "clean up" leans to audio or image by what it names.
const media = {
  voice: ["textIn"], transcribe: ["audio", "video"], youtube: ["video"], redact: ["image", "doc", "screenshot", "textIn"],
  "clean-audio": ["audio", "video"], cutout: ["image"], extract: ["image", "doc", "screenshot"], spreadsheet: ["image", "doc"],
  caption: ["video", "audio"], audiobook: ["doc", "textIn"], clip: ["audio", "video"], trace: ["image"], erase: ["image"],
  compare: ["doc", "textIn"], "client-check": ["doc", "textIn"], "fit-thread": ["textIn", "doc"], dumpling: ["image", "video"],
  upscale: ["image", "screenshot"], cluster: ["textIn", "doc"], "find-source": ["doc"], "private-copy": ["doc", "textIn"],
  "clip-proof": ["audio", "video"], "missing-receipts": ["doc", "image"], "blur-faces": ["image"], "support-ticket": ["screenshot", "image"],
  "compare-estimates": ["doc", "image"], "speaker-turns": ["audio", "video"], "product-photos": ["image"],
  "searchable-pdf": ["image", "doc"], bleep: ["audio", "video"], "clean-contacts": ["doc"], feedback: ["doc", "textIn"],
  "translate-subtitles": ["video", "doc"], "edit-audio": ["audio", "video"], "fill-forms": ["doc"],
  "find-screenshot": ["screenshot", "image"], handwriting: ["image", "doc"], "listening-queue": ["doc", "textIn"],
  "find-sound": ["audio", "video"], attention: ["image", "screenshot", "doc"], charts: ["doc"], grab: ["image"],
  whiteboard: ["image"], takes: ["video"], "depth-pop": ["image"], "split-song": ["audio", "video"],
};
const mediaFacts = ["audio", "video", "image", "doc", "screenshot"];

// A signal shared by several tools compiles once: a cold Worker pays for each regular expression.
const signals = {};
const compiled = {};
for (const [id, list] of Object.entries(terms)) {
  compiled[id] = list.map(([pattern, weight]) =>
    [facts[pattern] ?? (pattern in signal ? (signals[pattern] ??= re(signal[pattern])) : re(pattern)), weight]);
}

// A tool has evidence for a request when one of its terms worth at least this
// much matched, or its terms add up to more. Weaker terms only rank tools.
const EVIDENCE = 6;
// A term this strong names the tool's own job, enough to outweigh a side job.
const STRONG = 9;
// How much less a term counts at the end of a request than at its start.
const LATE = 0.2;

/**
 * Scores each tool id against a request. Returns a Map of id to score, the set
 * of ids with evidence of their job, the ids named by a strong term, and the
 * request's facts.
 */
export function scoreTerms(query) {
  const q = typeof query === "string" && query.startsWith(" ") ? query : normalizeRequest(query);
  const f = {};
  for (const name in facts) f[name] = facts[name].test(q);
  const named = mediaFacts.filter((name) => f[name]);
  const scores = new Map();
  const evidence = new Set();
  const strong = new Set();
  for (const id in compiled) {
    let score = 0, penalty = 0, strongest = 0;
    for (const [pattern, weight] of compiled[id]) {
      if (weight < 0) {
        if (score && pattern.test(q)) penalty -= weight;
        continue;
      }
      const found = pattern.exec(q);
      if (!found) continue;
      // The main job usually comes first; later words often add a side request.
      score += weight * (1 - LATE * found.index / q.length);
      strongest = Math.max(strongest, weight);
    }
    if (strongest >= EVIDENCE || score >= EVIDENCE + 2) evidence.add(id);
    if (strongest >= STRONG) strong.add(id);
    score = score && Math.max(1, score - penalty);
    if (score && named.length && !named.some((name) => media[id].includes(name))) score /= 2;
    if (score) scores.set(id, score);
  }
  return { scores, evidence, strong, facts: f, text: q };
}

// Words a request is made of, for the word model in src/tools/search-model.js:
// the normalized words minus filler, roughly stemmed, plus each pair of
// neighbouring words. scripts/build-search-model.mjs uses the same function.
const modelFiller = new Set("a an and the to of for in on my me i is it this that with from as be can so want need please user has have like".split(" "));
export function requestFeatures(query) {
  const words = normalizeRequest(query).trim().split(" ")
    .filter((w) => w && !modelFiller.has(w))
    .map((w) => w.replace(/(?:ing|ed|es|s)$/, ""));
  const out = new Set(words);
  for (let i = 0; i + 1 < words.length; i++) out.add(words[i] + "_" + words[i + 1]);
  return [...out];
}
