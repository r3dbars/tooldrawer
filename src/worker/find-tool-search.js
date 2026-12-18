// The search behind find_tool: the catalog ranker plus the job vocabulary in
// src/tools/search-terms.js (synonyms, trade words, typos and the evidence a
// request needs before any tool is offered). Kept apart from catalog.js so the
// browser bundles, which also import the catalog, do not carry the vocabulary.
// tests/discovery-bench.mjs measures this function. See docs/search-measurement.md.
import { searchCatalog } from "./catalog.js";
import * as jobTerms from "../tools/search-terms.js";

/** find_tool search: same result shape as searchCatalog. */
export function searchTools(query, scope) {
  return searchCatalog(query, scope, jobTerms);
}
