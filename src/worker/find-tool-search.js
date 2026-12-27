// The search behind find_tool: the catalog ranker plus the job vocabulary in
// src/tools/search-terms.js (synonyms, trade words, typos and the evidence a
// request needs before any tool is offered), then the word model in
// src/tools/search-model.js as a second opinion. Kept apart from catalog.js so
// the browser bundles, which also import the catalog, carry neither.
// tests/discovery-bench.mjs measures this function. See docs/search-measurement.md.
import { searchCatalog, speechSearch, transcriptionFirst, wantsCaptionedVideo, wantsVerticalVideo, getToolById, NO_TOOL, TOOLS_CATALOG } from "./catalog.js";
import { isBareFilename, searchFilenames } from "../tools/search-filenames.js";
import { cutsVideoSpeech } from "../tools/video-intent.js";
import * as jobTerms from "../tools/search-terms.js";
import { rankByModel } from "../tools/search-model.js";
import { contradictsJob } from "./search-requirements.js";
import { capabilityMatcher } from "./search-capabilities.js";
import { conversionRequest, rejectUnsupported } from "./search-rejection.js";
export { toolResults } from "../tools/search-boundary-more.js";
export { wantsSubtitles } from "../tools/search-terms.js";

// How much more likely, in log terms, the model's first choice must be than the
// ranker's before it overrules the ranker. Short requests give the model few
// words to go on, so it needs a wider lead there.
const MODEL_MARGIN = 3;
const SHORT_WORDS = 6;
const SHORT_MARGIN = 5;
const LEAD_WEIGHT = 0.2;
const COMPETING_BONUS_LIMIT = 2;
const live = new Map(TOOLS_CATALOG.filter((t) => t.status === "live").map((t) => [t.id, t]));

const capability = capabilityMatcher([...live.values()], jobTerms.hasCuratedTerms);

// Only treat a complete, single outcome as a direct lookup. Leave extra
// clauses (negation, formats, other jobs) intact for the regular ranker.
function outcomeId(query) {
  const task = query.trim().toLowerCase().replace(/\s+/g, " ")
    .replace(/^(?:(?:can|could|would) you |i (?:want|need) (?:you )?to )?(?:please )?/, "")
    .replace(/[.!?]+$/, "").replace(/,? please$/, "");
  const desired = task.replace(/^i (?:want|need) /, "");
  const size = desired.replace(/^make /, "");
  if (/^(?:my |this |the |these )?(?:photos?|images?|pictures?|screenshots?) (?:twice|(?:three|four|[234]) times) (?:as (?:big|large)|(?:its|their) (?:current )?size)$/.test(size)) {
    return "upscale";
  }

  const subject = desired.replace(/^keep /, "").replace(/^i (just|only) (?:want|need) /, "$1 ");
  if (/^(?:just|only) (?:the )?(?:subject|person|product|foreground) (?:in|from|of) (?:my |this |the )?(?:photo|image|picture)$/.test(subject)) {
    return "cutout";
  }

  // On-screen text alone could be a title. Require a link to speech.
  const caption = desired.replace(/^(?:put|show|display) /, "");
  if (/^(?:what (?:(?:they|i|we) say|s?he says)|the spoken words) on (?:the )?screen$/.test(caption) ||
      /^the words on (?:the )?screen (?:as|while) (?:(?:i|we|they) (?:talk|speak)|s?he (?:talks|speaks))$/.test(caption)) {
    return "add-captions";
  }
}

