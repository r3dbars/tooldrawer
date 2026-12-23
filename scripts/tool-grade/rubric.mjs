// A deterministic copy of the Tool Definition Quality Score (TDQS) rubric that MCP
// directories use to grade tool definitions. The dimensions, weights, anchors,
// rounding and tiers follow the published spec; the scoring of each dimension is
// done with text rules instead of an LLM, so it runs in `npm run check`.
// docs/tool-grading.md lists the sources, the rules and the calibration.
// Pure functions only: the package tests import this file too.

export const DIMENSIONS = [
  ["purpose_clarity", 25],
  ["usage_guidelines", 20],
  ["behavioral_transparency", 20],
  ["parameter_semantics", 15],
  ["conciseness_structure", 10],
  ["contextual_completeness", 10],
];

export const SHORT = {
  purpose_clarity: "purpose",
  usage_guidelines: "usage",
  behavioral_transparency: "behavior",
  parameter_semantics: "params",
  conciseness_structure: "concise",
  contextual_completeness: "complete",
};

// p / q rounded half-up to one decimal in integer arithmetic, as the spec defines it.
export const round1 = (p, q) => Math.floor((20 * p + q) / (2 * q)) / 10;

export function tdqs(scores) {
  let hundredths = 0;
  for (const [key, weight] of DIMENSIONS) hundredths += scores[key] * weight;
  return round1(hundredths, 100);
}

export function tier(score) {
  if (score >= 3.5) return "A";
  if (score >= 3.0) return "B";
  if (score >= 2.0) return "C";
  if (score >= 1.0) return "D";
  return "F";
}

// Pairs of calls a model could confuse: an agent could pick either for the same
// request because they take the same kind of input and give a similar kind of
// result. Each pair must be told apart on both sides by a sentence such as
// "For a transcript use transcribe_audio." Pairs whose descriptions read alike
// are added by text similarity (see overlapReport), listed or not.
export const NEAR_SIBLINGS = [
  // Hiding private details
  ["redact", "private_copy"], ["redact", "blur_faces"], ["redact", "support_ticket"], ["redact", "client_check"],
  ["blur_faces", "erase"],
  // Speech to text
  ["transcribe_audio", "caption"], ["transcribe_audio", "speaker_turns"], ["transcribe_audio", "youtube_transcript"],
  ["caption", "translate_subtitles"], ["caption", "youtube_transcript"],
  // Finding and cutting audio
  ["clip", "clip_proof"], ["clip", "edit_audio"], ["clip", "find_sound"], ["clip_proof", "find_sound"], ["clip", "takes"],
  ["edit_audio", "bleep"], ["edit_audio", "clean_audio"], ["bleep", "clean_audio"],
  ["edit_video", "clean_audio"], ["add_captions", "edit_video"], ["add_captions", "transcribe_audio"], ["reframe_video", "edit_video"], ["reframe_video", "add_captions"],
  ["find_moments", "edit_video"], ["find_moments", "reframe_video"], ["find_moments", "transcribe_audio"],
  ["identify_speakers", "transcribe_audio"], ["identify_speakers", "find_moments"],
  ["remove_music", "clean_audio"], ["remove_music", "edit_video"],
  // Reading documents
  ["extract", "searchable_pdf"], ["extract", "handwriting"], ["extract", "spreadsheet"], ["extract", "charts"],
  ["spreadsheet", "missing_receipts"], ["spreadsheet", "charts"],
  ["find_screenshot", "find_source"], ["find_screenshot", "extract"],
  // Photos
  ["cutout", "grab"], ["cutout", "erase"], ["grab", "erase"], ["cutout", "product_photos"],
  ["trace", "dumpling"],
  // Speech output
  ["read_aloud", "audiobook"], ["read_aloud", "listening_queue"], ["audiobook", "listening_queue"],
  // Text work
  ["compare", "compare_estimates"], ["cluster", "feedback"], ["cluster", "fit_thread"], ["compare", "client_check"],
  // Library calls
  ["find_tool", "open_tool"], ["read_aloud", "open_tool"],
  // Local stdio server
  ["transcribe", "youtube_transcript"], ["transcribe", "clean_audio"], ["transcribe", "identify_speakers"], ["ocr", "redact"],
  ["remove_music", "clean_audio"], ["find_moments", "reframe_video"], ["find_moments", "edit_video"],
  ["convert_image", "image_info"], ["convert_image", "upscale"],
];

