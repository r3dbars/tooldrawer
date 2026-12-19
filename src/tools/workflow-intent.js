import { workflows } from "./workflow-list.js";
// Distinguish a specific result from the basic importer for the same file.
const intents = {
  "translate-subtitles": /spanish|translat.*(?:subtitle|caption|srt|vtt)|(?:subtitle|caption|srt|vtt).*translat/,
  "clean-contacts":
    /dedup|de dup|duplicate.*(?:contacts?|records?|csv|email|leads?|names?|rows?)|(?:merge|clean|combine).*?(?:contacts?|leads?|address book|mailing list)|contacts?.*duplicate/,
  "missing-receipts":
    /reconcil|missing receipts?|receipts?.*(?:statement|missing|match|card|charge|transaction)|(?:match|pair|statement|charges?|missing).*receipts?/,
  "fill-forms":
    /fillable|autofill|(?:fill|populate|reuse|repeat|complete).*(?:form|pdf|fields?|paperwork)|pdf forms?/,
  "searchable-pdf":
    /searchable|text layer|(?:combine|bundle|selectable|merge).*pdf|(?:scan|image|photo).*pdf.*(?:search|selectable)|pdf.*(?:can search|selectable)/,
  handwriting: /handwrit|hand writ|cursive|written by hand|penmanship/,
  "blur-faces":
    /(?:blur|cover|hide|mask|obscure|block|anonym|protect).*(?:faces?|everyone|crowd|people|bystanders?|students?|kids?)|(?:faces?|people).*(?:anonymous|blur|obscure)|black (?:boxes|bars).*face|faces?.*(?:blur|hide|obscure|mask)/,
  "product-photos":
    /(?:product|listing|shop|merchandise|catalog).*(?:square|white|same size|center|matching|consistent|batch)|(?:white|square|batch|center|match|standardize).*(?:shop|product|listings?)|product photos/,
  "private-copy":
    /aliases|pseudonym|private copy|fake names?|placeholder|(?:hide|mask|anonym|replace|swap).*(?:names|clients).*(?:across|files|consisten|same)|restore names/,
  "support-ticket":
    /support ticket|bug report|repro(?:duction)? steps|steps to reproduce|report a bug|support case|screenshots?.*(?:report|ticket|steps)/,
  "compare-estimates":
    /bids|contractors|(?:cost|price|includ|exclud|labor|scope).*estimates|competing (?:quotes?|estimates?)|(?:estimates|quotes).*(?:scope|includ|exclud|missing|delivery|cleanup|price|cost)|compare (?!.*versions).*(?:quotes|estimates)/,
  "find-screenshot":
    /(?:find|locate|search|look up|where).*screenshots?|which (?:of (?:my |these |the )?)?screenshots?|screenshots?.*(?:contains?|mentions?|shows?|says?)|screenshot search/,
  "find-source":
    /(?:cite|citations?|find the source|source passage|page number|which page|page reference|which (?:file|document|pdf)|supporting evidence)|(?:search|find|where|which).*(?:pdfs|documents|clause|passage|mentions?|says).*?(?:page|support|contract|source|include|wording|across)|search (?:my |the |these )?(?:pdfs|documents)/,
  "listening-queue":
    /listening queue|playlist|(?:multiple|several|three|these|selected).*(?:articles|pdfs|documents|sections).*(?:listen|read|chapter|narrat|recording)|(?:read|narrate|queue|listen).*?(?:articles|pdfs|documents|sections)/,
  feedback:
    /survey|respondents|(?:group|organize|analyze|summarize|topics?|themes?).*(?:customer|complaints?|ratings)|customer (?:feedback|reviews|complaints)|feedback.*(?:quotes|counts|row|complaints)|(?:group|theme|summarize|analyze).*(?:reviews|complaints)/,
  "find-sound":
    /applause|clapping|barking|laughter|sound events?|(?:find|detect|locate|when|identify|index).*(?:sounds?|laughs?|music|doorbell|siren|cheer|clap|bark)/,
  "speaker-turns":
    /diari[sz]|who (?:said|spoke)|speaker (?:labels|turn|separation|changes)|(?:different|two|distinguish|separate|identify|label|split|by) speakers?|(?:only|just|separate).*(?:customer|guest|interviewer|one side|speaker|interviewee)/,
  bleep:
    /bleep|\bmute\b.*(?:name|address|number|word|phone|recording|audio|say|voice|speech)|(?:redact|mask|censor|hide).*(?:recording|audio|podcast|spoken|voice|\bcall\b)|profanity/,
  "edit-audio":
    /false starts?|fillers?|stutters?|\bums\b|\buhs\b|(?:edit|remove|delete|cut).*(?:by words|by text|by editing|from (?:my |the )?transcript|words? from|mistakes|bad take|flubs?)/,
  "clip-proof":
    /(?:audio|clip|quote|recording|spoken|evidence|call|promis).*(?:context|proof|promis|evidence|padding)|(?:proof|promis|evidence|timestamped quote|context around).*(?:call|clip|record|said|audio|quote|meeting)|clip the proof/,
};
// An intent for a renamed or removed workflow would route searches nowhere.
for (const id in intents) if (!workflows.some((t) => t.id === id)) throw Error(`workflow-intent.js names unknown workflow ${id}`);
export function workflowIntent(q) {
  const text = String(q)
    .toLowerCase()
    .slice(0, 512)
    .replace(/[\W_]+/g, " ");
  if (/\btransparent\b|remove (the )?(white )?background|white outline/.test(text)) return;
  if (/\btranscri(?:be|ption)\b/.test(text) && !/speaker|diari|said what/.test(text)) return;
  if (/support ticket/.test(text) && /anonym|hide|redact|mask/.test(text) && !/screenshots?/.test(text)) return;
  if (
    /\b(?:clip|excerpt)\b/.test(text) &&
    /(?:part|section|where)/.test(text) &&
    !/context|proof|evidence|promis/.test(text)
  )
    return;
  if (
    /\b(redact|hide|mask)\b.*\b(email|phone|address)\b/.test(text) &&
    !/alias|recording|audio|spoken|across/.test(text)
  )
    return;
  if (/\b(clip|cut|trim|keep)\b.*\b(before|after)\b/.test(text) && !/proof|context/.test(text)) return;
  return Object.keys(intents).find((id) => intents[id].test(text));
}
