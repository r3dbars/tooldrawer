// A small word model for find_tool: naive Bayes over the words of a request,
// counted from the training discovery sets by scripts/build-search-model.mjs.
// It learns phrasings the hand-written vocabulary in search-terms.js misses.
// find_tool lets it overrule the ranker only when it is clearly more sure
// (src/worker/find-tool-search.js). Worker only: never import it in browser code.
import model from "./search-model.generated.js";
import { requestFeatures } from "./search-terms.js";

// Laplace smoothing for unseen words.
const ALPHA = 0.5;

function load(model) {
  const vocab = model.vocab.split(" ");
  const index = new Map(vocab.map((f, i) => [f, i]));
  const classes = model.classes.map(([id, packed]) => {
    const counts = new Map();
    let total = 0;
    for (const pair of packed.split(" ")) {
      const [i, n = "1"] = pair.split(":");
      const count = Number(n);
      counts.set(parseInt(i, 36), count);
      total += count;
    }
    return { id, counts, denominator: Math.log(total + ALPHA * vocab.length) };
  });
  return { index, classes };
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
  const known = requestFeatures(query).map((f) => table.index.get(f)).filter((i) => i !== undefined);
  if (!known.length) return [];
  return table.classes
    .map(({ id, counts, denominator }) => ({
      id,
      score: known.reduce((sum, i) => sum + Math.log((counts.get(i) ?? 0) + ALPHA) - denominator, 0),
    }))
    .sort((a, b) => b.score - a.score);
  };
}

/** The shipped model, trained on the training discovery sets. */
export const rankByModel = modelRanker(model);
