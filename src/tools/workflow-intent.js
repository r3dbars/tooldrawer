// Distinguish a specific result from the basic importer for the same file.
const INTENT_IDS = [
  "translate-subtitles",
  "clean-contacts",
  "missing-receipts",
  "fill-forms",
  "searchable-pdf",
  "handwriting",
  "blur-faces",
  "product-photos",
  "private-copy",
  "support-ticket",
  "compare-estimates",
  "find-screenshot",
  "find-source",
  "listening-queue",
  "feedback",
  "find-sound",
  "speaker-turns",
  "bleep",
  "edit-audio",
  "clip-proof",
];

const INTENT_RES = [
  /spanish|translat.*(?:subtitle|caption|srt|vtt)|(?:subtitle|caption|srt|vtt).*translat/,
  /dedup|de dup|duplicate.*(?:contacts?|records?|csv|email|leads?|names?|rows?)|(?:merge|clean|combine).*?(?:contacts?|leads?|address book|mailing list)|contacts?.*duplicate/,
  /reconcil|missing receipts?|receipts?.*(?:statement|missing|match|card|charge|transaction)|(?:match|pair|statement|charges?|missing).*receipts?/,
  /fillable|autofill|(?:fill|populate|reuse|repeat|complete).*(?:form|pdf|fields?|paperwork)|pdf forms?/,
  /searchable|text layer|(?:combine|bundle|selectable|merge).*pdf|(?:scan|image|photo).*pdf.*(?:search|selectable)|pdf.*(?:can search|selectable)/,
  null, // handwriting: exact literal match via automaton
  /(?:blur|cover|hide|mask|obscure|block|anonym|protect).*(?:faces?|everyone|crowd|people|bystanders?|students?|kids?)|(?:faces?|people).*(?:anonymous|blur|obscure)|black (?:boxes|bars).*face|faces?.*(?:blur|hide|obscure|mask)/,
  /(?:product|listing|shop|merchandise|catalog).*(?:square|white|same size|center|matching|consistent|batch)|(?:white|square|batch|center|match|standardize).*(?:shop|product|listings?)|product photos/,
  /aliases|pseudonym|private copy|fake names?|placeholder|(?:hide|mask|anonym|replace|swap).*(?:names|clients).*(?:across|files|consisten|same)|restore names/,
  /support ticket|bug report|repro(?:duction)? steps|steps to reproduce|report a bug|support case|screenshots?.*(?:report|ticket|steps)/,
  /bids|contractors|(?:cost|price|includ|exclud|labor|scope).*estimates|competing (?:quotes?|estimates?)|(?:estimates|quotes).*(?:scope|includ|exclud|missing|delivery|cleanup|price|cost)|compare (?!.*versions).*(?:quotes|estimates)/,
  /(?:find|locate|search|which|look up|where).*screenshots?|screenshots?.*(?:contains?|mentions?|shows?|says?)|screenshot search/,
  /(?:cite|citations?|find the source|source passage|page number|which page|page reference|which (?:file|document|pdf)|supporting evidence)|(?:search|find|where|which).*(?:pdfs|documents|clause|passage|mentions?|says).*?(?:page|support|contract|source|include|wording|across)|search (?:my |the |these )?(?:pdfs|documents)/,
  /listening queue|playlist|(?:multiple|several|three|these|selected).*(?:articles|pdfs|documents|sections).*(?:listen|read|chapter|narrat|recording)|(?:read|narrate|queue|listen).*?(?:articles|pdfs|documents|sections)/,
  /survey|respondents|(?:group|organize|analyze|summarize|topics?|themes?).*(?:customer|complaints?|ratings)|customer (?:feedback|reviews|complaints)|feedback.*(?:quotes|counts|row|complaints)|(?:group|theme|summarize|analyze).*(?:reviews|complaints)/,
  /applause|clapping|barking|laughter|sound events?|(?:find|detect|locate|when|identify|index).*(?:sounds?|laughs?|music|doorbell|siren|cheer|clap|bark)/,
  /diari[sz]|who (?:said|spoke)|speaker (?:labels|turn|separation|changes)|(?:different|two|distinguish|separate|identify|label|split|by) speakers?|(?:only|just|separate).*(?:customer|guest|interviewer|one side|speaker|interviewee)/,
  /bleep|\bmute\b.*(?:name|address|number|word|phone|recording|audio|say|voice|speech)|(?:redact|mask|censor|hide).*(?:recording|audio|podcast|spoken|voice|\bcall\b)|profanity/,
  /false starts?|fillers?|stutters?|\bums\b|\buhs\b|(?:edit|remove|delete|cut).*(?:by words|by text|by editing|from (?:my |the )?transcript|words? from|mistakes|bad take|flubs?)/,
  /(?:audio|clip|quote|recording|spoken|evidence|call|promis).*(?:context|proof|timestamp|promis|evidence|padding)|(?:proof|promis|evidence|timestamped quote|context around).*(?:call|clip|record|said|audio|quote|meeting)|clip the proof/,
];