/** find_tool search with a given word model ranker; tests use it for cross-checks. */
export function searchWith(rank) {
  const select = (query, scope, step = false) => {
    let ranked;
    const opinion = () => ranked ??= rank(query);
    const result = search(query, scope, opinion, termsWith(opinion, scope));
    if (!ranked || result.boundary || !result.liveMatches.length) return result;

    // If a chain needs a specific hidden job, the next available class is
    // not a substitute just because it also accepts the file.
    const winner = ranked[0]?.id;
    if (step && scope && live.has(winner) && !scope[winner] && !result.strongCatalog &&
        jobTerms.scoreTerms(query).strong.has(winner)) return { ...result, liveMatches: [], boundary: NO_TOOL };

    // A runner-up may be the only listing that declares the requested
    // conversion direction. Don't let it vouch for an incompatible winner.
    // Keep the scoped list available for any separate follow-up step.
    const fits = tool => !capability?.incompatible(query, tool) &&
      !rejectUnsupported(query, { ...result, liveMatches: [tool] }, ranked, result.liveMatches);
    const [first] = result.liveMatches;
    if (result.liveMatches.length === 1) {
      if (!capability?.incompatible(query, first) && !rejectUnsupported(query, result, ranked)) return result;
    } else {
      // A multi-action request may need two different listings. Check
      // whether the selected first tool also supports the later action
      // before dropping a runner-up that only handles that step.
      const firstFits = fits(first);
      if (/\b(?:and|then)\b/i.test(query)) {
        const start = firstFits ? first : result.liveMatches.slice(1).find(fits);
        if (start) {
          const completes = tool => !rejectUnsupported(query, { liveMatches: [start] }, ranked, [tool]);
          if (!completes(start)) {
            const follow = result.liveMatches.find(completes);
            if (follow) return { ...result, liveMatches: [start, follow] };
            return { ...result, liveMatches: [], boundary: NO_TOOL };
          }
        }
      }
      if (firstFits && !conversionRequest(query)) return result;
      const rest = result.liveMatches.slice(1).filter(fits);
      if (firstFits) return { ...result, liveMatches: [first, ...rest] };
      if (rest.length) return { ...result, liveMatches: rest };
    }
    return { ...result, liveMatches: [], boundary: NO_TOOL };
  };
  // Check the actual proposed tool after conversion and scope handling
  // have had a chance to promote a compatible runner-up.
  const single = capability ? (query, scope, step) => {
    const result = select(query, scope, step);
    const [first] = result.liveMatches;
    if (first && !jobTerms.hasCuratedTerms(first.id) && result.clear && !getToolById(query)
        && contradictsJob(query, first)) return { ...result, liveMatches: [], boundary: NO_TOOL };
    return result;
  } : select;
  return (query, scope) => {
    const id = typeof query === "string" && query.length <= 512 && outcomeId(query);
    if (live.has(id)) return { ...single(id, scope), query };
    if (typeof query === "string" && /\bthen\b/i.test(query) && !getToolById(query)) {
      const steps = query.slice(0, 512).split(/,?\s+(?:and\s+)?then\s+/i);
      const pair = steps.length === 2 && conversionRequest(steps[0]);
      if (pair) return conversionSteps(single, query, scope, steps, pair);
      // Captions dominate the combined ranking. Only restore a requested
      // cut when both jobs match in this edition and the whole request passes.
      if (steps.length === 2 && wantsCaptionedVideo(steps[1]) &&
          !/\b(?:not|don't|don’t|never|without)\b/i.test(steps[0]) && cutsVideoSpeech(jobTerms.normalizeRequest(steps[0]))) {
        const result = single(query, scope);
        if (result.liveMatches[0]?.id !== "add-captions") return result;
        const [edit] = single(steps[0], scope, true).liveMatches;
        if (edit?.id !== "edit-video") return result;
        return { ...result, liveMatches: [edit, ...result.liveMatches.filter(t => t.id !== edit.id)] };
      }
    }
    return single(query, scope);
  };
}

// A protected file isn't an input to the edit. Keep the other clauses
// (including any additional requests) and return the original query to callers.
function subtitleEdit(next) {
  const protection = /\b(?:and |but )?(?:not(?! only)|without (?:touching|changing|editing)|leav(?:e|ing)|keep(?:ing)?|preserv(?:e|ing)|instead of|rather than)\b(?:(?!\b(?:and|but)\b)[^,;])*/gi;
  const file = /\b(?:srt|vtt|subtitles?|output|result|generated|original|video|audio|recording|mp4)\b/i;
  return next.replace(protection, clause => file.test(clause) ? "" : clause).trim() || next;
}

// With two files mentioned, prefer the direct target ("from the video
// with the VTT for reference") to a reference elsewhere in the request.
function editsSubtitle(action) {
  const object = action.match(/\b(?:from|on|in|inside|within|of)\s+(?:\w+\s+){0,5}?\.?(video|audio|recording|mp4|mov|mp3|wav|srt|vtt|subtitles?|output|result)\b/i);
  if (object) return /^(?:srt|vtt|subtitles?|output|result)$/i.test(object[1]);
  return /\b(?:srt|vtt|subtitle (?:file|track)|resulting|generated|output|result|newly created)\b/i.test(action);
}

// A later edit can dominate a combined search and even push the converter
// off the shortlist. Search each explicit step in the same scope. A second
// format change consumes the output, while a separate edit can use the source.
function conversionSteps(single, query, scope, [first, next], [source, target]) {
  const start = single(first, scope, true);
  if (!start.liveMatches.length) return { ...start, query, boundary: start.boundary ?? NO_TOOL };
  // Keep the requested alternatives and any trailing purpose. "Then to
  // MOV or MKV" is one choice. "Then to MOV and MKV" requires both.
  const implied = next.replace(/^(?:(?:convert|turn|change|save|export) (?:it |that |the result )?)?(?:back )?(?:(?:in)?to |as )?(?:an? )?/i, "");
  const hop = `convert ${target} to ${implied}`;
  const explicit = conversionRequest(next);
  const subtitle = /^(?:srt|vtt)$/.test(target);
  let follow = subtitle && !explicit ? subtitleEdit(next) : next;
  let inferred;
  const resultOnly = subtitle ? editsSubtitle(follow) : /\b(?:resulting|generated|output|result|newly created)\b/i.test(next);
  if (!explicit && conversionRequest(hop)) {
    if (/\b(?:and|then)\b/i.test(implied)) return { ...start, query, liveMatches: [], boundary: NO_TOOL };
    follow = hop;
  } else if (/^(?:back )?(?:to|into|as) /i.test(next)) {
    return { ...start, query, liveMatches: [], boundary: NO_TOOL };
  } else if (!explicit && !resultOnly) {
    const knownInput = /\b(?:video|audio|image|photo|recording|pdf|mp4|mp3|wav|mov)\b/i.test(follow);
    const sameRecording = subtitle && /\bthe (?:original )?(?:recording|audio)\b/i.test(follow);
    if (!knownInput || sameRecording) {
      // Inferred media belongs to the edit. Check the original clauses
      // before it can turn "delete the source" into "delete the source in my video".
      if (rejectUnsupported(query, start, [])) return { ...start, query, liveMatches: [], boundary: NO_TOOL };
      follow += ` in my ${source}`;
      if (/^(audio|wav|mp3|m4a|ogg|flac|aac)$/.test(source)) inferred = "audio/";
      if (/^(video|mp4|mov|avi|mkv|webm)$/.test(source)) inferred = "video/";
    }
  }
  const end = single(follow, scope, true);
  const edit = end.liveMatches[0];
  const accept = edit?.accept;
  // Subtitle files offered as optional sidecars do not supply a recording.
  // Look for the extension anywhere in a text tool's accepted formats.
  const subtitleOnly = resultOnly && subtitle;
  const sidecar = edit?.multiple && /(?:audio|video)\//.test(accept);
  const primaryText = !sidecar && accept?.split(",").some(type =>
    type === "." + target || type === "text/*" || type === "text/" + target);
  if (!edit || (subtitleOnly && !primaryText) || (end.liveMatches.length === end.totalLive && !end.clear) ||
      (inferred && accept && !accept.includes(inferred) && !accept.includes("." + target))) {
    return { ...start, query, liveMatches: [], boundary: end.boundary ?? NO_TOOL };
  }
  const liveMatches = [...new Set([start.liveMatches[0], end.liveMatches[0]])];
  return { ...start, query, liveMatches };
}

// A rule marked sideJob in search-boundary-more.js often names only a side
// request ("and summarize it", "for a collage"). When a tool's own job is named
// strongly too, and the word model picks that same tool over "unsupported",
// that job is the point of the request: rank the tools.
function termsWith(rank, scope) {
  const mainJob = (q) => {
    const { strong } = jobTerms.scoreTerms(q);
    if (!strong.size) return false;
    const id = rank(q)[0]?.id;
    return strong.has(id) && (!scope || scope[id]);
  };
  const boundaryRules = jobTerms.boundaryRules.map((rule) =>
    rule.sideJob ? { ...rule, test: (q) => rule.test(q) && !mainJob(q) } : rule);
  return { boundaryRules, correctWord: jobTerms.correctWord, hasCuratedTerms: jobTerms.hasCuratedTerms, scoreTerms: jobTerms.scoreTerms };
}

const rankRequest = searchWith(rankByModel);

/** Rank only the original search window. Keep its wording in the reply. */
export function searchTools(input, scope) {
  const raw = typeof input === "string" ? input : "";
  const query = raw.slice(0, 512);
  if (isBareFilename(query, TOOLS_CATALOG)) return { ...searchCatalog("", scope), query, liveMatches: [], boundary: NO_TOOL };
  const request = searchFilenames(query, raw.length > query.length);
  const result = rankRequest(request, scope);
  return request === query ? result : { ...result, query };
}

function search(query, scope, rank, terms) {
  const result = searchCatalog(query, scope, terms);
  if (typeof query !== "string") return result;
  const wordCount = query.trim().split(/\s+/, SHORT_WORDS + 1).length;
  if (wordCount < 2 || getToolById(query)) return result;
  // Exact aliases and browse requests have no ranked catalog scores.
  if (!result.boundary && result.lead == null) return result;
  const named = result.boundary?.id === NO_TOOL.id ? null : result.boundary;
  if (named && !capability) return result;
  const rankedClasses = rank(query);
  const available = r => r.id === "unsupported" || (live.has(r.id) && (!scope || scope[r.id]));
  const model = capability && rankedClasses.find(available)?.id;
  const match = capability?.match(query, scope, result.liveMatches[0]?.id, named, terms, model);
  if (match) {
    // Keep a specific format refusal when a listing only shares media terms.
    if (named?.id.endsWith("-format") && rejectUnsupported(query, { liveMatches: [match] }, rankedClasses)) return result;
    const { boundary, ...found } = result;
    return { ...found, liveMatches: [match, ...result.liveMatches.filter(t => t !== match)], clear: true, strongCatalog: true };
  }
  if (named) return result;
  if (!result.boundary && result.liveMatches.length === result.totalLive) return result;

  const current = result.boundary ? "unsupported" : result.liveMatches[0]?.id;
  // Rules in catalog.js name these jobs outright, and the word model must not overrule them.
  if (current === "add-captions" || current === "reframe-video") return result;
  // Ranked classes arrive in descending score order. If both rankers agree,
  // the catalog margin cannot change the winner. Visual search still needs
  // the spoken-lookup check below, even when it leads both lists.
  if (current && current !== "find-moments" && rankedClasses[0]?.id === current) return result;
  const normalized = jobTerms.normalizeRequest(query);
  if (current === "transcribe" && transcriptionFirst(normalized)) return result;
  // An older model cannot compare its winner to a tool it never learned.
  // Check coverage before filtering out ineligible jobs for this request.
  const eligible = id =>
    (id !== "add-captions" || wantsCaptionedVideo(normalized)) &&
    (id !== "find-moments" || !speechSearch(normalized)) &&
    (id !== "edit-video" || id === current || jobTerms.namesVideo(query)) &&
    (id !== "reframe-video" || wantsVerticalVideo(normalized));
  if (live.has(current) && !rankedClasses.some(r => r.id === current) && eligible(current)) return result;
  const eligibleClasses = rankedClasses.filter(r => eligible(r.id));
  // A hidden model winner does not endorse the next available tool.
  const winner = eligibleClasses[0]?.id;
  if (scope && live.has(winner) && !scope[winner]) return result;
  // Strong catalog evidence limits the word model to the shortlist.
  const pool = eligibleClasses.filter(r => available(r) &&
    (!result.strongCatalog || result.liveMatches.some(t => t.id === r.id)));
  const challenger = pool[0]?.id;
  const short = wordCount <= SHORT_WORDS;
  // On short requests, an input alone can push several plausible tools
  // above "unsupported". If the catalog found no job, require the model to
  // distinguish its winner from the next tool too (at least 3:1 odds).
  if (result.boundary && challenger !== "unsupported" && pool.length > 1
      && short
      && pool[0].score - pool[1].score < Math.log(3)) return result;
  // Limit repeated keyword evidence only when the catalog independently
  // shortlisted the model's alternative. An unrelated match in second place
  // is no reason to let a different job displace the catalog's choice.
  const competing = challenger !== current && result.liveMatches.some(t => t.id === challenger);
  const bonus = LEAD_WEIGHT * (result.lead ?? 0);
  const margin = (short ? SHORT_MARGIN : MODEL_MARGIN)
    + (competing ? Math.min(COMPETING_BONUS_LIMIT, bonus) : bonus);
  const ranked = pool
    // The ranker's own pick keeps a head start: the model must beat it by the margin.
    .map((r) => ({ id: r.id, score: r.id === current ? r.score + margin : r.score }))
    .sort((a, b) => b.score - a.score);
  if (ranked.length < 2) return result;
  const [best] = ranked;
  if (best.id === current) return result;

  if (best.id === "unsupported") {
    return { ...result, liveMatches: [], boundary: NO_TOOL };
  }
  const chosen = live.get(best.id);
  const rest = result.boundary
    ? ranked.slice(1).filter((r) => r.id !== "unsupported").slice(0, 2).map((r) => live.get(r.id))
    : result.liveMatches.filter((t) => t !== chosen);
  const { boundary, ...found } = result;
  return { ...found, liveMatches: [chosen, ...rest] };
}
