// Compose trusted worker source only. Fail on drift instead of silently timing
// the baseline twice. Keep the engine's tiled allocation estimate and guards.
function replaceOnce(source, anchor, replacement) {
  const parts = source.split(anchor);
  if (parts.length !== 2) throw Error("Unexpected attention source: " + anchor);
  return parts.join(replacement);
}

export function withCachedQueries(source) {
  const start = "  function att(";
  const stop = "    if (n * h * sz >";
  const from = source.indexOf(start);
  const to = source.indexOf(stop, from);
  if (from < 0 || to < 0) throw Error("Missing tiled attention");
  const original = source.slice(from, to);
  const dispatch = "      dispatch(\n        [q, k, v, out],";
  const split = original.split(dispatch);
  if (split.length !== 2) throw Error("Unexpected attention dispatch");
  let cached = dispatch + split[1];

  // 16 rows x (32 vec4 + one bank pad). Load both halves before the
  // first key tile. Its first barrier also publishes the query writes.
  cached = replaceOnce(cached, "queries: array<vec4f, 272>", "queries: array<vec4f, 528>");
  cached = replaceOnce(cached, "  var acc:", `  let qstart = l.y * 33u;
  for (var p = 0u; p < 2u; p++) {
    let column = p * 16u + l.x;
    let qi = qoff + column * 4u;
    queries[qstart + column] = vec4f(a[qi], a[qi+1u], a[qi+2u], a[qi+3u]);
  }
  var acc:`);
  cached = replaceOnce(cached, "      let qi = qoff + off;\n", "");
  cached = replaceOnce(cached,
    "      queries[pos] = vec4f(a[qi], a[qi+1u], a[qi+2u], a[qi+3u]);\n", "");
  cached = replaceOnce(cached, "queries[l.y * 17u + j]", "queries[qstart + part * 16u + j]");
  // Only first-half readers need a fence before overwriting keys.
  // The scores barrier already protects the second half.
  cached = replaceOnce(cached, "      workgroupBarrier();\n    }\n    scores",
    "      if (part == 0u) { workgroupBarrier(); }\n    }\n    scores");
  const branch = `      if (self.FLUX_CACHE_Q === true && dim === 128 && !causal && n > 16) {
${cached}`;
  return replaceOnce(source, original, split[0] + branch + dispatch + split[1]);
}
