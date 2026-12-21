// A recorded web action may be a direct visit or a site-filtered query.
// Classify its syntax only. A general query can still name a brand.
export function searchScope(row) {
  if (!row.searchObserved) return "unobserved";
  const actions = (row.queries ?? []).map(q => q.trim()).filter(Boolean);
  if (!actions.length) return "unknown";
  const direct = q => /^https?:\/\//i.test(q);
  if (actions.every(direct)) return "directOnly";
  if (actions.every(q => direct(q) || /(?:^|[ (])site:\S/i.test(q))) return "siteRestricted";
  return "otherQuery";
}