const STOP = new Set((
  "a an the and or of to in on for with by as at is are be been it its this that these those from into your you " +
  "their them they one each any all only then there more can cannot may might use used call calls called user users " +
  "person panel panels interactive opens open opened chooses choose chosen pick picks processed processing device devices files " +
  "file save saves saved run runs ran local locally here so if when not no do does than also just which what who how " +
  "about before after until while within without per own such like other another same new copy copies get gets returns " +
  "return link web weburl tool tools tooldrawer server chat"
).split(" "));

export const sentencesOf = (text) => String(text ?? "").trim().split(/(?<=[.?!])\s+(?=["'(A-Z{0-9])/).filter(Boolean);

const words = (text) => String(text ?? "").toLowerCase().match(/[a-z][a-z0-9]*(?:_[a-z0-9]+)*/g) ?? [];
const stem = (w) => w.replace(/(ies)$/, "y").replace(/(ing|ed|es|s)$/, "").replace(/(.)\1$/, "$1");

export function contentWords(text, callNames = new Set()) {
  return words(text).filter((w) => !STOP.has(w) && !callNames.has(w) && w.length > 2).map(stem);
}

// Sentences of the form "For <case> use <call>." that name a served sibling.
export function siblingPointers(description, served, self) {
  const found = new Map();
  for (const sentence of sentencesOf(description)) {
    for (const match of sentence.matchAll(/\b(?:use|call|try)\s+([a-z][a-z0-9_]*)\b/g)) {
      const name = match[1];
      if (name === self || !served.has(name)) continue;
      const before = sentence.slice(0, match.index).trim().split(/\s+/).filter(Boolean);
      // A pointer must carry its case: "For a transcript use transcribe_audio."
      const conditioned = before.length >= 2;
      if (!found.has(name) || conditioned) found.set(name, { sentence, conditioned });
    }
  }
  return found;
}

const TASK_VERBS = new Set((
  "add align balance batch blur bleep build center change check clean combine compare convert copy cover crop cut " +
  "describe detect draw edit enlarge erase estimate export extract fill find fit flag get group hear hide identify " +
  "label lift line list look make mark match measure merge mute narrate pick play predict pull put rank read record " +
  "redact reduce remove rename replace save scan search see show sort speak split straighten summarize swap tag take " +
  "tap trace transcribe translate trim turn upscale write"
).split(" "));
const UI_LEAD = /^(open|call|use|choose|pick|for|when|in|if|please|this|the tool|select|tap|click)\b/i;

// What the call itself does, as opposed to what the person does in the panel.
const CALL_BEHAVIOR = /\b(opens? (?:a|an|the|one)?\s?(?:[a-z-]+ ){0,3}(?:panel|editor|player|viewer|library)|(?:the )?panel opens|opens no panel|returns?\b|only opens|nothing (?:runs|is processed|is changed)|the call (?:itself )?(?:changes|processes|edits|uploads|writes|runs) nothing)/i;
const WHERE_RUNS = /\b((?:never|not) uploaded|no network|server (?:looks? up|fetch(?:es)?)|on the device|on (?:the user's|their|your) device|locally|on this (?:computer|machine)|local (?:file|path|machine)|(?:reaches|sent to|sends?|fetch(?:es)?|looks? up)\b[^.]*\bserver|leaves? (?:the|this) (?:machine|device|computer)|offline)\b/i;
const CAVEAT = /\b(can (?:be )?(?:miss|missed|hide|change|merge|wash|switch|disagree|misread|pair|differ|look)|may (?:be )?missed|works? best|can miss|may miss|may|might|estimate[sd]?|approximate|up to|at most|only\b|cannot|can't|check\b|limit|English|Spanish|unlocked|must|requires?|needs?|fails?|merge into|wash out|can change)\b/i;
// Verbs that change content in place. With readOnlyHint they read as a contradiction
// unless the description says the call itself changes nothing.
const IN_PLACE = /\b(mute[sd]?|bleeps?|erase[sd]?|brush(?:es)? away|paint(?:s)? over|delete[sd]?|overwrite[sd]?|replac(?:e|es|ed|ing)|swap(?:s|ped)?|redact(?:s|ed)?|blur(?:s|red)?|mask(?:s|ed)?|cover(?:s|ed)?|trim(?:s|med)?|cut(?:s)?|remov(?:e|es|ed|ing))\b/i;
const RECONCILED = /\b(originals? (?:file |recording |photo )?never changes?|processes nothing|original(?:s)? (?:file |files |recording |photo |image )?(?:is |are |stays? |remains? )?(?:never |not )?(?:changed|unchanged|untouched|kept)|never (?:changes|edits|touches) the original|(?:the )?call (?:itself )?(?:changes|edits|writes|deletes|processes|saves) nothing|changes no file|edits no file|(?:saves?|exports?|downloads?) (?:a |an )?(?:new|separate|edited|flattened|masked|cleaned)?\s?cop(?:y|ies)|as a new file|into a new file)\b/i;
const DATA_FLOW = /\b(downloads? only when|saves? or sends|saved or sent|reach(?:es)? (?:chat|the (?:\w+ )?server)|(?:never|not) uploaded|nothing else is sent|no network|makes no network|leaves? (?:the|this) (?:device|machine|computer)|sends? (?:it|them) to chat|only if the user sends|server looks? up)/i;
const DESTINATION = /\b(stays? on the device|until the user saves|stay there until saved|where (?:the )?results? stays?|kept on the device|reach(?:es)? chat|to chat|in the panel|stays? in the panel|writes?\b|beside the input|downloads?\b|as text\b|returns? (?:text|the|a|matching|path|redactedText|format))/i;
const RESULT = /\b(WAV|MP3|PNG|JPE?G|WebP|GIF|PDF|CSV|TXT|SRT|WebVTT|VTT|JSON|Markdown|transcript|text|subtitles?|captions?|report|list|heatmap|clips?|excerpt|cutout|copy|copies|rows|table|themes?|groups?|ranking|matches|results?|sheet|sticker|audio|images?|voiceover|chapters|timing|cues|summary|link|metadata|dimensions|file path|path|bytes)\b/i;
const INPUT = /\b(photo|photos|image|images|picture|recording|recordings|audio|video|videos|PDF|PDFs|scan|scans|scanned|file|files|screenshot|screenshots|CSV|text|script|document|documents|draft|notes|subtitle|subtitles|video link|YouTube|link|URL|query|tool_id|conversation|receipts|forms?|bids|quotes|estimates|selfie|board|microphone|replies|contacts|list)\b/i;
const FORMAT_OR_LIMIT = /\b(up to|at most|\d[\d,.]*|CSV|PDF|PNG|JPE?G|WebP|WAV|SRT|WebVTT|TXT|Markdown|English|Spanish|fillable|unlocked|one|whole|two|short|long|single)\b/i;
const PANEL_INPUT = /\b(in the panel|the user (?:chooses|picks|pastes|enters|selects|records|adds|marks|taps|drags|paints)|panel opens and the user)\b/i;
// Imperatives that read like UI steps or inputs the schema does not have.
const UI_STEP = /^(pick|enter|choose|paste|drag|adjust|tap|open|select|hold|crop|press|click|brush|paint)\b/i;
// Steps that set values an agent might try to pass as arguments.
const VALUE_STEP = /^(enter|adjust|drag|set|type|paint|brush)\b|\b(?:and|then) (?:adjust|enter|set|drag)\b/i;
const OUTPUT_VERB = /\b(save[sd]?|saving|export(?:s|ed)?|download(?:s|ed)?)\b/i;
const UI_LABEL = /\b(?:choose|select|press|tap|click)\s+(?:the\s+)?["“]?[A-Z][a-z]+(?:\s+[a-z]+){0,3}\b/;
const WHEN = /\b(choose this|use (?:it|this)(?: only)? (?:for|when|to|if|before|after|on)|use only for|use when|best for|use it on|only for|is for\b|for (?:requests|tasks|jobs|cases) (?:to|that|where))/i;
const EXCLUSION = /\b(not for|not to|not when|do not use|don't use|use only|only for|only when|instead)\b/i;

function annotationsOf(tool) {
  const a = tool.annotations ?? {};
  const keys = ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"];
  return { present: keys.some((k) => typeof a[k] === "boolean"), readOnly: a.readOnlyHint === true, destructive: a.destructiveHint === true };
}

// Grade one tool. `context` carries the served call names and this tool's near siblings.
export function gradeTool(tool, { served = new Set(), near = new Set() } = {}) {
  const description = String(tool.description ?? "").trim();
  const notes = {};
  const flags = [];
  const scores = {};
  const props = Object.entries(tool.inputSchema?.properties ?? {});
  if (!description) {
    for (const [key] of DIMENSIONS) scores[key] = 1;
    return finish(tool, scores, { all: "no description" }, ["No Description"]);
  }
  const sentences = sentencesOf(description);
  const lead = sentences[0] ?? "";
  const leadWords = words(lead);
  const pointers = siblingPointers(description, served, tool.name);
  const conditioned = [...pointers.values()].filter((p) => p.conditioned).length;
  const missingNear = [...near].filter((name) => !pointers.get(name)?.conditioned);
  const annotations = annotationsOf(tool);
  const callBehavior = CALL_BEHAVIOR.test(description);
  const where = WHERE_RUNS.test(description);

  // 1. Purpose clarity
  const lower = description.toLowerCase();
  if (lower === tool.name.toLowerCase() || lower === String(tool.title ?? "").toLowerCase().trim()) {
    scores.purpose_clarity = 2; notes.purpose_clarity = "restates the name"; flags.push("Tautological Description");
  } else if (leadWords.length < 6) {
    scores.purpose_clarity = 3; notes.purpose_clarity = "purpose sentence too short to say input and result";
  } else {
    // A launcher's task is opening, so "Open ..." leads open_tool but not other tools.
    const ownVerb = leadWords[0] === tool.name.split("_")[0];
    const verbLed = (TASK_VERBS.has(leadWords[0]) || ownVerb) && (ownVerb || !UI_LEAD.test(lead));
    // With no confusable sibling on this server, a when-to-use sentence does the job of a pointer.
    const distinct = missingNear.length === 0 && (conditioned >= 1 || (near.size === 0 && WHEN.test(description)));
    if (verbLed && distinct) scores.purpose_clarity = 5;
    else {
      scores.purpose_clarity = 4;
      notes.purpose_clarity = !verbLed ? "purpose sentence opens with an instruction, not the task"
        : conditioned === 0 ? "names no sibling, so it is not told apart"
        : "does not tell apart " + missingNear.join(", ");
    }
  }

  // 2. Usage guidelines
  const when = WHEN.test(description);
  const exclusion = EXCLUSION.test(description);
  const uiSteps = sentences.filter((s) => UI_STEP.test(s) && !PANEL_INPUT.test(s)).length;
  // 5 = explicit when, when-not and alternatives: a named alternative plus a
  // when-to-use and a when-not sentence, or two named alternatives.
  if (missingNear.length === 0 && ((conditioned >= 1 && when && exclusion) || conditioned >= 2)) scores.usage_guidelines = 5;
  else if (conditioned >= 1 || (when && exclusion) || sentences.filter((s) => FORMAT_OR_LIMIT.test(s)).length >= 2) {
    scores.usage_guidelines = 4;
    notes.usage_guidelines = missingNear.length ? "no use-instead sentence for " + missingNear.join(", ") : "one alternative and no when-not sentence";
  } else if (uiSteps * 2 >= sentences.length) {
    scores.usage_guidelines = 2; notes.usage_guidelines = "UI steps instead of when to use it";
  } else {
    scores.usage_guidelines = 3; notes.usage_guidelines = "usage only implied; no alternative named";
  }

  // 3. Behavioral transparency, relative to annotations
  const inPlace = IN_PLACE.test(description);
  // A saved result made in the panel is a new file, not a change by the call.
  const reconciled = RECONCILED.test(description) || (/\bpanel\b/i.test(description) && OUTPUT_VERB.test(description));
  if (annotations.readOnly && inPlace && !reconciled) {
    scores.behavioral_transparency = 1;
    notes.behavioral_transparency = `"${description.match(IN_PLACE)[0]}" reads as a change while readOnlyHint is true; say the call changes no file`;
    flags.push("Annotation Contradiction Risk");
  } else {
    let b = annotations.present ? 2 : 1;
    const missing = [];
    if (where) b++; else missing.push("where the work runs");
    if (callBehavior) b++; else missing.push("what the call itself does or returns");
    if (CAVEAT.test(description)) b++; else missing.push("limits");
    // 5 also needs what leaves the device or reaches the chat.
    if (b >= 5 && !DATA_FLOW.test(description)) { b = 4; missing.push("what reaches the chat, a server or the disk"); }
    scores.behavioral_transparency = Math.min(5, b);
    if (missing.length) notes.behavioral_transparency = "missing " + missing.join(", ");
  }

  // 4. Parameter semantics, relative to schema coverage
  const phantom = Math.min(1, sentences.filter((s) => VALUE_STEP.test(s) && !PANEL_INPUT.test(s) && !/\b(pass|omit)\b/i.test(s)).length);
  if (props.length === 0) {
    const empty = /\{\}/.test(description);
    const panelInput = PANEL_INPUT.test(description);
    let p = 4;
    if (empty && panelInput && FORMAT_OR_LIMIT.test(description)) p = 5;
    else notes.parameter_semantics = !empty ? "does not say to call with {}" : "panel inputs or their limits not described";
    if (phantom) { p = Math.max(2, Math.min(p, 4) - phantom); notes.parameter_semantics = "UI steps read like inputs the schema lacks"; }
    scores.parameter_semantics = p;
  } else {
    const described = props.filter(([, s]) => typeof s?.description === "string" && s.description.trim()).length;
    const coverage = described / props.length;
    let p = coverage > 0.8 ? 3 : coverage >= 0.5 ? 2 : 1;
    // +1 when the description adds how arguments work together or when to pass one,
    // which the schema cannot say; +1 when every argument's own description carries
    // a rule, unit, default or example. Naming keys alone earns nothing.
    const keyNames = props.map(([key]) => key);
    const interaction = sentences.some((s) => keyNames.some((key) => new RegExp(`\\b${key}\\b`).test(s)) &&
      /\b(pass|omit|only|one of|wins?|when|default|instead|exactly|unless|if)\b/i.test(s));
    const rich = props.every(([, s]) => /\b(omit|optional|default|required|e\.g\.|such as|only|one of|format|https?|id|path|pixels?|seconds|milliseconds|\d+)\b/i.test(String(s?.description ?? "")));
    if (interaction) p++;
    if (rich && coverage === 1) p++;
    if (phantom) p = Math.max(1, p - phantom);
    scores.parameter_semantics = Math.min(5, p);
    const why = [];
    if (coverage < 1) why.push(`${props.length - described} argument(s) undocumented`);
    if (!interaction) why.push("description never says when to pass or omit an argument");
    if (!rich) why.push("an argument description has no rule, unit, default or example");
    if (phantom) why.push("UI steps read like inputs");
    if (why.length) notes.parameter_semantics = why.join("; ");
  }

  // 5. Conciseness and structure
  let c = 5;
  const conciseWhy = [];
  // "Appropriately sized": 500 characters, plus 40 for each argument after the first.
  const allowance = 500 + 40 * Math.max(0, props.length - 1);
  if (description.length > allowance + 200) { c -= 2; conciseWhy.push(`${description.length} characters (allowance ${allowance})`); }
  else if (description.length > allowance) { c -= 1; conciseWhy.push(`${description.length} characters (allowance ${allowance})`); }
  if (description.length < 80) { c -= 1; conciseWhy.push("under-specified"); }
  if (UI_LEAD.test(lead) && words(lead)[0] !== tool.name.split("_")[0]) { c -= 1; conciseWhy.push("purpose not front-loaded"); }
  if (sentences.some((s) => UI_LABEL.test(s))) { c -= 1; conciseWhy.push("walks through UI buttons"); }
  if (sentences.some((s) => words(s).length < 4)) { c -= 1; conciseWhy.push("telegraphic fragment"); }
  const seen = new Set();
  if (sentences.some((s) => { const k = contentWords(s).sort().join(" "); const dup = k && seen.has(k); seen.add(k); return dup; })) { c -= 1; conciseWhy.push("repeats itself"); }
  scores.conciseness_structure = Math.max(1, c);
  if (conciseWhy.length) notes.conciseness_structure = conciseWhy.join(", ");

  // 6. Contextual completeness (no output schema, so the description must say what comes back)
  let k = 1;
  const kWhy = [];
  if (DESTINATION.test(description)) k++; else kWhy.push("where the result ends up");
  if (RESULT.test(description)) k++; else kWhy.push("result not named");
  if (INPUT.test(description)) k++; else kWhy.push("input not named");
  // Without an output schema, an agent cannot plan its next step unless it knows
  // what the call hands back, so this caps completeness at minimum viable.
  if (callBehavior) k++; else { kWhy.push("what the call returns or opens"); k = Math.min(k, 3); }
  if (props.length && props.some(([, s]) => !s?.description)) { k--; kWhy.push("undocumented argument"); }
  if (tool.outputSchema && Object.keys(tool.outputSchema.properties ?? {}).length) k = Math.max(k, 4);
  scores.contextual_completeness = Math.max(1, Math.min(5, k));
  if (kWhy.length) notes.contextual_completeness = "missing " + kWhy.join(", ");

  return finish(tool, scores, notes, flags);
}

function finish(tool, scores, notes, flags) {
  const score = tdqs(scores);
  const lowest = DIMENSIONS.map(([key]) => key).sort((a, b) => scores[a] - scores[b] || DIMENSIONS.findIndex(([k]) => k === b) - DIMENSIONS.findIndex(([k]) => k === a))[0];
  return {
    name: tool.name, title: tool.title ?? null, chars: String(tool.description ?? "").length,
    scores, notes, flags, tdqs: score, tier: tier(score), lowest,
    smells: DIMENSIONS.map(([key]) => key).filter((key) => scores[key] < 3),
  };
}

// Text similarity between descriptions: TF-IDF cosine over content words, ignoring
// call names and the shared panel wording so only the jobs are compared.
// Sentences that point to a sibling describe the sibling, so they are left out.
export function similarityMatrix(tools) {
  const names = new Set(tools.map((t) => t.name));
  const own = (t) => {
    const pointers = new Set([...siblingPointers(t.description, names, t.name).values()].map((p) => p.sentence));
    return sentencesOf(t.description).filter((s) => !pointers.has(s)).join(" ");
  };
  const docs = tools.map((t) => contentWords(own(t), names));
  const df = new Map();
  for (const doc of docs) for (const w of new Set(doc)) df.set(w, (df.get(w) ?? 0) + 1);
  const n = docs.length;
  const vectors = docs.map((doc) => {
    const tf = new Map();
    for (const w of doc) tf.set(w, (tf.get(w) ?? 0) + 1);
    const v = new Map();
    let norm = 0;
    for (const [w, count] of tf) {
      const weight = (1 + Math.log(count)) * Math.log((n + 1) / (df.get(w) + 0.5));
      v.set(w, weight);
      norm += weight * weight;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [w, x] of v) v.set(w, x / norm);
    return v;
  });
  return (i, j) => {
    let dot = 0;
    for (const [w, x] of vectors[i]) dot += x * (vectors[j].get(w) ?? 0);
    return dot;
  };
}

const purposeSet = (description, names) => new Set(contentWords(sentencesOf(description)[0], names));
const jaccard = (a, b) => {
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  return a.size + b.size === 0 ? 0 : shared / (a.size + b.size - shared);
};

export const SIMILAR_NEAR = 0.22; // descriptions this alike are near siblings even if not listed
export const SIMILAR_DUPLICATE = 0.5; // this alike overlaps whatever the pointers say
export const PURPOSE_DUPLICATE = 0.4; // purpose sentences sharing this share of words overlap

// Near-sibling pairs on one server, and which of them are not told apart.
export function overlapReport(tools, nearPairs = NEAR_SIBLINGS) {
  const served = new Set(tools.map((t) => t.name));
  const sim = similarityMatrix(tools);
  const listed = new Set(nearPairs.filter(([a, b]) => served.has(a) && served.has(b)).map(([a, b]) => [a, b].sort().join("|")));
  const pairs = [];
  for (let i = 0; i < tools.length; i++) {
    for (let j = i + 1; j < tools.length; j++) {
      const [a, b] = [tools[i], tools[j]];
      const key = [a.name, b.name].sort().join("|");
      const similarity = sim(i, j);
      const purpose = jaccard(purposeSet(a.description, served), purposeSet(b.description, served));
      const isListed = listed.has(key);
      if (!isListed && similarity < SIMILAR_NEAR && purpose < PURPOSE_DUPLICATE) continue;
      const aNames = siblingPointers(a.description, served, a.name).get(b.name)?.conditioned ?? false;
      const bNames = siblingPointers(b.description, served, b.name).get(a.name)?.conditioned ?? false;
      const reasons = [];
      if (!aNames) reasons.push(`${a.name} has no "use ${b.name}" sentence`);
      if (!bNames) reasons.push(`${b.name} has no "use ${a.name}" sentence`);
      if (similarity >= SIMILAR_DUPLICATE) reasons.push(`descriptions ${similarity.toFixed(2)} alike`);
      if (purpose >= PURPOSE_DUPLICATE) reasons.push(`purpose sentences share ${(purpose * 100).toFixed(0)}% of words`);
      pairs.push({
        a: a.name, b: b.name, source: isListed ? "listed" : "similar",
        similarity: Number(similarity.toFixed(3)), purpose: Number(purpose.toFixed(3)),
        toldApart: reasons.length === 0, reasons,
      });
    }
  }
  return pairs.sort((x, y) => Number(x.toldApart) - Number(y.toldApart) || y.similarity - x.similarity);
}

export function nearMap(pairs) {
  const map = new Map();
  for (const { a, b } of pairs) {
    if (!map.has(a)) map.set(a, new Set());
    if (!map.has(b)) map.set(b, new Set());
    map.get(a).add(b);
    map.get(b).add(a);
  }
  return map;
}

const NAME_VERBS = new Set((
  "blur bleep caption clean clip cluster compare convert cut edit erase extract fill find fit grab identify open read redact " +
  "remove speak trace transcribe translate upscale"
).split(" "));

// Server coherence from the tool set. Completeness cannot be judged from text rules;
// it stays at the minimum-viable 3 unless a judge run supplies it.
export function coherence(tools, pairs, completeness = 3) {
  const flagged = pairs.filter((p) => !p.toldApart).length;
  // 5 every tool distinct, 4 one or two could be confused, 3 overlap but the
  // descriptions help, 2 unclear boundaries, 1 tools that read the same.
  const open = pairs.filter((p) => !p.toldApart);
  const helped = open.filter((p) => !p.reasons.some((r) => r.startsWith(p.a + " has")) || !p.reasons.some((r) => r.startsWith(p.b + " has"))).length;
  const alike = open.some((p) => p.similarity >= SIMILAR_DUPLICATE || p.purpose >= PURPOSE_DUPLICATE);
  const disambiguation = flagged === 0 ? 5 : flagged <= 2 ? 4 : alike ? 1 : helped * 2 >= flagged ? 3 : 2;
  const verbLed = tools.filter((t) => NAME_VERBS.has(t.name.split("_")[0])).length / Math.max(1, tools.length);
  const cased = tools.every((t) => /^[a-z][a-z0-9_]*$/.test(t.name));
  const naming = !cased ? 2 : verbLed >= 0.9 ? 5 : verbLed >= 0.75 ? 4 : verbLed >= 0.5 ? 3 : 2;
  const n = tools.length;
  const count = n >= 50 ? 1 : n >= 26 ? 2 : n >= 16 ? 3 : n >= 3 ? 5 : n === 2 ? 3 : 2;
  const score = round1(disambiguation + naming + count + completeness, 4);
  return { disambiguation, naming_consistency: naming, tool_count: count, completeness, flagged, verb_led_share: Number(verbLed.toFixed(2)), score, tier: tier(score) };
}

// Grade a whole server the way the directory rolls it up.
export function gradeServer(tools, { nearPairs = NEAR_SIBLINGS, completeness } = {}) {
  const served = new Set(tools.map((t) => t.name));
  const pairs = overlapReport(tools, nearPairs);
  const near = nearMap(pairs);
  const graded = tools.map((tool) => gradeTool(tool, { served, near: near.get(tool.name) ?? new Set() }));
  const tenths = graded.map((g) => Math.round(g.tdqs * 10));
  const sum = tenths.reduce((a, b) => a + b, 0);
  const min = Math.min(...tenths);
  const descriptionQuality = round1(6 * sum + 4 * tenths.length * min, 100 * tenths.length);
  const coh = coherence(tools, pairs, completeness);
  const overall = round1(7 * Math.round(descriptionQuality * 10) + 3 * Math.round(coh.score * 10), 100);
  return {
    tools: graded, pairs,
    summary: {
      toolCount: tools.length,
      meanTdqs: round1(sum, 10 * tenths.length), minTdqs: min / 10,
      descriptionQuality, descriptionTier: tier(descriptionQuality),
      coherence: coh, overall, overallTier: tier(overall),
      overlaps: pairs.filter((p) => !p.toldApart).length,
    },
  };
}
