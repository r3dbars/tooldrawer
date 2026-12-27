// A new listing has no hand-written job vocabulary. Look for its operation
// and target in the user's words, independently of the word model.
import { matchingBoundaries, normalizeBoundaryText } from "../tools/search-boundary.js";

const synonyms = new Map();
for (const group of [
  "remove erase delete strip", "extract pull rip grab", "combine merge join stitch concatenate",
  "wire wires",
  "separate split", "shrink compress smaller", "add put insert place", "detect identify recognize",
  "image photo photograph picture pic", "video footage movie film", "audio sound",
  "person people stranger tourist bystander photobomber passerby", "hide redact mask",
  "word writing", "subtitle caption sub", "timestamp timestamps stamp stamps timing timecode", "change convert transform",
  "retime delay shift offset nudge", "jpg jpeg", "blur pixelate censor", "summarize summary condense", "text txt",
]) {
  const words = group.split(" ");
  for (const word of words) synonyms.set(word, words[0]);
}

function root(word) {
  const w = word.replace(/(?<=[a-z]{2}[^s])s$/, "");
  return (synonyms.get(w) ?? w).replace(/(?<=[a-z]{4})(?:ing|ed|e)$/, "");
}

function words(text) {
  return normalizeBoundaryText(text).trim().split(/ +/).filter(Boolean);
}

const common = new Set(words("a an the this my me you i with on of in from for to into and or as is by can want need " +
  "make tool fix clean open use file device save export get give create turn convert format new short long local locally " +
  "image audio video pdf text voice clip recording track wav mp3 mp4 mov jpg png song music podcast").map(root));
const medium = new Map();
for (const group of ["video mov mp4 webm webcam reel vlog", "image jpg png selfie screenshot portrait",
  "audio wav mp3 flac podcast recording song music", "pdf"]) {
  const [name, ...formats] = words(group).map(root);
  for (const w of [name, ...formats]) medium.set(w, name);
}

const verbs = new Set(words("add remove extract detect blur combine separate").map(root));
const opposite = [["remove", "add"], ["remove", "blur"], ["combine", "separate"], ["blur", "sharpen"], ["shrink", "enlarge"]]
  .flatMap(([a, b]) => [[root(a), root(b)], [root(b), root(a)]]);

function listing(tool) {
  const title = words(tool.name);
  const vocabulary = new Map();
  for (const [list, weight] of [[words(tool.examplePrompt), 1], [words(tool.tagline), 2],
    [words(tool.tags.join(" ")), 3], [title, 4]]) {
    for (const w of list) vocabulary.set(root(w), weight);
  }
  const media = new Set([...vocabulary.keys(), ...words(tool.category).map(root)].map(w => medium.get(w)).filter(Boolean));
  // A person behind whom a background is removed is not a removal target.
  const [target] = tool.tagline.toLowerCase().split(/ (?:from|behind|without|while|around|keeping) /);
  const targets = new Set(words(target).map(root));
  return { tool, vocabulary, action: root(title[0]), media, targets };
}

// A rule can describe many unrelated jobs. Check it on just the words this
// listing explains. Keep the user's wording so a synonym in the listing still
// lets "photobomber" satisfy a person-removal rule. Do not retire from a
// model vote after stripping a shared verb: "identify the song" must not
// count as covered by a language-id listing that only knows "identify".
const connective = /^(?:a|an|the|from|to|into|as|in|of|on|out|my|this|it|by|seconds?|minutes?|ms|later|earlier|forward|back|\d+)$/;
const GRAB_BAG_RULES = new Set([
  "code", "writing", "question", "make-audio", "make-image", "make-video",
  "analysis", "shopping", "external-action", "file-management", "document-statistics",
]);

function covers(item, tokens, rules, _modelAgrees) {
  if (!rules.length) return true;
  const known = tokens.filter(w => item.vocabulary.has(root(w)) || item.media.has(medium.get(root(w))) || connective.test(w));
  const projection = " " + known.join(" ") + " ";
  const generalized = " " + tokens.map(w => (
    item.vocabulary.has(root(w)) || item.media.has(medium.get(root(w))) || connective.test(w) ? w : "object"
  )).join(" ") + " ";
  return rules.every(({ rule, id }) => {
    if (rule.test(projection)) return true;
    if (GRAB_BAG_RULES.has(id)) return false;
    return item.vocabulary.has("object") && rule.test(generalized);
  });
}

