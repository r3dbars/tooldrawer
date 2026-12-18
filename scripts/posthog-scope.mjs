// Traffic that never counts as adoption: local builds (development and audit
// probes), any event carrying audit_release, and browsers marked with ?td_debug=1.
// debug is typed Boolean in PostHog and can also arrive as text, so compare its text form.
export const NOT_DEBUG_SQL = "ifNull(toString(properties.debug), '') != 'true'";
export const ADOPTION_SQL = `properties.release != 'local' AND properties.audit_release IS NULL AND ${NOT_DEBUG_SQL}`;
// The same exclusions as TrendsQuery property filters. Release stays first.
export const ADOPTION_FILTERS = Object.freeze([
  { type: "event", key: "release", value: "local", operator: "is_not" },
  { type: "event", key: "audit_release", operator: "is_not_set" },
  { type: "hogql", key: NOT_DEBUG_SQL },
]);
