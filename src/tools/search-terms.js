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
import { withinOneEdit } from "./one-edit.js";
// The extra unsupported-job rules find_tool checks.
export { moreBoundaryRules as boundaryRules } from "./search-boundary-more.js";

// Distinctive words people misspell. A query word one edit away from one of
// these, and not itself a known word, is read as the term. Short words are
// left alone because a one-letter change there is usually a different word.
const typoTargets = [
  "transcribe", "transcript", "transcription", "subtitles", "subtitle", "captions", "caption", "recording",
  "microphone", "interview", "podcast", "narration", "narrate", "voiceover", "audiobook", "speech", "voice",
  "article", "background", "remove", "transparent", "sticker", "picture", "photos", "images", "portrait",
  "noise", "noisy", "silences", "pauses", "upscale", "enlarge", "sharpen", "enhance", "resolution", "bigger",
  "blurry", "generate", "convert", "english", "translate", "summarize", "document", "documents", "spreadsheet",
  "youtube", "video", "audio", "extract", "separate", "isolate", "reduce", "vertical", "horizontal",
  "moments", "highlights", "diarize", "diarization", "speakers", "speaker", "soundtrack", "vocals", "instrumental",
];

// Real words one edit from a target, checked against a word list. Never
// "correct" these. Inflections of one stem ("changed", "changes") are left
// alone by sameStem below.
const realWords = new Set([
  "audit", "causes", "cautions", "caution", "cations", "concert", "convent", "covert", "abject", "extrait",
  "nose", "noose", "moose", "poise", "phonon", "photon", "proto", "remote", "venerate", "revolution",
  "recurring", "regarding", "reporting", "rewarding", "remodeling", "rewording", "narrative", "narratives",
  "sicker", "slicker", "snicker", "stocker", "stinker", "passes", "parses", "phases", "burry", "flurry",
  "slurry", "digger", "rigger", "summaries", "subtlety", "deduce", "seduce", "unscale", "voided", "conversion",
  "submarine", "variation", "variations", "monuments", "grandparent", "grandparents", "revolutions", "photons",
  "carnation", "devolution",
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
    if (withinOneEdit(word, target) || (word.length >= 9 && target.length >= 9 && editDistanceAtMost2(word, target))) {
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
  wantTimed: re(String.raw`(?<!\b(?:no|not|without) (?:\w+ (?:or|and|nor) )?)(?:srt|vtt|webvtt|subtitles?|subtitled|subs|(?:closed )?captions?|captioned|captioning|timed text)(?! (?:files? )?(?:in)?to (?:audio|speech|voice))`),
};

// Writing a person may want read to them. "Voice notes" are already audio.
const written = String.raw`(?<!voice )(?:notes|articles?|blog ?posts?|blog|essays?|stor(?:y|ies)|chapters?|books?|poems?|letters?|emails?|newsletters?|handouts?|documents?|scripts?|drafts?|speech|flash ?cards?|study guide|homework|paragraphs?|recipe)`;

// Cutting what someone says out of a picture. The same cut to sound alone is
// Clean Up Audio's job, so a video has to be named on one side or the other.
const footage = String.raw`(?:videos?|mp4|mov|webm|mkv|m4v|footage|films?|vlogs?|reels?|talking head|screen recordings?)`;
const cutVerb = String.raw`(?:cut|cuts|cutting|delete|deleting|remove|removing|removed|trim|trimming|edit|editing|strip|drop|lose|shorten|shrink|tighten|take|taking|get rid of|chop|snip|disappear|vanish)`;
const spokenPart = String.raw`(?:words?|sentences?|phrases?|lines?|ums?|umms?|uhs?|ers?|fillers?|hesitations?|stumbles?|flubs?|mistakes?|retakes?|pauses?|silences?|silent (?:parts?|bits?)|gaps?|dead air|awkward (?:bits?|parts?))`;
const cutSpeech = String.raw`(?:${cutVerb} (?:\w+ ){0,6}${spokenPart}|${spokenPart} (?:\w+ ){0,8}${cutVerb})`;
const cutFootage = String.raw`${cutSpeech} (?:\w+ ){0,8}${footage}|${footage} (?:\w+ ){0,8}${cutSpeech}`;

// Scores: how strongly each fact or phrase points at one tool.
// [pattern, weight]. A pattern is a regular expression source or a
// fact name. Negative weights only reorder tools that already match.
const terms = {
  // A source and a destination identify the conversion even when the
  // request also mentions unrelated tools. Keep the direction explicit.
  voice: [
    [String.raw`(?:narrate|narrating) (?:\w+ ){0,3}(?:script|draft|text)|(?:narrat\w*|voice track|voice ?over) (?:\w+ ){0,4}from (?:\w+ ){0,2}(?:script|draft|text)|(?:script|draft|text) (?:\w+ ){0,3}(?:into|as|to) (?:\w+ ){0,2}(?:narration|voice track)|(?:wav|file) of (?:\w+ ){0,2}(?:saying|reading)`, 22],
    [String.raw`spoken narration|read (?:\w+ ){1,4}to me|audio version of (?:\w+ ){0,3}(?:instructions|script|message|announcement)`, 10],
    [String.raw`tts|text to (?:speech|audio|voice)|voice ?over|voice ?overs|scratch vo|temp (?:vo|narration)|vo|speech synthesis|synthes\w+|computer voice|robot\w* voice|ai voice|ivr|phone greeting|greeting|voicemail greeting`, 10],
    [String.raw`read (?:\w+ ){0,6}(?:aloud|out loud|out|back to me|slowly)|say (?:this|it|these|that|the words|hello|welcome)|(?:wav|mp3|recording|audio|file|clip) of (?:someone |a voice )?saying|spoken (?:recording|version|audio|greeting)|into (?:a )?(?:spoken|audio) (?:recording|file|version)|phone line|voicemail greeting|hear how (?:it|this|my \w+) (?:\w+ )?sounds?|sounds? spoken|make (?:\w+ ){0,3}(?:say|talk|speak)|speak (?:this|it|these|my|the)|spoken version|out loud|aloud|talk out loud|hear (?:how|what) (?:it|this|my)|in a (?:warm|deep|calm|different|friendly|british|american) voice|different voices?|pick a voice|choose a voice|into a wav|wav of|someone (?:saying|reading)|(?:have|let) a voice|read (?:them|it|this|these) to me|(?:in)?to speech|as speech|generate (?:\w+ ){0,2}(?:speech|voice|narration)|(?:hear|listen to) (?:this|my|the|a) (?:\w+ )?(?:message|line|sentence|paragraph|intro|greeting|text|toast|reminder|draft|email|reply|script)`, 8],
    // Written work to listen to, however the person names it.
    [String.raw`audio ?books?|narrat(?:e|es|ed|ing|or|ors|ion)|(?:text|txt|words|writing) (?:(?:in)?to|2) (?:an? )?(?:speech|audio|voice|mp3|wav|sound)|voice ?ovr|voice actor|(?:proofread|proof|check|edit|catch|find) (?:\w+ ){0,5}by ear`, 10],
    [String.raw`${written} (?:\w+ ){0,3}(?:(?:in)?to|as|2) (?:an? |some )?(?:\w+ )?(?:mp3|wav|audio|podcast|speech|voice|recording|something (?:i|we|they) can (?:listen to|hear|play))|(?:audio|mp3|wav|listenable|podcast) (?:version |copy |file |recording )?(?:of|from) (?:\w+ ){0,2}${written}|(?:listen to|hear|play(?: me)?) (?:my |this |the |a |an |our |these |some )?(?:\w+ )?${written}`, 10],
    [String.raw`dyslexi\w*|instead of reading|(?:hard|harder|trouble|struggle|struggling|difficult|difficulty|tired of|can t|cannot) (?:\w+ ){0,4}read(?:ing)?|(?:tired|sore|strained) eyes|eyes (?:are |get |hurt)`, 6],
    [String.raw`paste|pasted|couple of lines|few lines|this (?:message|reminder|line|sentence|paragraph|text)|welcome message|listen|hear`, 4],
    [String.raw`(?:record|save|turn|make|read) (?:this|these|the|my) (?:\w+ )?(?:announcement|text|script|line|sentence|paragraph|message|greeting|toast|intro|words|quote|haiku|poem|rhyme) (?:as|into|to) (?:an? )?(?:wav|mp3|audio|voice ?over)|\d+ ?(?:second|sec|word)s? (?:\w+ )?(?:ad|promo|script|intro|greeting|message|announcement|spot|jingle|voiceover|vo)|radio ad|ad copy|(?:short|quick|brief) narration|narrat\w* (?:of )?(?:this|my|the|a) (?:\w+ )?(?:line|sentence|intro|greeting|message|announcement|paragraph|toast)|(?:wav|mp3|audio(?: file| clip)?|recording) (?:of|from|saying) (?:this|my|the) (?:\w+ )?(?:announcement|text|script|line|sentence|paragraph|message|greeting|toast|intro|words|quote)|(?:paragraph|sentences?|text|lines|words|script|message) (?:i|we) (?:just )?(?:typed|wrote|pasted)|(?<!voice )(?:notes?|text|script|draft|list|message) (?:\w+ ){0,2}(?:in)?to (?:an? )?(?:mp3|wav|audio|speech|voice ?over)`, 8],
    [String.raw`voicemail(?! greeting)|accidentally (?:read|said|say|mention)\w*|(?:make|keep) (?:that|this|the) (?:bit|part) silent`, -8],
  ],
  transcribe: [
    [String.raw`(?:words|wording|text) (?:from|of) (?:\w+ ){0,3}(?:recording|mp3|wav|m4a|audio|speech|dialogue)|(?:speech|dialogue|recording|audio|mp3|wav|m4a) (?:\w+ ){0,6}(?:as|into|to) (?:\w+ ){0,2}(?:document|txt|text|writing)|(?:speak|talk|dictat\w*) (?:\w+ ){0,9}(?:save|copy|export) (?:\w+ ){0,2}(?:words|text)`, 14],
    ["wantTimed", 10],
    [String.raw`(?:audio|voice|speech|video|recordings?|memos?|mp3|mp4|m4a|wav) (?:\w+ ){0,2}(?:to|2) (?:text|txt|words|written)|(?:deaf|hard of hearing|hearing impaired|can t hear)`, 9],
    [String.raw`(?:audio|dialogue|voicemail|speech) (?:\w+ ){0,5}in writing|spoken (?:\w+ ){0,2}list|(?:what|everything) (?:he|she|they) said`, 9],
    [String.raw`read (?:\w+ ){0,4}instead of (?:playing|listening|hearing)`, 20],
    [String.raw`transcribe|transcript|transcription|transcribed|speech to text|stt|(?:audio|recording|speech|voice|memo) (?:\w+ ){0,2}(?:in)?to words|(?:speak|say|talk|dictate) (?:\w+ ){0,4}(?:get (?:it|them) )?(?:as|into|to) text|speech recognition|asr|dictat\w*|talk to type|voice typing|record (?:myself|me) (?:talking|speaking)|(?:talk|speak|talking|speaking) into the mic`, 10],
    [String.raw`(?:write|type|jot) (?:\w+ ){0,3}(?:down|up|out)|written (?:down|out|up)|typed (?:up|out)|written (?:notes|record|version|copy)|(?:whole|entire|full) (?:conversation|call|meeting|discussion|thing) (?:as|in|into) (?:text|writing)|(?:text|written|typed) version|timestamped (?:text|notes|version)|meeting notes|minutes|verbatim|word for word|every word|into (?:\w+ )?(?:text|words|writing|paragraphs|document)|to text|as text|what (?:was|is|they|he|she|we|i) (?:said|say|says)|what (?:exactly )?(?:does|did|do) (?:he|she|they|i|we|you|it) say|everything (?:that was )?said|read (?:\w+ ){0,3}(?:voicemail|recording|memo|audio)|instead of (?:playing|listening)`, 6],
    [String.raw`(?:get|copy|extract|pull) (?:\w+ ){0,2}(?:words|text) (?:\w+ ){1,3}(?:videos?|mp4|webm|mov|footage)`, 14],
    [String.raw`(?:make|get|give me|need|want) (?:\w+ ){0,3}transcript|transcript of|readable transcript`, 4],
    [String.raw`picture|photo|image|screenshot|scan\w*|label|printed|menu|box|sign`, -6],
    [String.raw`shorter (?:audio|file|recording|version)|cross(?:ing)? out|strike (?:out|through)`, -8],
    [cutFootage, -14],
    [String.raw`(?:make|cut|save) a clip|clip (?:from|of)|trim\w*|snip\w*|excerpt|sound ?bites?|listen to (?:it|that|the part)|(?:save|keep|export) (?:\w+ ){0,4}(?:audio|wav|mp3)|as (?:its own|an) audio`, -6],
  ],
  "clean-audio": [
    [String.raw`(?:improve|enhance|clarify) (?:\w+ ){0,2}(?:sound|clarity|quality) (?:\w+ ){0,4}(?:recording|voice|speech|spoken|dialogue|audio)`, 16],
    [String.raw`denoise|de ?noise|de ?hiss|nr|noise|noisy|hiss\w*|hum|humming|buzz\w*|static\w*|crackl\w*|scratchy|muffl\w*|fuzzy (?:audio|sound|voice|recording)|rumbl\w*|echo\w*|reverb|room tone|floor noise|air conditioner|fan|traffic|wind|chatter|bark\w*|keyboard|siren|background (?:sounds?|hum|voices|talking)`, 9],
    [String.raw`(?:in|from) the background (?:of|in|on|during) (?:\w+ ){0,2}(?:audio|recordings?|voice ?overs?|podcast|interview|memo|narration|call|lecture|episode)|background (?:\w+ ){0,3}(?:audio|recording|voice ?over|podcast)`, 14],
    [String.raw`clean(?:er)? (?:up )?(?:the )?(?:audio|sound|recording|voice|speech|dialogue)|clearer|make (?:the )?(?:speech|voice) clear\w*|enhance (?:the )?(?:audio|voice|speech)|hard to hear|less (?:noisy|fuzzy)|(?:shorten|tighten|trim|cut|remove) (?:\w+ ){0,3}(?:pauses|silences?|gaps|dead air)`, 8],
    ["wantText", -3], [String.raw`write down|type (?:up|out)|transcri\w*|every word`, -8],
    [cutFootage, -14],
  ],
  "add-captions": [
    [String.raw`(?:burn\w*|hard ?cod\w*|embed\w*|overlay|add|animated|permanent|karaoke|word by word) (?:\w+ ){0,3}(?:captions?|subtitles?|subs)|captioned copy|(?<!(?:my|this|the|our) )captioned video|caption (?:my|this|the|a) (?:\w+ ){0,3}video`, 20],
    [String.raw`srt|vtt|txt|extract|retime`, -30],
  ],
  "edit-video": [
    [cutFootage, 18],
    [String.raw`filler words?`, 10],
    [String.raw`${footage} edit\w*|edit (?:\w+ ){0,3}${footage}|(?:text|transcript|word) based (?:\w+ )?edit\w*|edit (?:\w+ ){0,4}(?:by|from|using|with|through) (?:\w+ ){0,3}transcript`, 12],
    [String.raw`(?:tighten|shorten) (?:up )?(?:\w+ ){0,3}${footage}|jump cuts?`, 8],
    [String.raw`noise|noisy|hiss\w*|hum|echo\w*|background|captions?|subtitles?|srt|vtt`, -8],
  ],
  // Kept narrow: "vertical" alone also fits a PDF, a photo or a video that is already upright.
  "reframe-video": [
    [String.raw`(?:auto ?)?re ?fram(?:e|es|ed|ing|er) (?!(?:\w+ ){0,3}(?:photos?|pictures?|images?))`, 20],
    [String.raw`(?:horizontal|landscape|wide ?screen|16(?: | ?x ?| by )9) (?:\w+ ){0,5}(?:vertical|portrait|9(?: | ?x ?| by )16)`, 14],
  ],
  "find-moments": [
    [String.raw`(?:find|search|locate|scan|spot|jump to|pull) (?:\w+ ){0,5}(?:moments?|scenes?|highlights?|shots?|timestamps?|parts?|clips?) (?:\w+ ){0,4}(?:in|from|inside|across) (?:\w+ ){0,3}(?:videos?|footage|vod|stream|recording|mp4|mov|webm|clip)`, 20],
    [String.raw`(?:best|top|viral|standout|exciting|key) (?:\w+ ){0,2}(?:moments?|highlights?|clips?) (?:\w+ ){0,3}(?:in|from|of) (?:\w+ ){0,3}(?:videos?|vod|stream|footage|podcast|interview|mp4|mov)`, 18],
    [String.raw`visual search|search (?:\w+ ){0,2}(?:my |this |the )?(?:videos?|footage|vod)|find (?:\w+ ){0,3}(?:every time|where|when) (?:\w+ ){0,6}(?:holds? up|shows?|appears?|walks?|laughs?|on screen)|reference (?:photo|image) (?:\w+ ){0,3}(?:in|across|from) (?:\w+ ){0,2}(?:video|footage)|(?:moments?|scenes?|highlights?) in (?:\w+ ){0,2}(?:video|footage|vod|stream|mp4|mov)`, 16],
    [String.raw`highlight finder|clip finder|video moments?|scene search|timestamp(?:ed)? highlights?`, 14],
    [String.raw`ums?|fillers?|vertical|9 16|captions?|subtitles?|srt|vtt|diari\w*|music|soundtrack`, -10],
  ],
  "identify-speakers": [
    [String.raw`diari[sz](?:e|es|ed|ing|ation)|who (?:spoke|speaks|talked|talks) when|who said what|label (?:\w+ ){0,3}speakers?|identify (?:\w+ ){0,3}speakers?|separate (?:\w+ ){0,3}speakers?|speaker (?:labels?|turns?|diarization|identification|timeline|breakdown|timestamps?)`, 22],
    [String.raw`tell (?:\w+ ){0,3}speakers? apart|which speaker|how long each (?:person|speaker) (?:spoke|talked)|speaking time (?:per|for each|by) speaker|overlapping speech|multi speaker`, 16],
    [String.raw`(?:without|no|don t need) (?:\w+ ){0,2}(?:speaker|diari\w*)`, -20],
    [String.raw`vertical|9 16|reframe|crop|music|soundtrack`, -10],
  ],
  "remove-music": [
    [String.raw`(?:remove|strip|cut|delete|drop|take out|get rid of|clear|separate|split) (?:\w+ ){0,4}(?:background )?(?:music|soundtrack|song|score|bgm|backing track|instrumental|beats?)`, 22],
    [String.raw`(?:isolate|extract|keep) (?:\w+ ){0,3}(?:voice|vocals?|speech|dialogue|talking) (?:\w+ ){0,3}(?:from|without|over) (?:\w+ ){0,3}(?:music|soundtrack|song|score|bgm|instrumental)`, 20],
    [String.raw`vocal(?:s)? (?:isolation|separation|extractor|only)|voice only (?:from|without) (?:\w+ ){0,2}(?:music|song|soundtrack)|karaoke|no music|without (?:the )?(?:background )?(?:music|soundtrack|song)`, 16],
    [String.raw`fan|hiss|hum|static|wind|air conditioner|room tone|pauses?|silences?`, -8],
  ],
  cutout: [
    [String.raw`(?:photos?|pictures?|images?|logos?|portraits?|selfies?|headshots?|pngs?) without (?:(?:a|the|its|their) )?(?:backgrounds?|backdrops?|bg)`, 10],
    [String.raw`(?:remove|erase|delete|drop|lose|cut|take out|strip|get rid of|clear) (?:\w+ ){0,4}(?:background|backdrop|bg|scenery|scene|room|sky)|background (?:remov|eras)\w*|bg (?:remov|eras)\w*|no background|transparent|see through|alpha|knockout|knock out|clipping (?:mask|path)|clip path|cut ?out|isolate (?:the )?(?:main )?subject|main subject|on (?:a |an )?(?:plain|solid|clean|blank|pure|simple) (?:white |black |grey |gray |colou?red )?background|(?:put|place) (?:\w+ ){0,4}(?:on|onto) (?:a )?(?:plain|white|dark|black|new|different|solid)|(?:everything|whatever|what s|stuff|all|anything) behind|subject isolation|foreground matte|(?:from|off|out of) (?:the|its|their|a) (?:background|backdrop)|white (?:box|square|background|border|backdrop|edges?)`, 10],
    [String.raw`sticker|headshot|portrait|profile picture`, 3],
    [String.raw`the (?:bit|part|line|sentence|quote|moment) where|says|said`, -8],
  ],
  upscale: [
    [String.raw`(?:double|triple|increase) (?:\w+ ){0,2}pixel (?:count|dimensions|width|height)`, 12],
    [String.raw`upscal\w*|upsize|enlarge\w*|bigger|larger|blow (?:it )?up|blown up|higher res\w*|resolution|more pixels|increase (?:\w+ ){0,2}(?:resolution|size)|low res\w*|super ?resolution|pixelated|blocky|resample|enhance (?:\w+ ){0,2}(?:image|photo|picture|resolution|quality)|improve (?:\w+ ){0,2}(?:quality|resolution)|sharpen\w*|unblur|(?:hd|uhd|4k|8k|hi ?res|high ?res\w*|high def\w*)|\d+ ?dpi|\d ?x (?:\w+ )?(?:images?|photos?|pictures?|pics?|bigger|larger)|(?:images?|photos?|pictures?|pics?) (?:quality )?enhanc\w*|enhance (?:\w+ ){0,3}(?:pic|pics|portrait|scan|drawing)|print (?:\w+ ){0,5}(?:poster|large|big|canvas)|poster(?: size\w*)?`, 8],
    [String.raw`blurry|fuzzy|grainy|tiny|small|three times|3x|triple|300|print size|2x|4x`, 4],
    [String.raw`\d+ ?(?:px|pixels?)(?: \w+)? (?:\w+ ){0,4}(?:to|up to|into) \d+ ?(?:px|pixels?)|up to \d+ ?(?:px|pixels?)|(?:triple|double|quadruple|increase|boost) (?:\w+ ){0,3}(?:dimensions|size|resolution)`, 8],
  ],
};

// The inputs each tool accepts. A request that names only other kinds of input
// gets half the term score, so "clean up" leans to audio or image by what it names.
const media = {
  voice: ["textIn"],
  transcribe: ["audio", "video"],
  "clean-audio": ["audio", "video"],
  "add-captions": ["video"],
  "edit-video": ["video"],
  "reframe-video": ["video"],
  "find-moments": ["video"],
  "identify-speakers": ["audio", "video"],
  "remove-music": ["audio", "video"],
  cutout: ["image"],
  upscale: ["image", "screenshot"],
};
const mediaFacts = ["audio", "video", "image", "doc", "screenshot"];

const compiled = {};
for (const [id, list] of Object.entries(terms)) {
  compiled[id] = list.map(([pattern, weight]) => [facts[pattern] ?? re(pattern), weight]);
}

// A tool has evidence for a request when one of its terms worth at least this
// much matched, or its terms add up to more. Weaker terms only rank tools.
const EVIDENCE = 6;
// A term this strong names the tool's own job, enough to outweigh a side job.
const STRONG = 9;
// How much less a term counts at the end of a request than at its start.
const LATE = 0.2;

const videoSign = re(String.raw`${footage}|vids?|clips?|film\w*|movies?|camera|webcam|youtube|ums?|uhs?|filler\w*`);
/** True when this module carries curated job-vocabulary rules for `id`. */
export const hasCuratedTerms = (id) => Object.hasOwn(compiled, id);

/** True when a request names a video or a spoken filler. The word model may not offer Edit Video without one. */
export const namesVideo = (query) => videoSign.test(normalizeRequest(query));

/** True when a request asks for timed text. Only the CLI and local server save SRT or VTT. */
export const wantsSubtitles = (query) => facts.wantTimed.test(normalizeRequest(query));

/**
 * Scores each tool id against a request. Returns a Map of id to score, the set
 * of ids with evidence of their job and the ids named by a strong term.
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
  return { scores, evidence, strong };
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
