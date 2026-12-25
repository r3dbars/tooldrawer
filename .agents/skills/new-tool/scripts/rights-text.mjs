// One vocabulary for use restrictions, shared by the intake screen (what a model
// card says) and rights clearance (what the reviewer wrote down), so a finding
// that would block intake can never clear rights.

const NC_TEXT_RE = /\bcc[\s_-]?by[\s_-]?nc(?:[\s_-]?(?:sa|nd))?\b|\battribution[\s_-]+non[\s_-]?commercial(?:[\s_-]+(?:share[\s_-]?alike|no[\s_-]?deriv(?:ative)?s))?\b|\bnon[\s_-]?commercial\s+(?:only|use\s+only|purposes?\s+only|research|(?:public\s+)?licen[cs]e)\b|\b(?:for|strictly|restricted\s+to|limited\s+to)\s+(?:(?:academic|research|educational|personal)\s+(?:and|or)\s+)?non[\s_-]?commercial\b|\bnot\s+(?:for|permitted\s+for|licensed\s+for|allowed\s+for)\s+commercial\b|\bno\s+commercial\s+(?:use|purposes?|exploitation|deployment|distribution|redistribution)\b|(?:^|\n)\s*license\s*:\s*[^\n]*(?:non[\s_-]?commercial|\bcc[\s_-]?by[\s_-]?nc\b)/i;
const NC_DATASET_PATTERNS = [
  { label: "CubiCasa5K / CC BY-NC 4.0", re: /\bcubicasa(?:5k)?\b/i },
  { label: "Manga109 / academic research only", re: /\bmanga109(?:[-_]?s)?\b/i },
];
export const DECLARED_NC_DATASET_PATTERNS = [
  { label: "Cityscapes / non-commercial", re: /\bcityscapes\b/i },
  { label: "CelebA / non-commercial research only", re: /\bceleba(?:[-_]?hq)?\b/i },
];
const TRAINED_NC_DATASET_PATTERNS = [
  { label: "Cityscapes / non-commercial", re: /\b(?:(?:trained|fine[\s-]?tuned|pre[\s-]?trained)\s+(?:partially\s+|entirely\s+)?on|training\s+data(?:sets?)?|dataset)\s*:?(?:[^\n]|\n(?!\s*(?:\n|#))){0,120}\bcityscapes\b/i },
  { label: "CelebA / non-commercial research only", re: /\b(?:(?:trained|fine[\s-]?tuned|pre[\s-]?trained)\s+(?:partially\s+|entirely\s+)?on|training\s+data(?:sets?)?|dataset)\s*:?(?:[^\n]|\n(?!\s*(?:\n|#))){0,120}\bceleba(?:[-_]?hq)?\b/i },
];
const DUAL_USE_COMMERCIAL_RE = /\b(?:both\s+)?(?:commercial\s+(?:and|or)\s+non[\s_-]?commercial|non[\s_-]?commercial\s+(?:and|or)\s+commercial)\b/gi;
const BENCHMARK_EVAL_ONLY_RE = /\b(?:test|val(?:idation)?|dev|held[\s-]?out|benchmark)\s+(?:(?:benchmark|evaluation)\s+)?(?:set|split|data(?:set)?|corpus|samples?)s?\b[^.?!]{0,40}\b(?:for\s+)?evaluation\s+only\b/gi;
const NEGATED_RESTRICTION_RE = /\b(?:not|no\s+longer)\s+(?:restricted|limited)\s+to\s+(?:non[\s_-]?commercial|research|academic|evaluation|educational|personal|internal)(?:[\s-]+(?:use|purposes?))?(?:[\s-]+only)?\b|\bnot\s+(?:research|academic|evaluation|educational|personal)[\s-]+(?:use[\s-]+)?only\b|\b(?:no|zero|excludes?|free\s+of)\s+(?:cc[\s_-]?by[\s_-]?nc(?:[\s_-]?(?:sa|nd))?|non[\s_-]?commercial|proprietary)\s+(?:data(?:sets?)?|corpora|terms|clauses|restrictions?|licen[cs]es?|weights?|models?|software)\b/gi;
const COMPARATIVE_PROPRIETARY_RE = /\b(?:alternatives?\s+to|unlike|versus|vs\.?|competes?\s+with|compared\s+(?:to|with)|outperforms?|beats?|rivals?|matches?|replaces?|replacing|than)\s+(?:(?:closed[\s-]+(?:source|weight)|commercial|expensive|paid|cloud|hosted|vendor)\s+(?:or\s+)?){0,2}proprietary\b/gi;
const NC_DS_TOKEN = "(?:cubicasa(?:5k)?|manga109(?:[-_]?s)?|cityscapes|celeba(?:[-_]?hq)?)";
export const COMPARATIVE_DATASET_RE = new RegExp(
  `\\b(?:unlike|instead\\s+of|rather\\s+than|without|exclud(?:e|es|ing)|not\\s+(?:trained|fine[\\s-]?tuned|pre[\\s-]?trained)\\s+on|no\\s+data\\s+from)\\s+(?:the\\s+)?${NC_DS_TOKEN}(?:(?:\\s*,\\s*|\\s+(?:and|or)\\s+)(?:the\\s+)?${NC_DS_TOKEN})*\\b`,
  "gi",
);
const USE_RESTRICTION_PATTERNS = [
  {
    label: "anti-compete clause",
    re: /\b(?:may\s+not|shall\s+not|not\s+permitted\s+to|prohibited\s+from)\s+(?:deploy|use|distribute|sublicense|reproduce|make\s+available)\b[^.?!]{0,160}\bcompet(?:e|es|ing|ition)\b/i,
  },
  {
    label: "third-party enablement restriction",
    re: /\b(?:may\s+not|shall\s+not|without\s+limitation)\b[^.?!]{0,160}\benabling\s+any\s+third\s+party\s+to\s+(?:develop|deploy|build|use)\b/i,
  },
  {
    label: "restricted deployment scope",
    re: /\bmay\s+(?:deploy|use)\b[^.?!]{0,160}\bsolely\s+(?:for|to)\b[^.?!]{0,160}\b(?:direct\s+end\s+users|internal\s+(?:use|evaluation|research)|personal\s+use)\b|\b(?:restricted|limited)\s+to\s+(?:internal\s+(?:use|evaluation|research)|personal\s+use)\b/i,
  },
  {
    label: "additional conditions beyond permissive license",
    re: /\b(?:apache|mit|bsd)\b[^.?!]{0,120}\bwith\s+(?:the\s+)?following\s+additional\s+(?:conditions|restrictions|terms)\b/i,
  },
  {
    label: "limited-use terms",
    re: /\b(?:(?<!\bnot\s)(?:only|solely|strictly|exclusively)\s+(?:be\s+)?(?:(?:used|provided|available|licensed|released)\s+)?(?:for|by|to|in)|(?:restricted|limited|confined)\s+to)\s+(?:academic|research|educational|personal|internal|university)\b|\b(?:weights?|checkpoints?|models?)\s+(?:(?:are|is)\s+)?(?:(?:provided|available|licen[cs]ed|released)\s+)?for\s+(?:academic|research|educational|personal)\s+(?:use|purposes?|research)\b(?!\s*(?:,|and|or)\s*(?:for\s+)?commercial\b)/i,
  },
  {
    label: "research/evaluation-only restriction",
    re: /\b(?:research|academic|evaluation|educational|personal)(?:[\s/-]+(?:and|or)[\s/-]+(?:research|academic|evaluation|educational|personal)|[\s-]+(?:research|academic|evaluation|educational|personal))*[\s-]+(?:use[\s-]+|purposes?[\s-]+)?only\b/i,
  },
  {
    label: "commercial or redistribution prohibition",
    re: /\bnot\s+(?:for|permitted\s+for|licensed\s+for|allowed\s+for)\s+(?:production|redistribution|commercial(?:\s+use)?)\b|\bno\s+(?:commercial\s+)?redistribution\b|\bcommercial\s+(?:use|redistribution|distribution|deployment|exploitation)(?:\s+of\b[^.?!]{0,50})?\s+(?:is\s+)?(?:strictly\s+)?(?:prohibited|forbidden|disallowed|not\s+permitted|not\s+allowed)\b|\b(?:redistribution|distribution)\s+(?:of\b[^.?!]{0,50}\s+)?(?:is\s+)?(?:strictly\s+)?(?:prohibited|forbidden|disallowed|not\s+permitted|not\s+allowed)\b|\b(?:cannot|may\s+not|shall\s+not|must\s+not|not\s+permitted\s+to)\s+(?:be\s+)?(?:used|distributed|redistributed|deployed|use|distribute|redistribute|deploy|sublicense)\b[^.?!]{0,80}\b(?:commercially|for\s+commercial|in\s+production)\b|\bprohibited\s+without\s+(?:a\s+)?(?:(?:paid|commercial|enterprise|written|separate|prior)\s+){1,2}(?:licen[cs]e|contract|agreement|permission)\b|\bcommercial\s+(?:use|redistribution|distribution|deployment|exploitation)(?:\s+of\b[^.?!]{0,50})?\s+requires?\s+(?:a\s+)?(?:(?:paid|commercial|enterprise|separate|written|prior)\s+){0,2}(?:licen[cs]e|contract|agreement|permission)\b|\bgeo[\s-]?restricted\b/i,
  },
  {
    label: "proprietary terms",
    re: /\bproprietary\s+(?:weights|model\s+weights|licen[cs]e|terms|software|model|only)\b|\b(?:weights|model|software)\s+(?:is|are)\s+proprietary\b/i,
  },
];
export const sanitizeForRestrictionScan = text => String(text ?? "")
  .replace(DUAL_USE_COMMERCIAL_RE, "commercial")
  .replace(BENCHMARK_EVAL_ONLY_RE, "benchmark split")
  .replace(NEGATED_RESTRICTION_RE, "unrestricted")
  .replace(COMPARATIVE_PROPRIETARY_RE, "closed");
// An exclusion at pretraining says nothing about data put back during tuning.
export function restrictedDataReintroduced(text) {
  const restricted = /\b(?:non[\s_-]?commercial|cc[\s_-]?by[\s_-]?nc|research[- ]only)\s+(?:training\s+)?(?:corpus|corpora|data(?:sets?)?|images?|samples?)\b/i;
  const reference = "(?:it|them|(?:that|those|this|these|the) (?:same |excluded )?(?:corpus|corpora|data(?:sets?)?|images?|samples?))";
  const returned = new RegExp("\\b(?:(?:included|used|added|reintroduced|reused|trained on|fine[- ]?tuned on) " + reference
    + "|" + reference + " (?:was |were |is |are )?(?:later )?(?:included|used|added back|reintroduced|reused))\\b", "i");
  const normalized = String(text).replace(/\s+/g, " ");
  if (!/\b(?:excluded|removed|omitted|dropped|filtered|left out|held out|kept out|without)\b/i.test(normalized)) return false;
  const first = restricted.exec(normalized);
  if (!first) return false;
  for (const clause of normalized.slice(first.index + first[0].length).split(/[.;!?]|\b(?:but|however)\b/i)) {
    const match = returned.exec(clause);
    if (match && !/\b(?:not|never|without)\b/i.test(clause.slice(0, match.index))) return true;
  }
  return false;
}

export const hasNcText = text => NC_TEXT_RE.test(sanitizeForRestrictionScan(text));
export const matchUseRestrictions = text => {
  const clean = sanitizeForRestrictionScan(text);
  return USE_RESTRICTION_PATTERNS.filter(p => p.re.test(clean)).map(p => p.label);
};
export const matchNcDatasets = (text, { allowComparativeStrip = false } = {}) => {
  const cleaned = allowComparativeStrip ? String(text ?? "").replace(COMPARATIVE_DATASET_RE, "other") : String(text ?? "");
  const hits = NC_DATASET_PATTERNS.filter(p => p.re.test(cleaned)).map(p => p.label);
  if (allowComparativeStrip) {
    for (const p of TRAINED_NC_DATASET_PATTERNS) {
      if (p.re.test(cleaned)) hits.push(p.label);
    }
  }
  return [...new Set(hits)];
};

// Rights clearance reads a reviewer's own sentences, which often name a restriction
// to rule it out ("carries no noncommercial terms"). Each hit is therefore checked
// for a denial in the same clause before it counts.
const LIMITED_USE = "(?:research|academic|scholarly|university|evaluation|internal|educational|personal|hobby|non[\\s_-]?production|non[\\s_-]?profit|not[\\s-]for[\\s-]profit)";
const LICENSE_WORD = "(?:licen[cs](?:e|es|ing)|agreement|contract|subscription|permission|approval)";
const COMMERCIAL_USE = "commercial\\s+(?:use|usage|deployment|distribution|redistribution|exploitation)";
const PAID = "(?:(?:signed|separate|prior|written|paid|commercial|enterprise|explicit)\\s+){1,3}";
const EVIDENCE_PATTERNS = [
  { label: "noncommercial terms", re: /\b(?:cc[\s_-]*)?by[\s_-]?nc\b|\bnon[\s_-]?commercial(?:ly)?\b/i },
  { label: "proprietary terms", re: /\bproprietary\b/i },
  { label: "limited-use terms", re: new RegExp(
    `\\b(?:limited|restricted|confined)\\s+to\\s+(?:[\\w-]+\\s+){0,3}?${LIMITED_USE}\\b`
    + `|\\b(?:licen[cs]ed|released|permitted|allowed|provided|available|granted|approved|usable|use(?:\\s+is)?)\\s+(?:(?:only|solely|exclusively|strictly)\\s+)?(?:for|in|within)\\s+(?:[\\w-]+\\s+){0,2}?${LIMITED_USE}\\b`
    + `|\\b(?:only|solely|exclusively|strictly)\\s+be\\s+used\\s+(?:for|in|within)\\s+(?:[\\w-]+\\s+){0,2}?${LIMITED_USE}\\b`
    + `|\\bbe\\s+used\\s+(?:only|solely|exclusively|strictly)\\s+(?:for|in|within)\\s+(?:[\\w-]+\\s+){0,2}?${LIMITED_USE}\\b`
    + `|\\b(?:only|solely|exclusively|strictly)\\s+for\\s+(?:[\\w-]+\\s+){0,2}?${LIMITED_USE.replace("evaluation|", "")}\\b`
    + `|\\b(?:is|are)\\s+for\\s+(?:[\\w-]+\\s+){0,2}?${LIMITED_USE.replace("evaluation|", "")}\\s+(?:use|purposes?)\\b`
    + `|\\b(?:research|academic|evaluation|trial|internal[\\s-]use)[\\s-]+(?:licen[cs]e|agreement)\\b`
    + `|\\binternal[\\s-]+(?:evaluation|use|testing|research)\\s+(?:restrictions?|terms|limits?|clauses?)\\b`, "i") },
  { label: "separate commercial permission", re: new RegExp(
    `\\b(?:requir(?:es?|ed|ing)|needs?|subject\\s+to|contingent\\s+on|depends\\s+on)\\s+(?:an?\\s+|the\\s+)?${PAID}${LICENSE_WORD}\\b`
    + `|\\b${PAID}${LICENSE_WORD}\\s+(?:is\\s+|are\\s+|must\\s+be\\s+)?(?:required|needed|necessary|mandatory|purchased|obtained|signed)\\b`, "i") },
  { label: "commercial use prohibited", re: new RegExp(
    `\\b${COMMERCIAL_USE}\\b[^.;]{0,40}\\b(?:(?:not|never)\\s+(?:permitted|allowed|granted|licen[cs]ed|cleared|covered)|(?<!\\b(?:not|never|neither)\\s)(?:prohibited|forbidden|disallowed|barred|excluded))\\b`
    + `|(?:\\b(?:not|never|cannot)|n't)\\s+(?:[\\w-]+\\s+){0,2}?(?:permit|allow|grant|include|cover|authori[sz]e|licen[cs]e)(?:s|d|ed|ted)?\\s+(?:[\\w-]+\\s+){0,3}?${COMMERCIAL_USE}\\b`
    + `|\\b(?:forbid|prohibit|disallow|bar|ban|exclude|restrict)s?\\s+(?:[\\w-]+\\s+){0,3}?${COMMERCIAL_USE}\\b`, "i") },
  { label: "separate commercial permission", re: new RegExp(
    `\\b${COMMERCIAL_USE}\\b[^.;]{0,40}\\b(?:only\\s+(?:with|under|after|by|if)\\b(?![^.;]{0,40}\\b(?:attribution|notices?|credit)\\b(?![^.;]*\\b(?:fee|paid|payment|permission|agreement)\\b))|(?:requires?|needs?|costs?)\\s+(?!no\\b|nothing\\b)(?:an?\\s+)?(?:[\\w-]+\\s+)?(?:fee|payment|royalt(?:y|ies)|${LICENSE_WORD}))\\b`, "i") },
  { label: "separate commercial permission", re: new RegExp(
    `\\bcommercial\\s+licen[cs](?:es?|ing)\\s+(?:is|are)\\s+(?:sold|available|offered|negotiated)\\s+separately\\b`
    + `|\\b(?:commercial\\s+users?|compan(?:y|ies)|business(?:es)?|enterprises?)\\s+(?:(?:must|should|(?:need|have|has)s?\\s+to)\\s+(?:buy|pay|purchase|obtain|acquire|get|contact|ask)|pays?)\\b`
    + `|\\b(?:obtain|buy|purchase|acquire|get)\\s+(?:an?\\s+|the\\s+)?${PAID}${LICENSE_WORD}\\b`
    + `|\\bfree\\s+(?:only\\s+)?for\\s+(?:hobby(?:ists?)?|personal|students?|individuals?|academics?|research(?:ers)?)\\b`, "i") },
  { label: "noncommercial terms", re: NC_TEXT_RE },
  { label: "disputed or unclear terms", re: /\b(?:card|readme|metadata|licen[cs]e)\s+(?:says?|lists?|states?|declares?)\s+([\w.-]+)\s+(?:but|while|whereas)\s+(?:the\s+)?(?:pinned\s+)?(?:licen[cs]e|card|readme|metadata)\s+(?:says?|lists?|states?|declares?)\s+(?!\1\b)[\w-]+/i },
  // Nobody can clear terms that the report itself calls unsettled.
  { label: "disputed or unclear terms", re: /\b(?:disputed|contested|ambiguous|unclear|undetermined|unconfirmed|unverified|contradictory|conflicting|inconsistent)\b|\b(?:could\s+not|cannot|couldn't|can't)\s+(?:be\s+)?(?:confirm|verify|determine|establish)(?:ed|d)?\b|\b(?:nobody|no\s+one)\s+(?:has\s+)?(?:checked|confirmed|verified|reviewed)\b|\b(?:did|do|does)\s+not\s+agree\b|\blicen[cs]es?(?:\s+(?:files?|texts?|terms))?\s+(?:disagree|conflict|contradict)|\b(?:has|have|with|carr(?:y|ies))\s+no\s+(?:stated\s+|declared\s+)?licen[cs]e\s*(?:[.;,]|$|file\b|text\b)|\bno\s+licen[cs]e\s+(?:(?:file|text)\s+)?(?:was|is|could\s+be)\s+(?:found|given|stated|listed|declared)|\blicen[cs]e\s+(?:is|was)\s+(?:not\s+(?:stated|given|listed|declared|known|found)|missing|unstated)|\bthere\s+is\s+no\s+licen[cs]e\s+(?:file|text)?\s*for\b|\b(?:does|do|did)(?:\s+not|n\x27t)\s+(?:include|have|state|name|carry)\s+(?:an?\s+|any\s+|its\s+)?licen[cs]e\b|\bunlicen[cs]ed\b|\blicen[cs]e\b[^.;]{0,60}\b(?:do|does)\s+not\s+match\b|\ball\s+rights\s+reserved\b/i },
  ...USE_RESTRICTION_PATTERNS,
];
const DENIAL_RE = /\b(?:no|not|never|none|nothing|nobody|neither|nor|without|zero|lacks?|rather\s+than|free\s+(?:of|from)|excludes?|excluding|\w+n't|cannot)\b((?:\s+[\w'/.-]+){0,6})\s*$/i;
// A denial does not reach past these words ("not permitted beyond noncommercial use"),
// and a second negative or a failed removal turns it around ("cannot run without the SDK").
const DENIAL_BREAK_RE = /(?<!-)\b(?:beyond|except|unless|outside|than|only|just|merely|that|which|because|since|so|it|they|hide|omit|mention|without|avoid|remove|exclude|drop|filter|strip|waive|lift|replace|eliminate|separate|modify|alter|change|edit|patch|rewrite|affect|disclose|mean|matter|changes?|made|touch|attribution|credits?|statically|ship|bundle|needed|required)\b/i;
const DENIAL_UNDONE_RE = /^(?:\s+(?:terms?|clauses?|restrictions?|conditions?|limits?|images?|data|files?|weights?|code|packages?))?\s+(?:(?:was|were|is|are|has\s+been|have\s+been|could\s+be)\s+)?(?:waived|lifted|removed|dropped|excluded|resolved|filtered)\b/i;
// "no research-only, noncommercial or field-of-use clauses" denies the whole list.
const DENIED_LIST_RE = /\b(?:no|without|zero|free\s+(?:of|from)|excludes?|excluding|neither)((?:[\s,]+[\w'/.-]+){0,10}[\s,]*)$/i;
const LIST_BREAK_RE = /\b(?:exists?|appl(?:y|ies)|is|are|was|were|has|have|had|but|with|under|uses?|carry|carries)\b/i;
const LIST_CONTINUES_RE = /^(?!\s*(?:v?\d[\d.]*\s*)?or\s+(?:later|newer|any\s+later)\b)[\w\s-]{0,40}(?:,|\s(?:or|nor)\b)/i;
// "No warranty, noncommercial or academic use" lists what is granted, not what is denied.
const LIST_GRANTS_RE = /^[\w\s,-]{0,60}?(?<![\w-])(?:use|only)(?![\w-])/i;
const DENIED_AFTER_RE = /^\s*(?:(?:terms?|clauses?|restrictions?|conditions?|limits?|limitations?|licen[cs]es?|code|packages?|data(?:sets?)?|sources?|images?|recordings?|samples?)\s*)?(?::\s*none\b|(?:was|were|is|are|do|does|did)\s*(?:not|n't)\s+(?:apply|found|present|detected|used|exist)\b|and\s+found\s+none\b)/i;
// Data that was taken out is gone. A license or notice that was taken out changes nothing.
const DATA_REMOVED_RE = /^\s*(?:data(?:sets?)?|sources?|images?|recordings?|samples?|photos?|clips?|files?|rows?)\s+(?:was|were)\s+(?:excluded|removed|dropped)\b(?!.*\b(?:but|although|though|however|still|unchanged|later)\b)/i;
const ALSO_COMMERCIAL_RE = new RegExp(`^(?:\\s*(?:,|and|or|/)\\s*${LIMITED_USE})*(?:\\s+(?:use|purposes?))?\\s*(?:,\\s*(?:and\\s+|or\\s+)?|and\\s+|or\\s+|as\\s+well\\s+as\\s+)(?:for\\s+)?commercial\\b`, "i");
const OTHER_VARIANT = "(?:other|another|different|sibling|unused|older|earlier)\\s+(?:[\\w-]+\\s+)?(?:variants?|models?|versions?|checkpoints?|rows?|releases?|repos(?:itories)?|baselines?)";
const OTHER_SUBJECT_RE = new RegExp(`^(?!.*\\b(?:unlike|this|these|our|selected|pinned|chosen)\\b).*\\b${OTHER_VARIANT}\\b`, "i");
const APPLIES_TO_OTHER_RE = new RegExp(`\\b(?:appl(?:y|ies)|refers?|belongs?)\\s+only\\s+to\\s+(?:an?\\s+|the\\s+)?${OTHER_VARIANT}\\b`, "i");

// A restricted component that was taken out and does not ship. Both halves must be stated
// as fact in one sentence, and nothing may follow that qualifies them.
const COMPONENT = "(?:dependenc(?:y|ies)|packages?|librar(?:y|ies)|plugins?|modules?|scripts?|demos?|examples?|codecs?|decoders?|encoders?|sdks?)";
const PLACE = "(?:\\s+(?:in|with|from|to)\\s+(?:(?:the|our|any|this)\\s+)?(?:[\\w-]+\\s+)?(?:app|bundle|package|build|release|tool|product|users?))?";
const NOT_SHIPPED = `(?:(?:it|they)\\s+)?(?:(?:is|are|was|were)\\s+)?(?:not|never|no\\s+longer|isn't|aren't|wasn't|weren't)\\s+(?:shipped|bundled|distributed|included)${PLACE}\\s*[.;!]?\\s*$`;
const REMOVED_AFTER_RE = new RegExp(
  `^(?:\\s+(?!weights?\\b|models?\\b|data)[\\w.-]+){0,2}?\\s+${COMPONENT}\\s+(?:was|were|is|are|has\\s+been|have\\s+been)\\s+(?:(?:fully|completely|entirely)\\s+)?(?:removed|deleted|dropped|uninstalled)${PLACE}(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${NOT_SHIPPED}`, "i");
const REMOVED_BEFORE_RE = /^\s*(?:we\s+)?(?:removed|deleted|dropped|uninstalled)\s+(?:(?:the|an?|all|every)\s+)?(?:(?!weights?\b|models?\b|data)[\w.-]+\s+){0,2}$/i;
const REMOVED_THEN_RE = new RegExp(
  `^(?:\\s+(?!weights?\\b|models?\\b|data)[\\w.-]+){0,2}?\\s+${COMPONENT}${PLACE}(?:\\s*,\\s*(?:and\\s+)?|\\s+and\\s+)${NOT_SHIPPED}`, "i");
const BECAUSE_REMOVED_RE = new RegExp(
  `^(?:\\s+(?!weights?\\b|models?\\b|data)[\\w.-]+){0,2}?\\s+${COMPONENT}\\s+(?:(?:is|are)\\s+not|isn't|aren't)\\s+(?:shipped|bundled|distributed|included)${PLACE}\\s+because\\s+(?:it|they)\\s+(?:was|were)\\s+(?:removed|deleted|dropped)\\s*[.;!]?\\s*$`, "i");
const REMOVAL_DOUBT_RE = /\b(?:if|whether|unless|until|once|when|should|must|may|might|could|will|would|claims?|says?|unclear|unsure|assum(?:e|es|ed|ing)|not|never|nobody|plan(?:s|ned)?|supposedly|reportedly)\b/i;
const REMOVAL_UNDONE_RE = /\b(?:still|remains?|kept|retain(?:s|ed)?|stays?)\b|\b(?:download|fetch|install|load|pull)(?:s|es|ed)?\s+(?:it|them)\b|\b(?:download|fetch|install|load|pull)\w*\b[^.;]{0,40}\b(?:first|demand|runtime|startup|launch|separately|later)\b|\b(?:re-?(?:added|installed|introduced|instated)|restored|added\s+back)\b/i;

const PUT_BACK = "(?:fetched|downloaded|loaded|installed|pulled|streamed|compiled|linked|embedded|built|ported|served|bundled|shipped|included)";
/** Whether another sentence brings the removed component back, by its name or as "it". */
function comesBack(after, whole) {
  const [, first, noun] = new RegExp(`^(?:\\s+([\\w.-]+))*?\\s+(${COMPONENT})\\b`, "i").exec(after) ?? [];
  const names = [first, first ? null : noun].filter(Boolean).map((name) => name.toLowerCase());
  const sentences = whole.split(/(?<=[.;!?])\s+|\n+/);
  return sentences.some((sentence, i) => {
    if (/\b(?:not|never|no\s+longer)\b|n't\b/i.test(sentence) || !new RegExp(`\\b${PUT_BACK}\\b`, "i").test(sentence)) return false;
    if (names.some((name) => sentence.toLowerCase().split(/[^\w.-]+/).map((word) => word.replace(/\.$/, "")).includes(name))) return true;
    return i > 0 && /\b(?:removed|deleted|dropped|uninstalled)\b/i.test(sentences[i - 1])
      && new RegExp(`^\\s*(?:it|they|(?:its|their)\\s+(?!weights?\\b|models?\\b)\\w+)\\s+(?:is|are|gets?)\\s+(?:\\w+\\s+)?${PUT_BACK}\\b`, "i").test(sentence);
  });
}

function isRemoved(before, clause, after, whole) {
  if (REMOVAL_UNDONE_RE.test(whole) || comesBack(after, whole)) return false;
  return ((REMOVED_AFTER_RE.test(after) || BECAUSE_REMOVED_RE.test(after)) && !REMOVAL_DOUBT_RE.test(before))
    || (REMOVED_BEFORE_RE.test(clause) && REMOVED_THEN_RE.test(after) && !REMOVAL_DOUBT_RE.test(before));
}

const clauseBefore = text => text.split(/[,:;()\u2013\u2014]|\s-\s|\b(?:but|and|however|yet|while|although)\b/i).at(-1) ?? "";

const SHIPS_IT_RE = /\b(?:we|our|app|tool|bundle|package|release|build|product|default|still|both|also)\b[^.;]{0,40}\b(?:ship|bundl|includ|distribut|us(?:e|es|ing)\b|load|embed|deploy)/i;
const SHIPS_THAT_RE = /\b(?:ship|bundle|include|distribute|use|load|embed|deploy)(?:s|d)?\s+(?:it|them|that\s+(?:one|version|model))\b/i;
const REPLACED_BEFORE_RE = /^\s*(?:we\s+)?(?:replaced|swapped(?:\s+out)?)\s+(?:(?:the|an?|all|our)\s+)?(?:[\w-]+\s+)?$/i;
const REPLACED_AFTER_RE = /^(?:\s+[\w-]+){1,2}\s+(?:with|for|by)\s+(?:an?\s+|the\s+)?(?:[\w-]+\s+)?(?:mit|apache(?:-2\.0)?|bsd(?:-\d-clause)?|isc|cc0(?:-1\.0)?)(?:[\s-]+licen[cs]ed)?(?:\s+(?!wrapper|shim|binding|interface|front)[\w-]+){0,2}\s*[.;!]?\s*$/i;

// "which we bundle" after the name means the thing is here, whatever came before it.
const HERE_AFTER_RE = /\b(?:we|it|they|app|tool|which|that)\s+(?:still\s+)?(?:ships?|bundles?|includes?|uses?|loads?|distributes?|is\s+(?:shipped|bundled))\b/i;

function isDenied(before, clause, after) {
  if (HERE_AFTER_RE.test(after)) return false;
  if (DENIED_AFTER_RE.test(after) || DATA_REMOVED_RE.test(after)) return true;
  const denial = DENIAL_RE.exec(clause);
  if (denial) return !DENIAL_BREAK_RE.test(denial[1]) && !DENIAL_UNDONE_RE.test(after);
  const list = DENIED_LIST_RE.exec(before);
  return Boolean(list) && !LIST_BREAK_RE.test(list[1]) && !DENIAL_BREAK_RE.test(list[1]) && !LIST_GRANTS_RE.test(after)
    && (/\b(?:or|nor)\b/i.test(list[1]) || LIST_CONTINUES_RE.test(after)) && !DENIAL_UNDONE_RE.test(after);
}

// Another version's terms, as long as nothing says that version ships here.
function isOtherVersion(sentence, clause, after, whole) {
  return (OTHER_SUBJECT_RE.test(clause) || APPLIES_TO_OTHER_RE.test(after))
    && !SHIPS_IT_RE.test(sentence) && !SHIPS_THAT_RE.test(whole);
}

function isReplaced(clause, after, whole) {
  return REPLACED_BEFORE_RE.test(clause) && REPLACED_AFTER_RE.test(after) && !REMOVAL_UNDONE_RE.test(whole);
}

/**
 * Restrictions a rights report admits to, as { label, text }. Empty means none were
 * found in the wording; a person still has to verify the claim itself.
 */
export function findAdmittedRestrictions(text, { trainingData = false } = {}) {
  const patterns = [
    ...EVIDENCE_PATTERNS,
    ...NC_DATASET_PATTERNS,
    ...(trainingData ? DECLARED_NC_DATASET_PATTERNS : TRAINED_NC_DATASET_PATTERNS),
  ];
  const found = [];
  if (trainingData && restrictedDataReintroduced(text)) found.push({ label: "possible reuse of restricted training data", text: text.slice(0, 160) });
  // A permissive notice quoted in full ends its copyright line this way.
  const notice = /\b((?:mit|bsd(?:-\d-clause)?|apache(?:[\s-]2\.0)?|isc|zlib)\b[^\n]{0,80}?)\bcopyright\b[^.;]{0,80}[.;,]?\s*all\s+rights\s+reserved\b/gi;
  for (const raw of String(text ?? "").replace(notice, "$1").split(/(?<=[.;!?])\s+|\n+/)) {
    const sentence = sanitizeForRestrictionScan(raw).replace(COMPARATIVE_DATASET_RE, "other data");
    for (const { label, re } of patterns) {
      for (const match of sentence.matchAll(new RegExp(re.source, "gi"))) {
        const before = sentence.slice(0, match.index);
        const after = sentence.slice(match.index + match[0].length);
        const clause = clauseBefore(before);
        if (isDenied(before, clause, after)) continue;
        // Training data stays in the weights, so removing a package never excuses it.
        if (!trainingData && (isRemoved(before, clause, after, String(text)) || isReplaced(clause, after, String(text)))) continue;
        if (label === "limited-use terms" && ALSO_COMMERCIAL_RE.test(after)) continue;
        // Another variant's license never excuses the data this model was trained on.
        if (!trainingData && isOtherVersion(sentence, clause, after, String(text))) continue;
        found.push({ label, text: raw.trim().slice(0, 160) });
        break;
      }
    }
  }
  return found;
}

// Licenses with reciprocal, share-alike or field-of-use terms. Model discovery sends this
// family to review (discover-models/scripts/evaluate.mjs). Naming one is not a legal finding.
const VERSION = "(?:[\\s_-]*v?\\d+(?:\\.\\d+)*\\+?)?(?:-(?:only|or-later)\\b)?";
const COPYLEFT_RE = new RegExp(
  `(?<![a-z])(?:gnu\\s+)?[al]?gpl${VERSION}(?![a-z])`
  + `|\\b(?:gnu\\s+)?(?:(?:affero|lesser|library)\\s+)?general\\s+public\\s+licen[cs]e${VERSION}|\\bgnu\\s+(?:affero\\s+|lesser\\s+)?public\\s+licen[cs]e${VERSION}`
  + `|\\bgfdl\\b${VERSION}|\\bfree\\s+documentation\\s+licen[cs]e\\b`
  + `|\\bcc[\\s_-]?(?:by[\\s_-]?)?(?:nc[\\s_-]?)?(?:sa|nd)\\b${VERSION}|\\bshare[\\s_-]?alike\\b${VERSION}|\\bno[\\s_-]?derivatives\\b`
  + `|\\b(?:eupl|sspl|mpl|osl|cddl|epl|odbl|cecill|busl|ms-rl|cdla-sharing)\\b${VERSION}|\\bserver\\s+side\\s+public\\s+licen[cs]e\\b|\\bmozilla\\s+public\\s+licen[cs]e\\b`
  + `|\\b(?:business\\s+source|elastic|responsible\\s+ai)\\s+licen[cs]e\\b${VERSION}|\\b(?:[\\w-]{1,30}-)?open\\s?rail(?:[+-]*\\w+)*`
  + `|\\b(?:eclipse|open\\s+software|european\\s+union|common\\s+development\\s+and\\s+distribution)\\s+(?:public\\s+)?licen[cs]e\\b${VERSION}|\\bopen\\s+(?:database|data\\s+commons\\s+open\\s+database)\\s+licen[cs]e\\b`
  + `|\\bartistic\\s+licen[cs]e\\b${VERSION}|\\bbigscience\\s+rail\\b`
  + `|\\bsil\\s+open\\s+font\\s+licen[cs]e\\b${VERSION}|\\bofl(?:-\\d\\.\\d)?\\b`
  + `|\\b(?:llama|gemma)[\\s-]*[\\d.]*\\s+(?:community\\s+)?(?:licen[cs]e|terms)\\b`
  + `|\\bcopyleft\\b|\\bviral(?=[^.;]{0,20}licen)|\\breciprocal(?=\\s*(?:,|-?licen|(?:or|and|terms)\\b))`, "gi");

// A mention counts unless the sentence has one of the plain forms below, read from start
// to end. "No changes were made to the GPL package" has a "no" and rules nothing out.
const LICENSES = "\u00a7";
const LICENSED_THING = "(?:[\\s-]+(?:licen[cs]ed|licen[cs]es?|terms|clauses?|code|sources?|packages?|dependenc(?:y|ies)|librar(?:y|ies)|components?|modules?|files?|parts?|material|data|text|images?|ones?|matches))*";
const PLACE_IN = "(?:\\s+(?:anywhere\\s+)?(?:in|among|across)\\s+(?:(?:the|our|this|its)\\s+)?[\\w.-]+(?:\\s+(?:tree|bundle|list|packages?|dependencies|files?|modules?))?)?";
const END = "\\s*(?:[.;:,)!]|$)";
const PLAIN_END_RE = new RegExp(`^${LICENSED_THING}(?:\\s+(?:(?:is|are|was|were)\\s+)?(?:found|present|detected|used|shipped|bundled|included|listed)|\\s+ships?|\\s+(?:apply|applies|exists?))?${PLACE_IN}${END}`, "i");
const PART = "(?:dependenc(?:y|ies)|packages?|librar(?:y|ies)|components?|modules?|files?|parts?|assets?|licen[cs]es)";
const NONE_BEFORE_RE = new RegExp(
  "(?:\\b(?:no|zero|neither|not(?:\\s+an?)?)\\s+|\\bnon-)$"
  + `|\\b(?:(?:no|zero|neither)\\s+(?:[\\w-]+\\s+)?${PART}|none(?:\\s+of\\s+(?:(?:the|our|its|these|those)\\s+)?(?:(?:[\\w-]+\\s+)?${PART}|them))?|nothing${PLACE_IN})\\s+(?:is|are|uses?|carry|carries|has|have|contains?|depends?\\s+on|falls?\\s+under)\\s+(?:licen[cs]ed\\s+)?(?:under\\s+(?:the\\s+)?)?(?:(?:any|an?)\\s+)?$`
  + "|\\b(?:is|are|do|does|did)(?:\\s+not|n't)\\s+(?:(?:contain|find|include|use|carry|have|bundle|ship|link|depend\\s+on|licen[cs]ed\\s+under|under)\\s+)?(?:(?:any|an?)\\s+)?$", "i");
const WITHOUT_BEFORE_RE = /^(?!.*(?:\b(?:not|never|cannot|no|nothing|none)\b|n't\b)).*\b(?:without|free\s+(?:of|from)|rather\s+than)\s+(?:(?:any|an?)\s+)?$/i;
const NONE_AFTER_RE = new RegExp(`^${LICENSED_THING}(?:\\s*:\\s*(?:none|0|zero|no)(?:\\s+(?:matches|hits|found|packages|files))?|,?\\s+(?:and|but)\\s+(?:we\\s+)?found\\s+none|\\s+(?:is|are|was|were)(?:\\s+not|n't)\\s+(?:found|present|detected))${PLACE_IN}${END}`, "i");
const UNSURE_RE = /\b(?:if|whether|unless|until|unclear|unsure|assum\w+|claims?|might|may|should|could|cannot|probably|likely|supposedly|but|except|besides|although|though|however|yet|still|only|apart|does|do)\b|\bnot\s+(?:sure|clear|certain|true)\b/i;
const PERMISSIVE_NAME = "(?:mit|apache(?:[\\s-]2(?:\\.0)?)?|bsd(?:-\\d-clause)?|isc|cc0(?:-1\\.0)?|zlib)";
const COMPATIBLE_WITH_RE = new RegExp(`\\bcompatib(?:le|ility)\\s+with\\s+(?:(?:the|both|all|either)\\s+)?(?:${PERMISSIVE_NAME}\\s*(?:,|and|or)\\s*)*$`, "i");
const COMPATIBLE_END_RE = new RegExp(`^(?:\\s+(?:projects?|code|software|terms|licen[cs]es?))?(?:${END}(?!\\s*(?:which|that|and|as|so)\\b)|\\s+and\\s+is\\b)`, "i");
const COMPATIBLE_AFTER_RE = new RegExp(`^[\\s-]*(?:compatible|friendly)(?:\\s+(?:licen[cs]es?|terms))?${END}(?!\\s*(?:which|that|and|as|so)\\b)`, "i");
const RIVAL_RE = /^\s*(?:an?|the|another)\s+(?:rival|competing|unrelated|separate)\s+(?:tool|app|project|product|model)\b/i;
const ONLY_COMPARED_RE = /\bonly\s+compared\b|\bcompared\s+only\b/i;
const VERSION_HERE_RE = /\b(?:pinned|current|this|selected|chosen|newer|latest)\b/i;
const IN_THE_BUILD_RE = /\b(?:that|it|which|one)\b[^.;]{0,30}\b(?:wasm|bundle|build|app|release|worker)\b/i;

function isRuledOut(before, name, after, sentence, whole, trainingData) {
  const rest = after.replace(PLAIN_END_RE, "");
  if (/\s0$/.test(name)) return true; // "GPL 0, MIT 14" counts packages
  if ((NONE_BEFORE_RE.test(before) || WITHOUT_BEFORE_RE.test(before)) && PLAIN_END_RE.test(after)
    // "None of these is GPL, the codec is."
    && !UNSURE_RE.test(rest) && !/\b(?:is|are)\s*[.;]?\s*$/i.test(rest) && !UNSURE_RE.test(clauseBefore(before).replace(NONE_BEFORE_RE, ""))) return true;
  if (NONE_AFTER_RE.test(after) && !UNSURE_RE.test(before) && !UNSURE_RE.test(after.replace(NONE_AFTER_RE, ""))) return true;
  if (COMPATIBLE_AFTER_RE.test(after) || (COMPATIBLE_WITH_RE.test(before) && COMPATIBLE_END_RE.test(after))) return true;
  if (trainingData) return false;
  if (RIVAL_RE.test(sentence) && ONLY_COMPARED_RE.test(whole) && !SHIPS_THAT_RE.test(whole)) return true;
  const clause = clauseBefore(before);
  return isRemoved(before, clause, after, whole) || isReplaced(clause, after, whole)
    || (isOtherVersion(sentence, clause, after, whole) && /^\s*(?:licen[cs]ed)?\s*[.;]?\s*$/i.test(after)
      && VERSION_HERE_RE.test(whole) && !IN_THE_BUILD_RE.test(whole));
}

/** Each reciprocal license a text names for something not ruled out, removed or replaced. */
export function findCopyleft(text, { trainingData = false } = {}) {
  const found = [];
  // License files wrap their own names across lines.
  const whole = String(text ?? "").replace(/\b([al]\.?)?g\.p\.l\b\.?/gi, (_, kind = "") => kind.replace(".", "") + "GPL").replace(/\b(gnu|affero|lesser|library|general|public|mozilla|business|source|elastic|documentation)[ \t]*\n[ \t]*(?=(?:affero|lesser|library|general|public|source|licen[cs]e)\b)/gi, "$1 ");
  for (const sentence of whole.split(/(?<=[.;!?])\s+|\n+/)) {
    const names = [];
    const marked = sentence.replace(COPYLEFT_RE, name => { names.push(name); return LICENSES; });
    if (!names.length || names.length > 200) { if (names.length) found.push({ license: names[0].trim(), text: sentence.trim().slice(0, 160) }); continue; }
    let next = 0;
    // "GPL, LGPL or AGPL" is judged as one list.
    for (const list of marked.matchAll(new RegExp(`${LICENSES}(?:\\s*(?:,\\s*(?:and|or|nor)|,|/|and|or|nor)\\s*(?:(?:any\\s+)?other\\s+)?${LICENSES})*`, "gi"))) {
      const count = list[0].split(LICENSES).length - 1;
      const group = names.slice(next, next += count);
      const before = marked.slice(0, list.index);
      const after = marked.slice(list.index + list[0].length);
      // "Not GPL, LGPL-2.1" rules out the first and names the second.
      if (/\bnot\s+$/i.test(before) && count > 1 && !/\b(?:or|nor|and)\b/i.test(list[0])) group.shift();
      else if (isRuledOut(before, group.at(-1), after, marked, whole, trainingData)) continue;
      for (const name of group) {
        const license = name.replace(/\s+/g, " ").trim();
        if (!found.some(item => item.license.toLowerCase() === license.toLowerCase() && item.text === sentence.trim().slice(0, 160)))
          found.push({ license, text: sentence.trim().slice(0, 160) });
      }
    }
  }
  return found;
}

const PERMISSIVE_LABEL_RE = /^(?:mit(?:-0)?|apache(?:-2\.0)?|bsd(?:-[23]-clause(?:-clear)?)?|isc|0bsd|cc0(?:-1\.0)?|cc-by-\d\.\d|unlicense|zlib|wtfpl|postgresql|ncsa|bsl-1\.0|pddl|cdla-permissive-\d\.\d|openmdw(?:-\d\.\d)?)$/i;
/** A card's license label that is not a plain permissive one. Missing labels go through the review flags. */
export const isUnsettledLabel = label => typeof label === "string" && label.trim() !== "" && !PERMISSIVE_LABEL_RE.test(label.trim().replace(/[\s_]+/g, "-"));

const words = text => String(text ?? "").toLowerCase().normalize("NFKC").match(/[a-z0-9]+/g) ?? [];
const stem = word => word.length > 4 ? word.replace(/(?:ing|ed|es|s|e)$/, "") : word;
// Words that say a check happened without saying what it found.
const FILLER = new Set([
  ..."a an and are as at be been by for from had has have in is it its of on or our per that the then there this to was we were with".split(" "),
  ..."accept acceptable accepted accordingly acknowledged action addressed all already appropriate approved carefully check checked clean cleared closed complete completed concern concerns confirmed correct done everything fine finding flag flagged fully good issue item legit legitimate look looked looks me my manually needed no nothing noted now ok okay passed please problem problems properly resolved resolution result reviewed review satisfactory satisfied seem seems seen step successfully thoroughly verified verify yes".split(" "),
].map(stem));
const LICENSE_ID_RE = /\b(?:mit|apache|bsd|cc0|cc[\s-]by|openmdw|isc|mpl|unlicense)\b|https?:\/\/|\b(?=[a-f\d]*\d)[a-f\d]{7,64}\b/i;

// Approval alone describes a decision, not the evidence behind it.
const APPROVAL_WORDS = new Set("i by human reviewer owner agent project authorized attest attested attestation approval approve rights legal team sign signed off pass training data dependencies terms license permission permissions required necessary approvals authorizations".split(" ").map(stem));
export const approvalOnly = text => words(text).every(word => FILLER.has(stem(word)) || APPROVAL_WORDS.has(stem(word)));

export const resolutionKey = text => words(text).map(stem).filter(word => !FILLER.has(word)).join(" ");

/** True when a resolution only repeats its flag, or says "checked" without a finding. */
export function repeatsFlag(flag, resolution) {
  const asked = new Set(words(flag).map(stem).filter(word => !FILLER.has(word)));
  const said = [...new Set(words(resolution).map(stem))];
  const added = said.filter(word => !FILLER.has(word) && !asked.has(word));
  // "No custom code" answers "Inspect custom code". "No issues" answers nothing.
  const denied = /\bno\s+([a-z0-9]+)/i.exec(resolution);
  if (denied && !FILLER.has(stem(denied[1].toLowerCase())) && !/\bno\b/i.test(flag)) return false;
  if (!added.length) return true;
  const repeated = [...asked].filter(word => said.includes(word)).length;
  if (!asked.size || repeated / asked.size < 0.7) return false;
  return added.length < 3 && !(LICENSE_ID_RE.test(resolution) && !LICENSE_ID_RE.test(flag));
}
