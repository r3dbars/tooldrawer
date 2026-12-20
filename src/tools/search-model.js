// A small word model for find_tool: naive Bayes over the words of a request,
// counted from the training discovery sets by scripts/build-search-model.mjs.
// It learns phrasings the hand-written vocabulary in search-terms.js misses.
// find_tool lets it overrule the ranker only when it is clearly more sure
// (src/worker/find-tool-search.js). Worker only: never import it in browser code.
import model from "./search-model.generated.js";
import { requestFeatures } from "./search-terms.js";

// Laplace smoothing for unseen words.
const ALPHA = 0.5;

// The model stores each class as one flat list of numbers, kept small and
// cheap to read on a cold Worker: a feature's index as the gap from the
// previous one, followed by -count when it was seen more than once.
function load(model) {
  const vocab = model.vocab.split(" ");
  const classes = model.classes.map(([id, flat]) => {
    let n = 0;
    for (const v of flat) if (v >= 0) n++;
    const index = new Int32Array(n);
    const counts = new Uint16Array(n);
    let total = 0, at = -1, prev = 0;
    for (const v of flat) {
      if (v < 0) { counts[at] = -v; total += -v - 1; continue; }
      prev += v;
      index[++at] = prev;
      counts[at] = 1;
      total++;
    }
    return { id, index, counts, denominator: Math.log(total + ALPHA * vocab.length) };
  });
  return { vocab, classes };
}

// Position of `key` in a sorted array, or -1.
function find(sorted, key) {
  let lo = 0, hi = sorted.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] === key) return mid;
    if (sorted[mid] < key) lo = mid + 1;
    else hi = mid - 1;
  }
  return -1;
}

/**
 * Returns a function that ranks class ids by log likelihood for a request,
 * best first, as [{ id, score }]. Ids are tool ids or "unsupported". Empty
 * when no word of the request is known. `model` is what the build script makes.
 */
export function modelRanker(model) {
  let table;
  return (query) => {
    table ??= load(model);
    const known = requestFeatures(query).map((f) => find(table.vocab, f)).filter((i) => i >= 0);
    if (!known.length) return [];
    return table.classes
      .map(({ id, index, counts, denominator }) => ({
        id,
        score: known.reduce((sum, i) => {
          const at = find(index, i);
          return sum + Math.log((at < 0 ? 0 : counts[at]) + ALPHA) - denominator;
        }, 0),
      }))
      .sort((a, b) => b.score - a.score);
  };
}

/** The shipped model, trained on the training discovery sets. */
export const rankByModel = modelRanker(model);