const RE_NORM = /[\W_]+/g;
const RE_G0 = /\btransparent\b|remove (?:the )?(?:white )?background|white outline/;
const RE_G1A = /\btranscri(?:be|ption)\b/;
const RE_G1B = /speaker|diari|said what/;
const RE_G2A = /support ticket/;
const RE_G2B = /anonym|hide|redact|mask/;
const RE_G2C = /screenshots?/;
const RE_G3A = /\b(?:clip|excerpt)\b/;
const RE_G3B = /part|section|where/;
const RE_G3C = /context|proof|evidence|promis/;
const RE_G4A = /\b(?:redact|hide|mask)\b.*\b(?:email|phone|address)\b/;
const RE_G4B = /alias|recording|audio|spoken|across/;
const RE_G5A = /\b(?:clip|cut|trim|keep)\b.*\b(?:before|after)\b/;
const RE_G5B = /proof|context/;

const AC_ALPHA = 32; // power of 2 for fast (state << 5) indexing; symbols 0=sep, 1..26=a..z, 27=digit
const CHAR_MAP = new Uint8Array(128);
for (let c = 97; c <= 122; c++) CHAR_MAP[c] = c - 96;
for (let c = 65; c <= 90; c++) CHAR_MAP[c] = c - 64;
for (let c = 48; c <= 57; c++) CHAR_MAP[c] = 27;

let acTrans, acOut, acExact;

function initAC() {
  const exactPats = [
    "spanish",
    "dedup|de dup",
    "reconcil|missing receipt",
    "fillable|autofill|pdf form",
    "searchable|text layer",
    "handwrit|hand writ|cursive|written by hand|penmanship",
    "",
    "product photos",
    "aliases|pseudonym|private copy|fake name|placeholder|restore names",
    "support ticket|bug report|repro steps|reproduction steps|steps to reproduce|report a bug|support case",
    "bids|contractors",
    "screenshot search",
    "cite|citation|find the source|source passage|page number|which page|page reference|which file|which document|which pdf|supporting evidence",
    "listening queue|playlist",
    "survey|respondents|customer feedback|customer reviews|customer complaints",
    "applause|clapping|barking|laughter|sound event",
    "diaris|diariz|who said|who spoke|speaker labels|speaker turn|speaker separation|speaker changes",
    "bleep|profanity",
    "false start|filler|stutter",
    "clip the proof",
  ];
  const triggers = [
    "translat",
    "duplicate|contact|lead|address book|mailing list",
    "receipt",
    "fill|populate|reuse|repeat|complete",
    "pdf",
    "",
    "face|everyone|crowd|people|bystander|student|kid",
    "product|listing|shop|merchandise|catalog",
    "names|clients",
    "screenshot",
    "estimate|quote",
    "screenshot",
    "pdfs|documents|clause|passage|mention|says",
    "articles|pdfs|documents|sections",
    "customer|complaint|ratings|feedback|reviews",
    "bark|laugh|sound|music|doorbell|siren|cheer|clap",
    "speaker|customer|guest|interviewer|one side|interviewee",
    "mute|redact|mask|censor|hide",
    "ums|uhs|by words|by text|by editing|transcript|word from|words from|mistakes|bad take|flub",
    "context|proof|timestamp|promis|evidence|padding",
    // Guards 0..5 -> bits 20..25
    "transparent|background|white outline",
    "transcribe|transcription",
    "support ticket",
    "clip|excerpt",
    "email|phone|address",
    "before|after",
  ];
  const next = [new Int32Array(AC_ALPHA).fill(-1)];
  const out = [0];
  const exact = [0];
  const insert = (rows, target, alsoOut) => {
    for (let i = 0; i < rows.length; i++) {
      if (!rows[i]) continue;
      const bit = 1 << i;
      for (const pat of rows[i].split("|")) {
        let s = 0;
        for (let k = 0; k < pat.length; k++) {
          const c = pat.charCodeAt(k);
          const sym = c === 32 ? 0 : c - 96;
          let ns = next[s][sym];
          if (ns === -1) {
            ns = next.length;
            next[s][sym] = ns;
            next.push(new Int32Array(AC_ALPHA).fill(-1));
            out.push(0);
            exact.push(0);
          }
          s = ns;
        }
        target[s] |= bit;
        if (alsoOut) out[s] |= bit;
      }
    }
  };
  insert(exactPats, exact, true);
  insert(triggers, out, false);

  const nStates = next.length;
  const trans = new Int32Array(nStates * AC_ALPHA);
  const fail = new Int32Array(nStates);
  const queue = [];
  for (let sym = 0; sym < 27; sym++) {
    const ns = next[0][sym];
    if (ns !== -1) {
      trans[sym] = ns;
      queue.push(ns);
    }
  }
  for (let head = 0; head < queue.length; head++) {
    const s = queue[head];
    const f = fail[s];
    out[s] |= out[f];
    exact[s] |= exact[f];
    const sOff = s << 5;
    const fOff = f << 5;
    for (let sym = 0; sym < 27; sym++) {
      const ns = next[s][sym];
      if (ns !== -1) {
        trans[sOff + sym] = ns;
        fail[ns] = trans[fOff + sym];
        queue.push(ns);
      } else {
        trans[sOff + sym] = trans[fOff + sym];
      }
    }
  }
  acTrans = trans;
  acOut = new Int32Array(out);
  acExact = new Int32Array(exact);
}