// A shared noun is not evidence for the opposite operation. Check the
// leading verb and its immediate object rather than incidental words later
// in the request ("join the video files but keep the original audio").
function conflicts(item, phrase) {
  const main = phrase.replace(/^(?:please |can you |could you |i want to |i need to )+/, "");
  const verb = root(main.split(" ", 1)[0]);
  if (opposite.some(([a, b]) => verb === a && item.action === b)) return true;
  if (/^(?:write|rewrite|compose|reverse) /.test(main) && !item.vocabulary.has(verb)) return true;
  const edit = main.match(/^(?:shrink|compress|crop|merge|combine|join|stitch|rotate|stabilize) (?:a |an |my |this |the |these |those )?(\w+)\b/);
  if (edit) {
    const source = medium.get(root(edit[1]));
    if (source && !item.media.has(source)) return true;
  }
  const target = main.match(/^(?:mute|blur|remove|delete|erase|add|crop) (?:the |a |an |my |these |this )?(\w+) (?:from|on|out of|in|to) /)?.[1];
  return Boolean(target && !item.vocabulary.has(root(target)) && !item.vocabulary.has("object"));
}

function index(entries, curated) {
  const counts = new Map();
  for (const { vocabulary } of entries) {
    for (const w of vocabulary.keys()) counts.set(w, (counts.get(w) ?? 0) + 1);
  }
  const weights = new Map();
  for (const [w, count] of counts) weights.set(w, Math.log(1 + entries.length / count));
  return { candidates: entries.filter(item => !curated(item.tool.id)), weights };
}

export function capabilityMatcher(tools, curated) {
  if (tools.every(t => curated(t.id))) return null;
  const entries = tools.map(listing);
  const all = index(entries, curated);
  const listings = new Map(all.candidates.map(item => [item.tool.id, item]));
  const incompatible = (query, tool) => {
    const item = listings.get(tool.id);
    return item && conflicts(item, normalizeBoundaryText(query).trim());
  };
  const match = (query, scope, leader, named, terms, model) => {
    if (!named) {
      const { strong } = terms.scoreTerms(query);
      if (strong.has(model) || model === "unsupported" && strong.has(leader)) return;
    }
    const tokens = words(query);
    const phrase = tokens.join(" ");
    if (/\b(?:not|instead of|rather than|don t|compose|clone|impersonate|imitate)\b/.test(phrase)) return;
    const keys = new Set(tokens.map(root));
    if (/\b(?:paint out|take out|get rid of)\b/.test(phrase)) keys.add(root("remove"));
    const verb = [...keys].find(w => verbs.has(w));
    const object = phrase.match(/\b(?:remove|erase|delete|strip|blur|add|put|insert) (?:\w+ ){0,3}?(\w+) (?:from|in|to|on|out of|off) /)?.[1];
    const exhaustive = /\b(?:export|save|extract) (?:all|every|each)\b/.test(phrase);
    const steps = named ? phrase.split(/ (?:and then|then|and) /) : [];
    const inputs = [...keys].map(w => medium.get(w)).filter(Boolean);
    const rules = named ? matchingBoundaries(query, terms.boundaryRules) : [];
    if (named && !rules.some(r => r.id === named.id)) return;

    const { candidates, weights } = scope ? index(entries.filter(t => scope[t.tool.id]), curated) : all;
    let best, top = 0;
    for (const item of candidates) {
      if (inputs.length && !inputs.some(m => item.media.has(m))) continue;
      // One named refusal can cover several actions. No single match can
      // retire it using an action from one clause and a medium from another.
      if (steps.length > 1 && steps.some(step => conflicts(item, step) ||
        /^(?:add|remove|delete|rotate|crop|shrink|compress|sign|translate)\b/.test(step) &&
        !item.vocabulary.has(root(step.split(" ", 1)[0])))) continue;
      if (opposite.some(([a, b]) => keys.has(a) && item.action === b)) continue;
      if (verb && named && !item.vocabulary.has(verb)) continue;
      if (named && object && !item.targets.has(root(object)) && (item.vocabulary.get(root(object)) ?? 0) < 3) {
        // An arbitrary object can be named more precisely by the user. Only
        // generalize that noun if every refusal still describes the same job.
        const general = " " + phrase.replace(" " + object + " ", " object ") + " ";
        if (!item.vocabulary.has("object") || !rules.every(({ rule }) => rule.test(general))) continue;
      }
      if (named && exhaustive && !/\b(?:all|every|each)\b/.test(item.tool.tagline)) continue;
      let score = 0, hits = 0, anchors = 0;
      for (const w of keys) {
        const weight = item.vocabulary.get(w);
        if (!weight || common.has(w)) continue;
        score += weight * weights.get(w);
        if (weight >= 3) anchors++;
        hits++;
      }
      // At least one job word must be in the name or tags. Require two
      // including the action to overrule a model vote for a curated job.
      const action = keys.has(item.action);
      const agrees = model === item.tool.id;
      if (!anchors) continue;
      if (!named && hits === 1 && (!inputs.length || verb) && !agrees) continue;
      if (!named && curated(model) && !(anchors >= 2 && action)) continue;
      if (action) score += 4;
      if (agrees) score += 3;
      if (score > top && !conflicts(item, phrase) && covers(item, tokens, rules, agrees)) {
        best = item.tool;
        top = score;
      }
    }
    return best;
  };
  return { match, incompatible };
}