export function workflowIntent(q) {
  if (!acTrans) initAC();
  const raw = typeof q === "string" ? q : String(q);
  const rawLen = raw.length;
  if (!rawLen) return;

  const trans = acTrans;
  const out = acOut;
  const exactArr = acExact;
  let state = 0;
  let mask = 0;
  let exactMask = 0;
  let inSep = false;
  let s = null;
  const scanLen = rawLen > 512 ? 512 : rawLen;
  for (let i = 0; i < scanLen; i++) {
    const c = raw.charCodeAt(i);
    if (c >= 128) {
      // Non-ASCII fallback: exact .toLowerCase().slice(0, 512) semantics
      const low = raw.toLowerCase();
      s = low.length > 512 ? low.slice(0, 512) : low;
      state = 0;
      mask = 0;
      exactMask = 0;
      inSep = false;
      for (let j = 0; j < s.length; j++) {
        const ch = s.charCodeAt(j);
        if (ch >= 97 && ch <= 122) {
          inSep = false;
          state = trans[(state << 5) + (ch - 96)];
          mask |= out[state];
          exactMask |= exactArr[state];
        } else if (ch >= 48 && ch <= 57) {
          inSep = false;
          state = 0;
        } else if (!inSep) {
          inSep = true;
          state = trans[state << 5];
          mask |= out[state];
          exactMask |= exactArr[state];
        }
      }
      break;
    }
    const sym = CHAR_MAP[c];
    if (sym === 0) {
      if (!inSep) {
        inSep = true;
        state = trans[state << 5];
        mask |= out[state];
        exactMask |= exactArr[state];
      }
    } else if (sym === 27) {
      inSep = false;
      state = 0;
    } else {
      inSep = false;
      state = trans[(state << 5) + sym];
      mask |= out[state];
      exactMask |= exactArr[state];
    }
  }

  let m = mask & 0xfffff;
  if (!m) return;

  let text = null;
  const g = mask >>> 20;
  if (g) {
    text = (s ?? (rawLen > 512 ? raw.slice(0, 512) : raw).toLowerCase()).replace(RE_NORM, " ");
    if ((g & 1) && RE_G0.test(text)) return;
    if ((g & 2) && RE_G1A.test(text) && !RE_G1B.test(text)) return;
    if ((g & 4) && RE_G2A.test(text) && RE_G2B.test(text) && !RE_G2C.test(text)) return;
    if ((g & 8) && RE_G3A.test(text) && RE_G3B.test(text) && !RE_G3C.test(text)) return;
    if ((g & 16) && RE_G4A.test(text) && !RE_G4B.test(text)) return;
    if ((g & 32) && RE_G5A.test(text) && !RE_G5B.test(text)) return;
  }

  while (m) {
    const bit = m & -m;
    const i = 31 - Math.clz32(bit);
    m ^= bit;
    if ((exactMask & bit) !== 0) return INTENT_IDS[i];
    if (text === null) text = (s ?? (rawLen > 512 ? raw.slice(0, 512) : raw).toLowerCase()).replace(RE_NORM, " ");
    if (INTENT_RES[i].test(text)) return INTENT_IDS[i];
  }
}
